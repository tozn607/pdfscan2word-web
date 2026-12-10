# PDFScan2Word Web

A pure client-side web port of [python-ocr](https://github.com/tozn607/pdfscan2word) that converts scanned PDFs and images into formatted Word (`.docx`) documents directly in the browser using Google Gemini.

---

## English

### Features
- **Client-Side PDF Rendering & Bleed-Through Filter:** Renders PDF pages via `pdfjs-dist` and applies deterministic contrast/brightness filtering to suppress thin-paper bleed-through before OCR.
- **Flexible Gemini Model Fallback Chain:** Automatically downgrades to the next enabled model when a higher model hits quota (`429` / `RESOURCE_EXHAUSTED`) or becomes unavailable:
  1. `gemini-4-hydrogen` (Gemini 4 Hydrogen)
  2. `gemini-3.8-flash` (Gemini 3.8 Flash)
  3. `gemini-3.6-flash` (Gemini 3.6 Flash)
  4. `gemini-3.5-flash-lite` (Gemini 3.5 Flash Lite)
  - Reorder, enable/disable, add custom model IDs, or clear quota flags from the UI.
- **Native `.docx` Compilation:** Converts extracted Markdown into Word documents with headings, bold/italic text, bordered tables, right-aligned dotted TOC tab stops, and footnotes via `docx`.
- **Page-Pair Merging & Cover Extraction:** Optional left-right spread merging and separate `.jpg` cover export.
- **AI Exercise Solver:** Optional prompt extension to append worked-out solutions at the end of the document.
- **Speed Tiers:** Eco (1 worker / 2.0s delay), Balanced (3 workers / 0.5s delay), Turbo (6 workers / 0s delay).
- **IndexedDB Draft Checkpoints:** Saves progress after each completed block so interrupted runs can resume or export partial `.docx`/`.md` files.
- **Image to PDF Utility:** Merge `.png`, `.jpg`, `.webp`, `.bmp`, and `.heic`/`.heif` images into a PDF with optional compression and enhancement, then send directly to the OCR queue.
- **Bilingual UI (EN / VI) & Light/Dark Theme.**

### Local Development
```bash
npm install
npm run dev
```

### Build & Test
```bash
npm test
npm run build
```

---

## Tiếng Việt

### Tính năng chính
- **Xử lý PDF & Lọc bóng mờ ngay trên trình duyệt:** Render từng trang PDF bằng `pdfjs-dist` và tăng tương phản/độ sáng để loại bỏ chữ hằn từ mặt sau giấy mỏng trước khi gửi OCR.
- **Chuỗi Model Gemini Dự Phòng Linh Hoạt:** Tự động hạ xuống model kế tiếp khi model hiện tại hết quota (`429` / `RESOURCE_EXHAUSTED`) hoặc không khả dụng:
  1. `gemini-4-hydrogen` (Gemini 4 Hydrogen)
  2. `gemini-3.8-flash` (Gemini 3.8 Flash)
  3. `gemini-3.6-flash` (Gemini 3.6 Flash)
  4. `gemini-3.5-flash-lite` (Gemini 3.5 Flash Lite)
  - Cho phép sắp xếp lại thứ tự, bật/tắt từng model, thêm model tùy chỉnh hoặc xóa cờ hết quota ngay trên giao diện.
- **Biên dịch `.docx` trực tiếp:** Chuyển đổi Markdown sang file Word giữ nguyên định dạng tiêu đề, chữ đậm/nghiêng, bảng có viền, mục lục căn tab chấm và chú thích cuối trang.
- **Gộp cặp trang & Tách ảnh bìa:** Hỗ trợ gộp 2 trang trái-phải và lưu riêng trang bìa `.jpg`.
- **AI Giải bài tập:** Tự động nhận diện và thêm phần đáp án chi tiết ở cuối tài liệu.
- **3 Mức Tốc độ:** Tiết kiệm (Eco), Cân bằng (Balanced), Tối đa (Turbo).
- **Lưu bản nháp bằng IndexedDB:** Tự động lưu tiến trình sau mỗi khối hoàn thành để tiếp tục hoặc tải bản nháp `.docx`/`.md` bất kỳ lúc nào.
- **Tiện ích Gộp ảnh thành PDF:** Hỗ trợ `.png`, `.jpg`, `.webp`, `.bmp`, `.heic`/`.heif` kèm nén dung lượng, làm rõ chữ và chuyển thẳng sang hàng đợi OCR.
- **Giao diện song ngữ (EN / VI) & chế độ Sáng/Tối.**

### Chạy cục bộ
```bash
npm install
npm run dev
```

### Kiểm thử & Đóng gói tĩnh
```bash
npm test
npm run build
```
