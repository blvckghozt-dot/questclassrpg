# QuestClass RPG (เวอร์ชันสำหรับครูทั่วไป)

ดัดแปลงจากแอป QuestClass RPG ตัวเดิม (artifact บน claude.ai) ให้ครูท่านอื่นใช้ได้ **ครูทุกคนต้องล็อกอินบัญชี Math a Day และเห็นเฉพาะห้องของตัวเอง**

## ข้อมูลอยู่ที่ไหน
- `index.html` = ตัวแอป · `cloud.js` = ล็อกอิน สำรองข้อมูล จำนวนห้อง หน้าต่างกู้คืน · `sw.js` = เก็บไฟล์หน้าเว็บให้เปิดได้ตอนเน็ตหลุด
- ทุกอย่างบันทึกลง IndexedDB ในเครื่องก่อน (ฐานข้อมูลแยกตามบัญชี ชื่อ `questclass-<id บัญชี>`) แล้วสำรองขึ้นบัญชีทีละห้องเองภายในไม่กี่วินาที
- ฝั่งเซิร์ฟเวอร์อยู่ใน `mathaday-account/src/rooms.js` (`/api/rooms`) เก็บข้อมูลย้อนหลังและห้องที่ลบไว้ 7 วัน
- แก้จากสองเครื่องพร้อมกัน: แอปให้ครูเลือกว่าจะเก็บชุดไหน ไม่เขียนทับเอง
- ออกจากระบบ = สำรองก่อน แล้วลบข้อมูลนักเรียนออกจากเครื่องนั้น

## จำนวนห้อง
- ฟรี 1 ห้อง · Teacher Pro ไม่จำกัด (สิทธิ์ `questclass` ใน `mathaday-account/src/products.js`) เซิร์ฟเวอร์เป็นคนตัดสิน
- Pro หมดอายุ: ครูเลือกแก้ไขต่อ 1 ห้อง ห้องอื่นเปิดดูและดาวน์โหลดได้ ไม่มีการลบข้อมูล

## ลองในเครื่อง
`node mathaday-account/test/demo-questclass.mjs` → http://localhost:8808 (ครูตัวอย่าง ไม่ใช้ Google) · เทสต์เซิร์ฟเวอร์: `node test/rooms.mjs` ใน `mathaday-account`

## สิ่งที่ต่างจากตัวเดิม
- ชื่อครูในแอปมาจากบัญชีที่ล็อกอิน · ไม่มีห้องทดสอบ 64 ตัวละคร
- ซ่อนปุ่ม "ส่งออกไปบ้านนักเรียน" และ "นำเข้าผลจากบ้าน" (ฟีเจอร์นี้ผูกกับ Firebase ของเจ้าของ)
- โหลดไลบรารีจากโฟลเดอร์ `vendor/` (ยังใช้ Google Fonts)

## Deploy ด้วย Cloudflare Pages → https://questclassrpg.mathaday.app
- Framework preset: None • Build command: (เว้นว่าง) • Build output directory: (เว้นว่าง — ไฟล์อยู่ที่ root)
- เป็นไฟล์ static ล้วน ไม่ต้อง build
- Production branch: `live` (ยังไม่สร้าง จนกว่าจะเปิดให้ใช้จริง) → โดเมนจะยังไม่แสดงแอป
- งานพัฒนาอยู่ที่ `main`
- Custom domain: `questclassrpg.mathaday.app`

### เช็กลิสต์ก่อนเปิดให้ใช้
0. deploy `mathaday-account` ก่อน (แอปล็อกอินไม่ได้ถ้าไม่มี `/api/rooms`)
1. ลบ `<meta name="robots" ...>` ใน `index.html`, บรรทัด `X-Robots-Tag` ใน `_headers` และไฟล์ `robots.txt`
2. สร้าง branch `live` จาก commit ที่พร้อม แล้ว push → Cloudflare จะ deploy ขึ้นโดเมนจริง
