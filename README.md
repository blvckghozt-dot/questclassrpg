# QuestClass RPG (เวอร์ชันสำหรับครูทั่วไป)

ดัดแปลงจากแอป QuestClass RPG ตัวเดิม (artifact บน claude.ai) ให้ครูท่านอื่นใช้ได้โดย **ข้อมูลอยู่ในเบราว์เซอร์ของครูแต่ละท่านเท่านั้น**
ไม่มีเซิร์ฟเวอร์ ไม่มีฐานข้อมูลกลาง เจ้าของเว็บมองไม่เห็นข้อมูลของใคร

## สิ่งที่ต่างจากตัวเดิม
- เก็บข้อมูลใน IndexedDB ของเบราว์เซอร์ (แทนฐานข้อมูล `db` ของ artifact ซึ่งเป็นฐานข้อมูลที่ทุกคนที่เปิดลิงก์ใช้ร่วมกัน)
- ขอให้เบราว์เซอร์เก็บข้อมูลแบบถาวร (`navigator.storage.persist()`) และเปิดหลายแท็บพร้อมกันได้
- ปุ่ม Backup / Excel ดาวน์โหลดไฟล์ตรงจากเบราว์เซอร์
- ซ่อนปุ่ม "ส่งออกไปบ้านนักเรียน" และ "นำเข้าผลจากบ้าน" (ฟีเจอร์นี้ผูกกับ Firebase ของเจ้าของ)
- โหลดไลบรารี Preact/htm และ SheetJS จากโฟลเดอร์ `vendor/` ของเว็บเอง ไม่เรียก CDN ภายนอก (ยังใช้ Google Fonts)
- ยังปิดไม่ให้ search engine เก็บหน้า (`noindex` ใน `index.html`, `_headers`, `robots.txt`) ถ้าจะเปิดให้ใช้จริงให้ลบออก

## ข้อควรรู้สำหรับผู้ใช้
- ข้อมูลหายได้ถ้าล้างประวัติ/ข้อมูลเว็บ ใช้โหมดไม่ระบุตัวตน หรือเปลี่ยนเครื่อง → กด **หอพยากรณ์ → Backup** เป็นประจำ
- ย้ายเครื่อง: Backup จากเครื่องเก่า → Restore ที่เครื่องใหม่

## Deploy ด้วย Cloudflare Pages → https://questclassrpg.mathaday.app
- Framework preset: None • Build command: (เว้นว่าง) • Build output directory: (เว้นว่าง — ไฟล์อยู่ที่ root)
- เป็นไฟล์ static ล้วน ไม่ต้อง build
- Production branch: `live` (ยังไม่สร้าง จนกว่าจะเปิดให้ใช้จริง) → โดเมนจะยังไม่แสดงแอป
- งานพัฒนาอยู่ที่ `main`
- Custom domain: `questclassrpg.mathaday.app`

### เช็กลิสต์ก่อนเปิดให้ใช้
1. ลบ `<meta name="robots" ...>` ใน `index.html`, บรรทัด `X-Robots-Tag` ใน `_headers` และไฟล์ `robots.txt`
2. สร้าง branch `live` จาก commit ที่พร้อม แล้ว push → Cloudflare จะ deploy ขึ้นโดเมนจริง
