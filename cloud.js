/* QuestClass RPG: the teacher's Math a Day account (account.mathaday.app)
 * - sign-in is required; every teacher has their own database in this browser, named after the account
 * - every change is saved in this browser first, then each classroom is backed up to the account by itself
 * - a free account has 1 classroom, Teacher Pro has no limit (the server decides, this file only shows it)
 * - without internet a teacher who has signed in here before can keep working; the backup catches up later
 * Server side: mathaday-account/src/rooms.js. Uses Store, UI, html, L, Modal… from index.html (read when called). */
var Cloud = (function () {
  'use strict';
  var REAL = /(^|\.)mathaday\.app$/.test(location.hostname);
  var ACC = REAL ? 'https://account.mathaday.app' : location.origin;      // on a developer's computer a small proxy answers /api
  var DAY = 864e5, WAIT = 4000, MAX_WAIT = 20000, RETRY = 30000;
  var OPEN_UNTIL = Date.parse('2027-01-01T00:00:00+07:00');   // same moment as PAYWALL_START in the account service
  var me = null, gate = null, db = null, conflicts = [], busy = false, offline = false, signedOut = false, problem = '', later = false;
  var timer = null, firstWait = 0, chain = Promise.resolve(), lastSync = 0;

  function rd(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function wr(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } }
  // per account: { rooms: {id: {rev, dirty, n, at}}, del: [ids deleted here, not yet there], view: last answer of GET /api/rooms }
  function st() { var s = me && rd('qc.cloud.' + me.id) || {}; s.rooms = s.rooms || {}; s.del = s.del || []; return s; }
  function edit(fn) { if (!me) return; var s = st(); fn(s); wr('qc.cloud.' + me.id, s); }
  function note(id, patch) { edit(function (s) { s.rooms[id] = Object.assign({ rev: 0, n: 0 }, s.rooms[id], patch); }); }
  var paint = function () { Store.emit(); };

  /* ---------- talking to the server ---------- */
  async function api(path, opt) {
    opt = opt || {};
    var r, j, ctl = new AbortController(), t = setTimeout(function () { ctl.abort(); }, 25000);
    try {
      r = await fetch(ACC + path + (me && /^\/api\/rooms/.test(path) ? (path.indexOf('?') < 0 ? '?' : '&') + 'as=' + encodeURIComponent(me.id) : ''),
        { credentials: 'include', method: opt.method || 'GET', signal: ctl.signal, cache: 'no-store', headers: opt.body ? { 'Content-Type': 'application/json' } : {}, body: opt.body ? JSON.stringify(opt.body) : undefined });
      j = await r.json();
    } catch (e) { var ne = new Error(L('ต่ออินเทอร์เน็ตไม่ได้', 'No connection')); ne.offline = true; ne.userError = true; throw ne; }
    finally { clearTimeout(t); }
    if (!r.ok) { var er = new Error(j.error || 'HTTP ' + r.status); er.status = r.status; er.reason = j.reason; er.body = j; er.userError = true; throw er; }
    return j;
  }
  function setView(v) { edit(function (s) { s.view = v; }); return v; }

  /* ---------- who is here. Returns the account, or null and sets the gate screen ---------- */
  async function enter() {
    gate = null; offline = false; signedOut = false; problem = ''; later = false; conflicts = []; db = null;
    me = null;
    try { var a = await api('/api/me'); me = { id: a.id, name: a.name, fullName: a.fullName, school: a.school, picture: a.picture }; wr('qc.me', me); }
    catch (e) {
      if (e.status === 401) { wr('qc.me', null); gate = 'signin'; return null; }
      me = rd('qc.me'); offline = true;
      if (!me) { gate = 'offline'; return null; }
    }
    if (!offline) { try { setView(await api('/api/rooms')); } catch (e) { offline = true; } }
    var v = st().view;
    if (!v) { gate = 'offline'; return null; }
    if (!v.consent) { gate = 'consent'; return null; }
    return me;
  }
  function signIn() { location.href = REAL ? ACC + '/?return=' + encodeURIComponent(location.origin + '/') : '/__login'; }
  async function accept() { setView(await api('/api/rooms/consent', { method: 'POST', body: {} })); await Store.boot(); }
  async function attach(d) {       // the local database is open: fetch what is newer before showing an empty castle
    db = d;
    var first = sync();
    if (!Object.keys(db._classes()).length) await first;
  }

  /* ---------- what may be edited (same rule as the server; the server has the last word) ---------- */
  function paid() { var p = (st().view || {}).plan; return !!p && p.paid && p.expires > Date.now(); }
  function ids() { return db ? Object.keys(db._classes()) : []; }
  function openNow() { var p = (st().view || {}).plan; return !!p && p.openUntil > Date.now(); }
  function freeRooms() { var p = (st().view || {}).plan; return p && p.freeRooms || 1; }
  function canEdit(id) { if (id === '_settings' || paid()) return true; var l = ids(); return l.length <= freeRooms() || id === (st().view || {}).active; }
  function canCreate() { return paid() || ids().length < freeRooms(); }
  function mustPick() { if (paid()) return false; var l = ids(); return l.length > freeRooms() && l.indexOf((st().view || {}).active) < 0; }

  /* ---------- local changes ---------- */
  function touched(id) {
    var s = st().rooms[id] || {};
    note(id, { dirty: s.dirty || Date.now(), n: (s.n || 0) + 1 });
    plan(WAIT);
  }
  function deleted(id) { edit(function (s) { var r = s.rooms[id]; delete s.rooms[id]; if (r && r.rev || s.view && (s.view.rooms || []).some(function (x) { return x.id === id; })) s.del.push(id); }); conflicts = conflicts.filter(function (c) { return c.id !== id; }); plan(0); }
  function plan(ms) {
    var now = Date.now(); if (!firstWait) firstWait = now;
    clearTimeout(timer); timer = setTimeout(function () { firstWait = 0; run(pushAll); }, Math.max(0, Math.min(ms, firstWait + MAX_WAIT - now)));
  }

  /* ---------- backing up: one job at a time, also across tabs ---------- */
  function run(job) {
    var who = me && me.id;
    var go = async function () {
      if (!me || me.id !== who || !db || signedOut) return;
      busy = true; paint();
      try { await job(); offline = false; problem = ''; }
      catch (e) {
        if (e.reason === 'switched') { setTimeout(function () { Store.boot(); }, 0); }
        else if (e.status === 401) signedOut = true;
        else if (e.offline) { offline = true; clearTimeout(timer); timer = setTimeout(function () { firstWait = 0; run(sync1); }, RETRY); }
        else { problem = e.message; clearTimeout(timer); timer = setTimeout(function () { firstWait = 0; run(sync1); }, RETRY * 4); }
      } finally { busy = false; paint(); }
    };
    chain = chain.then(function () { return navigator.locks && who ? navigator.locks.request('qc-sync-' + who, go) : go(); }).catch(function (e) { console.error(e); });
    return chain;
  }
  function sync() { return run(sync1); }
  async function flushDeleted() {
    var l = st().del;
    for (var i = 0; i < l.length; i++) { await api('/api/rooms/' + l[i], { method: 'DELETE' }); }
    if (l.length) edit(function (s) { s.del = s.del.filter(function (x) { return l.indexOf(x) < 0; }); });
    return l.length;
  }
  async function pull(id) {
    var n = (st().rooms[id] || {}).n || 0, r = await api('/api/rooms/' + id);
    if (((st().rooms[id] || {}).n || 0) !== n) return;             // changed here while it was loading: next round compares again
    if (id === '_settings') db._put('app/meta', r.data); else db._putRoom(id, r.data);
    note(id, { rev: r.rev, dirty: 0, at: r.updated });
  }
  async function push(id, force) {
    var data = id === '_settings' ? db._peek('app/meta') : db._room(id); if (!data) return;
    var s = st().rooms[id] || {}, n = s.n || 0, c = data.class, r;
    var send = function (base) { return api('/api/rooms/' + id, { method: 'PUT', body: { base: base, title: c ? [c.subject, c.level, c.room].filter(Boolean).join(' ') : '', data: data } }); };
    try { r = await send(force ? null : s.rev || 0); }
    catch (e) {
      if (e.status === 410) { await api('/api/rooms/' + id + '/restore', { method: 'POST', body: {} }); r = await send(null); }   // put back from a backup file after it was deleted
      else if (e.status === 409) { await clash(id); return; }
      else if (e.status === 402) { setView(await api('/api/rooms')); return; }       // stays in this browser; the screen says it is locked
      else throw e;
    }
    var now = st().rooms[id] || {};
    note(id, { rev: r.rev, at: r.updated, dirty: (now.n || 0) === n ? 0 : Date.now() });
    if ((now.n || 0) !== n) plan(WAIT);
  }
  // both this browser and the account have changes the other has not seen: the teacher decides. Settings: the newer change here wins
  async function clash(id) {
    if (id === '_settings') return push(id, true);
    var r = await api('/api/rooms/' + id);
    if (same(r.data, db._room(id))) { note(id, { rev: r.rev, dirty: 0, at: r.updated }); return; }
    if (!conflicts.some(function (c) { return c.id === id; })) conflicts.push({ id: id, at: r.updated });
  }
  function same(a, b) { var f = function (x) { return JSON.stringify(x, function (k, v) { return k === '_at' || k === '_rev' ? undefined : v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v).sort().reduce(function (o, q) { o[q] = v[q]; return o; }, {}) : v; }); }; return f(a) === f(b); }
  function waiting(id) { return conflicts.some(function (c) { return c.id === id; }); }
  async function pushAll() {
    await flushDeleted();
    var s = st(), l = ids().concat('_settings');
    for (var i = 0; i < l.length; i++) { var r = s.rooms[l[i]] || {}; if ((r.dirty || (!r.rev && l[i] !== '_settings')) && !waiting(l[i]) && canEdit(l[i])) await push(l[i]); }
    if (s.view && l.some(function (id) { return id !== '_settings' && !(s.view.rooms || []).some(function (x) { return x.id === id; }); })) setView(await api('/api/rooms'));
  }
  async function sync1() {
    await flushDeleted();
    var v = setView(await api('/api/rooms')), there = {}; lastSync = Date.now();
    if (!v.consent) { setTimeout(function () { Store.boot(); }, 0); return; }
    v.rooms.forEach(function (x) { there[x.id] = x; });
    var here = ids();
    for (var i = 0; i < v.rooms.length; i++) {
      var x = v.rooms[i], r = st().rooms[x.id] || {}, has = x.id === '_settings' || here.indexOf(x.id) >= 0;
      if (x.deleted || waiting(x.id)) continue;
      if (!has) await pull(x.id);
      else if (r.rev !== x.rev) { if (!r.dirty) await pull(x.id); else await clash(x.id); }
    }
    // the account holds nothing at all although this browser backed up before: never delete here because of that, send everything again
    if (!v.rooms.length) here.forEach(function (id) { if ((st().rooms[id] || {}).rev) note(id, { rev: 0, dirty: Date.now() }); });
    else for (var j = 0; j < here.length; j++) {          // deleted on another device
      var id = here[j], q = st().rooms[id] || {}, t = there[id];
      if ((t ? t.deleted : q.rev) && !q.dirty) { db._delRoom(id); edit(function (s) { delete s.rooms[id]; }); Store.dropped(id); toast(L('ห้องที่ลบจากเครื่องอื่นถูกนำออกแล้ว กู้ได้ในเมนูบัญชี', 'A class deleted on another device was removed here')); }
    }
    await pushAll();
  }
  async function settle(id, keep) {       // the teacher chose which copy to keep
    await run(async function () { if (keep === 'cloud') { note(id, { dirty: 0 }); await pull(id); } else await push(id, true); conflicts = conflicts.filter(function (c) { return c.id !== id; }); });
  }
  async function pick(id) { setView(await api('/api/rooms/active', { method: 'POST', body: { id: id } })); paint(); sync(); }

  addEventListener('online', function () { sync(); });
  document.addEventListener('visibilitychange', function () {
    if (!db) return;
    if (document.visibilityState === 'hidden') { if (unsaved().length) { clearTimeout(timer); firstWait = 0; run(pushAll); } }
    else if (Date.now() - lastSync > 30000) sync();
  });

  /* ---------- sign out: back everything up, then remove the students' data from this computer ---------- */
  async function signOut() {
    await sync();
    var left = unsaved();
    if (offline) { toast(L('ต้องต่ออินเทอร์เน็ตก่อนออกจากระบบ', 'Connect to the internet before signing out'), 'err'); return; }
    if (left.length && !(await askConfirm({ title: L('ยังมีข้อมูลที่ไม่ได้สำรอง', 'Some data is not backed up'), danger: true, ok: L('ออกและทิ้งข้อมูลที่ไม่ได้สำรอง', 'Sign out and lose it'),
      body: L('มี ' + left.length + ' รายการที่ยังไม่ขึ้นบัญชี ถ้าออกตอนนี้จะหายไปจากเครื่องนี้ แนะนำให้ยกเลิกแล้วกดดาวน์โหลดไฟล์สำรองก่อน', left.length + ' item(s) are only in this browser. Cancel and download a backup first.') }))) return;
    if (!signedOut) await api('/api/logout', { method: 'POST', body: {} });
    var id = me.id, d = db; db = null; clearTimeout(timer);
    await d._erase(); wr('qc.cloud.' + id, null); wr('qc.me', null); wr('qc.activeClass', null); me = null;
    location.reload();
  }
  function unsaved() { var s = st(), l = ids(); return l.filter(function (id) { var r = s.rooms[id] || {}; return r.dirty || !r.rev; }).concat(s.del, (s.rooms._settings || {}).dirty ? ['_settings'] : []); }
  function waitingDays() { var s = st(), old = unsaved().reduce(function (m, id) { var t = (s.rooms[id] || {}).dirty; return t && t < m ? t : m; }, Date.now()); return Math.floor((Date.now() - old) / DAY); }
  function lastBackup() { var s = st(); return ids().reduce(function (m, id) { return Math.max(m, (s.rooms[id] || {}).at || 0); }, 0); }
  async function download(id) { var d = await Store.exportAll(id ? [id] : null), c = id && Store.S.classes[id]; await saveFile('questclass-' + (c ? [c.level, c.room].join('-').replace(/[\\/:*?"<>|\s]+/g, '-') : 'backup') + '-' + QC.bangkokDate() + '.json', JSON.stringify(d, null, 1)); }

  /* ---------- screens ---------- */
  var when = function (t) { return fmtTime(new Date(t).toISOString()); };
  var teacher = function () { return me ? me.fullName || me.name : L('คุณครู', 'Teacher'); };
  var priceUrl = function () { return 'https://account.mathaday.app/pricing?app=questclass&return=' + encodeURIComponent(location.origin + '/'); };
  function ProButton(p) { return html`<a class=${'btn gold ' + (p.sm ? 'sm' : '')} href=${priceUrl()}>${p.label || L('ดู Teacher Pro', 'See Teacher Pro')}</a>`; }
  function act(fn) { return async function () { try { await fn(); } catch (e) { failToast(e); } }; }

  // what the app does, for teachers (and search engines) who have not signed in yet
  function Intro() {
    var box = function (h, list, tag) { return html`<section class="panel pad"><h2 class="h3">${h}</h2><${tag || 'ul'}>${list.map(function (t) { return html`<li key=${t}>${t}</li>`; })}<//></section>`; };
    return html`<div class="gate-intro">
      ${box(L('ใช้ทำอะไรได้บ้าง', 'What it does'), [
        L('เช็คชื่อนักเรียน มา สาย ขาด ลา ได้จากหน้าจอเดียว', 'Take attendance on one screen'),
        L('บันทึกงาน ภารกิจประจำวัน และคะแนนสอบของแต่ละคน', 'Record work, daily quests and test scores for each student'),
        L('นักเรียนมีตัวละครของตัวเอง เก็บ EXP และอัปเลเวลจากการมาเรียน ส่งงาน และสอบผ่าน', 'Each student has a character that earns EXP by attending, handing in work and passing tests'),
        L('จัดกลุ่มนักเรียนเป็นกิลด์ และสุ่มเรียกชื่อหรือสุ่มกลุ่ม', 'Put students in guilds, and pick a student or a guild at random'),
        L('เล่นดันเจี้ยนและประลองร่วมกันทั้งห้อง เป็นเกมก่อนเรียน', 'Play dungeons and duels with the whole class as a warm-up')])}
      ${box(L('เริ่มใช้งานอย่างไร', 'How to start'), [
        L('เข้าสู่ระบบด้วยบัญชี Google', 'Sign in with Google'),
        L('สร้างห้องเรียน แล้ววางรายชื่อนักเรียน หนึ่งคนต่อบรรทัด', 'Create a class and paste the student list, one per line'),
        L('เปิดบนคอมหรือจอหน้าห้อง เช็คชื่อ แล้วเริ่มให้ EXP ได้เลย', 'Open it on the classroom screen, take attendance and start giving EXP')], 'ol')}
      ${box(L('เหมาะกับใคร', 'Who it is for'), [
        L('ครูคณิตศาสตร์ที่อยากให้การเช็คชื่อและส่งงานสนุกขึ้น', 'Maths teachers who want attendance and homework to be more fun'),
        L('ใช้ผ่านเว็บ ไม่ต้องติดตั้ง นักเรียนไม่ต้องสมัครบัญชี', 'Runs in the browser with nothing to install. Students need no account')])}
    </div>`;
  }
  function Gate() {
    var cs = useState(false), ok = cs[0], setOk = cs[1], bs = useState(false), wait = bs[0], setWait = bs[1];
    if (gate === 'signin') return html`<div class="boot gate"><${Hero} teacher=${true} size=${120} idle=${true} />
      <h1 class="h2">QuestClass RPG</h1><p>${L('ระบบบริหารจัดการชั้นเรียนแบบเกม RPG สำหรับคุณครู เช็คชื่อ ให้ EXP ส่งงาน และเล่นเกมก่อนเรียน', 'RPG-style classroom management for teachers: check-in, EXP, quests and warm-up games')}</p>
      <button class="btn gold big" onClick=${signIn}>${L('เข้าสู่ระบบด้วย Google', 'Sign in with Google')}</button>
      <p class="muted small">${L('ใช้บัญชี Math a Day บัญชีเดียวกับแอปอื่น ห้องเรียนของคุณสำรองไว้ในบัญชี เปลี่ยนเครื่องแล้วเปิดต่อได้ ' + (Date.now() < OPEN_UNTIL ? 'ใช้ฟรีไม่จำกัดห้องถึง 31 ธ.ค. 2569 หลังจากนั้นฟรี 1 ห้อง' : 'ใช้ฟรี 1 ห้อง'), 'One Math a Day account for every app. Your class is backed up to it and opens on any computer. ' + (Date.now() < OPEN_UNTIL ? 'Unlimited classes are free until 31 Dec 2026, then 1 class.' : '1 class is free.'))}</p>
      <p class="small"><a href="https://account.mathaday.app/privacy#questclass" target="_blank" rel="noopener">${L('เราเก็บข้อมูลนักเรียนอย่างไร', 'How student data is kept')}</a></p><${Intro} /></div>`;
    if (gate === 'offline') return html`<div class="boot gate"><h1 class="h2">${L('ต่ออินเทอร์เน็ตไม่ได้', 'No connection')}</h1><p>${L('การเข้าใช้ครั้งแรกในเครื่องนี้ต้องต่ออินเทอร์เน็ต ครั้งต่อไปเปิดแบบออฟไลน์ได้', 'The first visit on this computer needs the internet. After that it also opens offline.')}</p>
      <button class="btn gold" onClick=${function () { Store.boot(); }}>${L('ลองใหม่', 'Retry')}</button></div>`;
    return html`<div class="boot gate"><h1 class="h2">${L('ก่อนเริ่มใช้: ข้อมูลนักเรียน', 'Before you start: student data')}</h1>
      <div class="panel pad gate-text"><p>${L('สวัสดี ', 'Hello ')}<b>${teacher()}</b> ${L('QuestClass จะเก็บข้อมูลที่คุณกรอกไว้ในบัญชีของคุณ', 'QuestClass keeps what you enter in your account.')}</p>
        <ul><li>${L('ที่เก็บ: ชื่อ-นามสกุล ชื่อเล่น เลขที่ การเช็คชื่อ งาน คะแนน และ EXP', 'Kept: names, nicknames, numbers, attendance, work, scores and EXP')}</li>
          <li>${L('มีแค่คุณที่เปิดดูได้จากบัญชีนี้ ครูคนอื่นมองไม่เห็น ไม่ขายและไม่ใช้โฆษณา', 'Only you can open it from this account. Never sold or used for ads.')}</li>
          <li>${L('ลบห้องหรือลบบัญชีได้ทุกเมื่อ ห้องที่ลบกู้ได้ภายใน 7 วัน จากนั้นลบถาวร', 'Delete a class or the account any time. Deleted classes can be restored for 7 days.')}</li>
          <li>${L('กรอกเท่าที่จำเป็น ใช้แค่ชื่อเล่นก็ได้ อย่าใส่เลขบัตรประชาชน เบอร์โทร หรือข้อมูลสุขภาพ', 'Enter only what you need. No ID numbers, phone numbers or health data.')}</li></ul>
        <label class="switch"><input type="checkbox" checked=${ok} onChange=${function (e) { setOk(e.target.checked); }} /><span>${L('ฉันมีสิทธิ์บันทึกข้อมูลนักเรียนตามระเบียบของโรงเรียน และยินยอมให้เก็บไว้ในบัญชีนี้', 'I may record this student data under my school’s rules, and agree to keep it in this account')}</span></label>
        <p class="small"><a href="https://account.mathaday.app/privacy#questclass" target="_blank" rel="noopener">${L('อ่านนโยบายความเป็นส่วนตัว', 'Privacy policy')}</a></p></div>
      <button class="btn gold big" disabled=${!ok || wait} onClick=${async function () { setWait(true); try { await accept(); } catch (e) { failToast(e); setWait(false); } }}>${L('ยอมรับและเริ่มใช้', 'Accept and start')}</button></div>`;
  }

  function status() {
    if (conflicts.length) return ['err', L('ข้อมูลไม่ตรงกัน', 'Two versions')];
    if (signedOut) return ['warn', L('หลุดจากบัญชี', 'Signed out')];
    var n = unsaved().length;
    if (offline) return ['warn', n ? L('ออฟไลน์ ยังไม่สำรอง', 'Offline, not backed up') : L('ออฟไลน์', 'Offline')];
    if (n && problem) return ['err', L('สำรองไม่สำเร็จ', 'Backup failed')];
    if (n && unsaved().every(function (id) { return !canEdit(id); })) return ['warn', L('มีห้องที่ไม่ได้สำรอง', 'A class is not backed up')];
    if (n) return ['busy', L('กำลังสำรอง', 'Backing up')];
    return ['ok', L('สำรองแล้ว', 'Backed up')];
  }
  function Banner() {
    var c = Store.activeClass(), v = st().view || {}, p = v.plan || {}, now = Date.now(), out = [], days = waitingDays();
    if (signedOut) out.push(html`<div class="banner warn cb" key="so"><span>${L('หลุดจากบัญชี ยังใช้งานต่อได้ แต่ข้อมูลใหม่อยู่ในเครื่องนี้เท่านั้น', 'You were signed out. New data stays on this computer only.')}</span><button class="btn sm gold" onClick=${signIn}>${L('เข้าสู่ระบบใหม่', 'Sign in again')}</button></div>`);
    if (days >= 1) out.push(html`<div class="banner warn cb" key="bk"><span>${L('มีข้อมูลที่ยังไม่ได้สำรองขึ้นบัญชีมา ' + days + ' วัน ถ้าล้างเบราว์เซอร์หรือเครื่องเสีย ข้อมูลส่วนนี้กู้ไม่ได้', days + ' day(s) of data is not backed up to your account.')}</span>
      <button class="btn sm gold" onClick=${function () { sync(); }}>${L('สำรองตอนนี้', 'Back up now')}</button><button class="btn sm" onClick=${act(function () { return download(); })}>${L('ดาวน์โหลดไฟล์', 'Download file')}</button></div>`);
    if (p.expires && paid() && p.expires - now < 30 * DAY && rd('qc.hideRenew') !== QC.bangkokDate()) out.push(html`<div class="banner warn cb" key="ex"><span>${L('Teacher Pro จะหมดอายุใน ' + Math.max(1, Math.ceil((p.expires - now) / DAY)) + ' วัน หลังจากนั้นจะแก้ไขได้ ' + freeRooms() + ' ห้อง ข้อมูลไม่ถูกลบ', 'Teacher Pro ends in ' + Math.max(1, Math.ceil((p.expires - now) / DAY)) + ' day(s). After that only ' + freeRooms() + ' class can be edited.')}</span><${ProButton} sm=${true} label=${L('ต่ออายุ', 'Renew')} /><button class="btn sm" onClick=${function () { wr('qc.hideRenew', QC.bangkokDate()); paint(); }}>${L('ซ่อนวันนี้', 'Hide today')}</button></div>`);
    if (openNow() && !paid() && ids().length > (p.freeAfter || 1)) out.push(html`<div class="banner warn cb" key="op"><span>${L('ตอนนี้ใช้ได้ไม่จำกัดห้อง ตั้งแต่ 1 ม.ค. 2570 บัญชีฟรีแก้ไขได้ ' + (p.freeAfter || 1) + ' ห้อง ห้องอื่นเปิดดูและดาวน์โหลดได้ ข้อมูลไม่ถูกลบ', 'All classes are open now. From 1 Jan 2027 a free account can edit ' + (p.freeAfter || 1) + ' class; the others stay viewable.')}</span><${ProButton} sm=${true} /></div>`);
    if (c && !canEdit(c.id)) out.push(html`<div class="banner warn cb" key="ro"><span><b>${L('ห้องนี้เปิดดูได้อย่างเดียว', 'This class is view-only')}</b> ${L(p.expires ? 'Teacher Pro หมดอายุแล้ว ต่ออายุเพื่อแก้ไขได้ทุกห้องเหมือนเดิม' : 'บัญชีฟรีแก้ไขได้ ' + freeRooms() + ' ห้อง', p.expires ? 'Teacher Pro has ended. Renew to edit every class again.' : 'A free account can edit ' + freeRooms() + ' class.')}</span>
      <${ProButton} sm=${true} label=${p.expires ? L('ต่ออายุสมาชิก', 'Renew') : null} />${mustPick() ? html`<button class="btn sm" onClick=${function () { later = false; paint(); }}>${L('เลือกห้องที่จะใช้ต่อ', 'Choose a class')}</button>` : null}<button class="btn sm" onClick=${act(function () { return download(c.id); })}>${L('ดาวน์โหลดห้องนี้', 'Download class')}</button></div>`);
    return out.length ? html`<div>${out}</div>` : null;
  }
  // pages that only exist to change things are replaced in a view-only class
  function Locked() {
    return html`<section class="page"><div class="panel empty"><h2 class="h2">${L('ห้องนี้เปิดดูได้อย่างเดียว', 'This class is view-only')}</h2>
      <p>${L('เมนูนี้ต้องบันทึกผล จึงใช้ไม่ได้ ยังดูการเช็คชื่อ ภารกิจ รายชื่อ และรายงานของห้องนี้ได้ตามปกติ', 'This page saves results, so it is closed. Attendance, quests, roster and reports can still be viewed.')}</p>
      <div class="row gap wrap"><${ProButton} label=${L('ต่ออายุ Teacher Pro', 'Renew Teacher Pro')} /></div></div></section>`;
  }
  function roomName(id, title) { var c = Store.S.classes[id]; return c ? c.subject + ' • ' + c.level + '/' + c.room : title || id; }

  function PickModal() {
    var ss = useState(''), sel = ss[0], setSel = ss[1], v = st().view || {}, had = v.plan && v.plan.expires;
    var close = function () { later = true; paint(); };
    return html`<${Modal} title=${had ? L('Teacher Pro หมดอายุแล้ว', 'Teacher Pro has ended') : L('เลือกห้องที่จะใช้ต่อ', 'Choose a class')} onClose=${close}
      footer=${html`<button class="btn ghost" onClick=${close}>${L('ดูอย่างเดียวไปก่อน', 'View only for now')}</button>
        <button class="btn" disabled=${!sel || offline} onClick=${act(async function () {
          if (await askConfirm({ title: L('ใช้ห้องนี้ต่อ?', 'Keep this class?'), ok: L('ใช้ห้องนี้', 'Keep this class'), body: L(roomName(sel) + ' จะแก้ไขได้ต่อ ห้องอื่นเปิดดูและดาวน์โหลดได้ เปลี่ยนห้องไม่ได้จนกว่าจะต่ออายุ', roomName(sel) + ' stays editable. You cannot switch until you renew.') })) { await pick(sel); Store.setActive(sel); }
        })}>${L('ใช้ห้องที่เลือก', 'Use this class')}</button><${ProButton} label=${had ? L('ต่ออายุสมาชิก', 'Renew') : null} />`}>
      <p>${L('ข้อมูลทุกห้องยังอยู่ครบ ต่ออายุแล้วแก้ไขได้ทุกห้องทันที หรือเลือก ' + freeRooms() + ' ห้องเพื่อใช้ฟรีต่อ ห้องอื่นจะเปิดดูและดาวน์โหลดได้ แต่แก้ไขไม่ได้', 'Every class is still here. Renew to edit all of them, or choose ' + freeRooms() + ' to keep using for free. The others can be viewed and downloaded.')}</p>
      <div class="stack">${Store.classList().map(function (c) { return html`<label class="pick-room" key=${c.id}><input type="radio" name="pick-room" checked=${sel === c.id} onChange=${function () { setSel(c.id); }} /><span><b>${c.subject} • ${c.level}/${c.room}</b><small class="muted block">${Store.students(c).length} ${L('คน', 'students')} • ${L('ภาคเรียน', 'Term')} ${c.semester || '-'}/${c.academicYear || '-'}</small></span></label>`; })}</div></${Modal}>`;
  }
  function ConflictModal() {
    var c = conflicts[0], mine = (st().rooms[c.id] || {}).dirty, bs = useState(false), wait = bs[0], setWait = bs[1];
    var go = function (k) { return act(async function () { setWait(true); try { await settle(c.id, k); } finally { setWait(false); } }); };
    return html`<${Modal} title=${L('ห้องนี้มีข้อมูลสองชุด', 'This class has two versions')}
      footer=${html`<button class="btn ghost" disabled=${wait} onClick=${act(function () { return download(c.id); })}>${L('ดาวน์โหลดชุดในเครื่องนี้', 'Download this computer’s copy')}</button><button class="btn" disabled=${wait} onClick=${go('cloud')}>${L('ใช้ชุดในบัญชี', 'Use the account copy')}</button><button class="btn gold" disabled=${wait} onClick=${go('local')}>${L('ใช้ชุดในเครื่องนี้', 'Use this computer')}</button>`}>
      <p><b>${roomName(c.id)}</b></p><p>${L('มีการแก้ห้องนี้จากเครื่องอื่นด้วย เลือกชุดที่จะเก็บไว้', 'This class was also changed on another device. Choose which copy to keep.')}</p>
      <ul><li>${L('ในบัญชี: บันทึกเมื่อ ', 'Account: saved ')}${when(c.at)}</li><li>${L('ในเครื่องนี้: มีการแก้ตั้งแต่ ', 'This computer: changed since ')}${mine ? when(mine) : '-'}</li></ul>
      <p class="muted small">${L('ถ้าใช้ชุดในเครื่องนี้ ชุดในบัญชีจะย้อนกลับมาได้ภายใน 7 วัน แต่ถ้าใช้ชุดในบัญชี ชุดในเครื่องนี้จะหาย จึงควรดาวน์โหลดไว้ก่อน', 'If you keep this computer’s copy, the account copy can be restored for 7 days. If you keep the account copy, this computer’s copy is gone, so download it first.')}</p></${Modal}>`;
  }
  function LimitModal(p) {
    return html`<${Modal} title=${L('บัญชีฟรีใช้ได้ ' + freeRooms() + ' ห้อง', 'Free accounts have ' + freeRooms() + ' class')} onClose=${p.onClose} footer=${html`<button class="btn ghost" onClick=${p.onClose}>${L('ไว้ก่อน', 'Not now')}</button><${ProButton} />`}>
      <p>${L('สมาชิก Teacher Pro สร้างห้องเรียนได้ไม่จำกัดจำนวน หรือลบห้องเดิมก่อนแล้วสร้างใหม่ก็ได้', 'Teacher Pro has no class limit. You can also delete the current class and create a new one.')}</p></${Modal}>`;
  }
  function AccountModal(p) {
    var s = status(), v = st().view || {}, pl = v.plan || {}, at = lastBackup(), n = unsaved().length;
    return html`<${Modal} title=${L('บัญชีและการสำรองข้อมูล', 'Account & backup')} onClose=${p.onClose} footer=${html`<button class="btn danger-ghost" onClick=${act(signOut)}>${L('ออกจากระบบ', 'Sign out')}</button><span class="grow"></span><button class="btn" onClick=${p.onClose}>${L('ปิด', 'Close')}</button>`}>
      <div class="row gap"><${Face} size=${48} /><div><b>${teacher()}</b><small class="muted block">${me && me.school || ''}</small></div><span class="grow"></span><a class="btn sm" href="https://account.mathaday.app/my" target="_blank" rel="noopener">${L('แก้ชื่อ / จัดการบัญชี', 'Edit name / account')}</a></div>
      <dl class="kv"><dt>${L('แพ็ก', 'Plan')}</dt><dd>${paid() ? L('Teacher Pro ถึง ', 'Teacher Pro until ') + when(pl.expires) : openNow() ? L('ฟรี ไม่จำกัดห้องถึง 31 ธ.ค. 2569', 'Free, unlimited until 31 Dec 2026') : L('ฟรี ', 'Free, ') + freeRooms() + L(' ห้อง', ' class')}</dd>
        <dt>${L('ห้องเรียน', 'Classes')}</dt><dd>${ids().length}${paid() || openNow() ? L(' (ไม่จำกัด)', ' (no limit)') : ' / ' + freeRooms()}</dd>
        <dt>${L('สถานะ', 'Status')}</dt><dd>${s[1]}${n && problem ? ': ' + problem : ''}</dd>
        <dt>${L('สำรองล่าสุด', 'Last backup')}</dt><dd>${at ? when(at) : '-'}</dd></dl>
      <div class="row gap wrap"><button class="btn gold" disabled=${busy} onClick=${async function () { await sync(); if (!unsaved().length && !offline) toast(L('สำรองขึ้นบัญชีแล้ว', 'Backed up')); }}>${busy ? L('กำลังสำรอง…', 'Backing up…') : L('สำรองตอนนี้', 'Back up now')}</button>
        <button class="btn" onClick=${function () { setUI({ modal: 'history' }); }}>${L('ย้อนข้อมูล / กู้ห้องที่ลบ', 'Restore earlier data')}</button>
        <button class="btn" onClick=${act(function () { return download(); })}>${L('ดาวน์โหลดไฟล์สำรอง', 'Download backup file')}</button>${paid() ? null : html`<${ProButton} />`}</div>
      <p class="muted small">${L('ระบบสำรองขึ้นบัญชีให้เองทุกครั้งที่บันทึก ใช้คอมร่วมกับคนอื่นให้กดออกจากระบบ ข้อมูลนักเรียนจะถูกลบออกจากเครื่องนี้และยังอยู่ในบัญชี', 'Every change is backed up by itself. On a shared computer, sign out: student data is removed from it and stays in your account.')}</p></${Modal}>`;
  }
  function HistoryModal(p) {
    var ds = useState(null), data = ds[0], setData = ds[1], bs = useState(false), wait = bs[0], setWait = bs[1], cls = Store.activeClass();
    var loadList = async function () {
      try { await sync(); var v = st().view, h = cls && (st().rooms[cls.id] || {}).rev ? (await api('/api/rooms/' + cls.id + '/versions')).versions : []; setData({ bin: (v.rooms || []).filter(function (x) { return x.deleted; }), versions: h }); }
      catch (e) { setData({ error: e.message }); }
    };
    useEffect(function () { loadList(); }, []);
    var back = function (id, tag, at) {
      return act(async function () {
        if (tag && !(await askConfirm({ title: L('ย้อนห้องนี้กลับไปชุดนี้?', 'Restore this copy?'), ok: L('ย้อนข้อมูล', 'Restore'), body: L('ห้อง ' + roomName(id) + ' จะกลับไปเป็นข้อมูลเมื่อ ' + when(at) + ' ชุดปัจจุบันจะเก็บไว้ในรายการนี้อีก 7 วัน', roomName(id) + ' goes back to ' + when(at) + '. The current copy stays in this list for 7 days.') }))) return;
        setWait(true);
        try { await api('/api/rooms/' + id + '/restore', { method: 'POST', body: tag ? { tag: tag } : {} }); await sync(); await loadList(); toast(L('กู้คืนแล้ว', 'Restored')); } finally { setWait(false); }
      });
    };
    var fileOf = function (id, tag, title) { return act(async function () { var r = await api('/api/rooms/' + id + (tag ? '?tag=' + encodeURIComponent(tag) : '')); await saveFile('questclass-' + String(title || id).replace(/[\\/:*?"<>|\s]+/g, '-') + '.json', JSON.stringify(Store.asBackup([r.data]), null, 1)); }); };
    var edits = cls && canEdit(cls.id);
    return html`<${Modal} title=${L('ย้อนข้อมูล / กู้ห้องที่ลบ', 'Restore earlier data')} onClose=${p.onClose}>
      ${!data ? html`<${Loading} />` : data.error ? html`<p class="err">${data.error}</p>` : html`
        <h3 class="h3">${L('ห้องที่ลบ (เก็บไว้ 7 วัน)', 'Deleted classes (kept 7 days)')}</h3>
        ${!data.bin.length ? html`<p class="muted">${L('ไม่มีห้องที่ลบ', 'None')}</p>` : data.bin.map(function (x) { return html`<div class="row gap wrap ver" key=${x.id}><span class="grow"><b>${x.title}</b><small class="muted block">${L('ลบเมื่อ ', 'Deleted ')}${when(x.deleted)}</small></span><button class="btn sm" onClick=${fileOf(x.id, '', x.title)}>${L('ดาวน์โหลด', 'Download')}</button><button class="btn sm gold" disabled=${wait || !canCreate()} title=${canCreate() ? '' : L('เต็มโควตาห้องของบัญชีฟรี', 'Free class limit reached')} onClick=${back(x.id)}>${L('กู้ห้อง', 'Restore')}</button></div>`; })}
        ${data.bin.length && !canCreate() ? html`<p class="warn-line">${L('บัญชีฟรีมีได้ ' + freeRooms() + ' ห้อง ดาวน์โหลดเก็บไว้ได้ หรือสมัคร Teacher Pro เพื่อกู้ห้องกลับมา', 'Free accounts have ' + freeRooms() + ' class. Download it, or get Teacher Pro to restore it.')}</p>` : null}
        <h3 class="h3">${L('ข้อมูลก่อนหน้าของห้องปัจจุบัน', 'Earlier copies of the current class')}${cls ? ' • ' + cls.level + '/' + cls.room : ''}</h3>
        ${!data.versions.length ? html`<p class="muted">${L('ยังไม่มีสำเนา ระบบเก็บสถานะสุดท้ายของแต่ละวันที่มีการบันทึกไว้ 7 วัน', 'No copies yet. The last state of each day is kept for 7 days.')}</p>` : data.versions.map(function (x) { return html`<div class="row gap wrap ver" key=${x.tag}><span class="grow">${when(x.saved)}</span><button class="btn sm" onClick=${fileOf(cls.id, x.tag, cls.level + '-' + cls.room + '-' + x.tag)}>${L('ดาวน์โหลด', 'Download')}</button><button class="btn sm gold" disabled=${wait || !edits} onClick=${back(cls.id, x.tag, x.saved)}>${L('ย้อนกลับ', 'Restore')}</button></div>`; })}`}</${Modal}>`;
  }
  function Face(p) { return me && me.picture && !offline ? html`<img class="face" src=${me.picture} alt="" referrerpolicy="no-referrer" style=${'width:' + p.size + 'px;height:' + p.size + 'px'} />` : html`<${Hero} teacher=${true} mode="portrait" size=${p.size} />`; }
  function Modals() {
    var close = function () { setUI({ modal: null }); };
    return conflicts.length ? html`<${ConflictModal} key=${conflicts[0].id} />` : mustPick() && !later ? html`<${PickModal} />` : UI.modal === 'limit' ? html`<${LimitModal} onClose=${close} />`
      : UI.modal === 'account' ? html`<${AccountModal} onClose=${close} />` : UI.modal === 'history' ? html`<${HistoryModal} onClose=${close} />` : null;
  }

  if (navigator.serviceWorker) navigator.serviceWorker.register('sw.js').catch(function () { });      // keeps the page itself, so it opens without internet

  return { enter: enter, attach: attach, sync: sync, touched: touched, deleted: deleted, canEdit: canEdit, canCreate: canCreate, paid: paid, freeRooms: freeRooms, status: status, name: teacher,
    Gate: Gate, Banner: Banner, Locked: Locked, Modals: Modals, Face: Face, unsaved: unsaved };
})();
