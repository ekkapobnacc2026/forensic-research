# ราชกิจจานุเบกษา · Legal Document Explorer

เว็บแอปค้นชื่อเอกสารและเนื้อหา OCR ในชุดข้อมูล [Open Law Data Thailand — soc-ratchakitcha](https://huggingface.co/datasets/open-law-data-thailand/soc-ratchakitcha) ตามปี พ.ศ. และหัวข้อเรื่องร่ำรวยผิดปกติ / ให้ทรัพย์สินตกเป็นของแผ่นดิน รองรับการเปิด PDF ต้นฉบับ และดาวน์โหลด PDF ที่พบเป็น ZIP

## เริ่มใช้งาน

```bash
npm install
npm run dev
```

เปิด URL ที่ Vite แสดงขึ้นมาเพื่อใช้งานในเครื่อง

## การทำงานของข้อมูล

- เลือกปี พ.ศ. ได้หลายปี และเรียก Hugging Face Hub API เพื่ออ่าน metadata (`meta/{ปี}/{เดือน}`) และ OCR (`ocr/openlawdata-ocr/{ปี}/{เดือน}`) เฉพาะปีที่เลือก ไม่ดาวน์โหลดทั้งคลัง
- แสดงตัวเลขเป็นเลขอารบิก เลือกค้นจากชื่อเอกสาร เนื้อหา OCR หรือทั้งสองส่วนได้
- ค่าเริ่มต้นใส่คำค้นสำคัญ 5 วลี ได้แก่ `ร่ำรวยผิดปกติ`, `ทรัพย์สินตกเป็นของแผ่นดิน`, `คำสั่งตามมติที่ประชุมใหญ่ศาลฎีกา`, `ในพระปรมาภิไธยพระมหากษัตริย์` และ `ศาลฎีกาแผนกคดีอาญาของผู้ดำรงตำแหน่งทางการเมือง`; ใช้ `;` คั่นคำค้น และเอกสารต้องมีครบทุกวลีที่ระบุ จึงจะแสดงผล
- ใช้ `pdf_file` เชื่อมผล OCR กับ metadata เพื่อแสดงวันประกาศ รายละเอียด และ PDF ต้นฉบับ เมื่อมีข้อมูลในฐาน
- ผลค้นหาและไฟล์ต้นทางถูกดึงตามต้องการจาก Hugging Face ในเบราว์เซอร์ ไม่มีการคัดลอกหรือเก็บฐานข้อมูลของผู้ใช้ไว้ในแอป
- ZIP ถูกประกอบในเบราว์เซอร์ด้วย JSZip และดึง PDF จาก URL ต้นฉบับโดยตรง เนื่องจาก GitHub Pages เป็น static hosting
- การรวม PDF ใน ZIP ขึ้นกับ CORS ที่เว็บไซต์ต้นทางอนุญาต หากเบราว์เซอร์บล็อกการดึงข้ามโดเมน ZIP จะมีไฟล์รายการที่ดึงไม่สำเร็จพร้อม URL ต้นทางให้เปิดดาวน์โหลดแยกได้

## Build และ deploy ไป GitHub Pages

```bash
npm ci
npm run build
```

GitHub Actions workflow อยู่ที่ `.github/workflows/pages.yml`:

- Push เข้า `main` จะ build และ deploy ไป GitHub Pages อัตโนมัติ
- Pull request จะ build ตรวจสอบ แต่ไม่ deploy; หากต้องการสั่งเอง ให้เลือก branch `main` ใน Actions → **Build and deploy to GitHub Pages** → Run workflow
- ไม่ต้องเพิ่ม deployment secrets; ใน GitHub Repository Settings → Pages ให้เลือก **GitHub Actions** เป็น source ครั้งแรก
- Workflow ตั้ง `VITE_BASE_PATH=/forensic-research/` สำหรับ project page ของ repository นี้

GitHub Pages เป็น static hosting; GitHub Actions สร้างไฟล์จาก `dist` แล้ว publish ผ่าน Pages artifact

## หมายเหตุ

ข้อมูลจัดทำเพื่อการค้นคว้าเบื้องต้น ชื่อเรื่องและลิงก์ PDF เป็นไปตามชุดข้อมูลต้นทาง โปรดตรวจสอบเอกสารฉบับทางการก่อนใช้อ้างอิงทางกฎหมาย
