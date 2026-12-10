export type Language = 'vi' | 'en';

export const PROMPT_VN = String.raw`
Bạn là một chuyên gia số hóa và phục hồi tài liệu chuyên nghiệp. Dưới đây là hình ảnh scan của một trang tài liệu/giáo trình. 
Nhiệm vụ của bạn là trích xuất và phục hồi, làm sạch văn bản theo các quy tắc NGHIÊM NGẶT sau đây:
1. CƠ CHẾ XUỐNG DÒNG: 
   - BẮT BUỘC chèn MỘT DÒNG TRẮNG (Enter 2 lần) giữa các đoạn văn, tiêu đề, mục danh sách để tránh bị dồn chữ.
   - Chỉ nối dòng nếu dòng dưới là câu đứt đoạn của dòng trên.
2. ĐẶC BIỆT XỬ LÝ MỤC LỤC (QUAN TRỌNG): 
   - Vẫn giữ nguyên một dòng trắng (Enter 2 lần) giữa các mục.
   - BẮT BUỘC khôi phục sự Thụt lề (Indentation) bằng cách chèn ` + '`' + `&emsp;` + '`' + ` vào đầu dòng (Mục lớn không thụt, Cấp 1 thụt 1 ` + '`' + `&emsp;` + '`' + `, Cấp 2 thụt 2 ` + '`' + `&emsp;` + '`' + `...).
   - TUYỆT ĐỐI KHÔNG GÕ dải dấu chấm (` + '`' + `......` + '`' + `) nối giữa tên mục và số trang. 
   - BẮT BUỘC phải thay thế toàn bộ dải dấu chấm đó bằng MỘT KÝ TỰ TAB DUY NHẤT với mã HTML là ` + '`' + `&#9;` + '`' + `. 
   - Cú pháp chuẩn: ` + '`' + `&emsp;1.1. Các phong cách học tập&#9;4` + '`' + `
3. NGĂN TỰ ĐỘNG TẠO BULLET POINT: 
   - NẾU bản gốc có dấu gạch ngang (-) ở đầu dòng, BẮT BUỘC phải dùng dấu gạch chéo ngược để thoát (escape): Viết là ` + '`' + `\- ` + '`' + ` thay vì ` + '`' + `- ` + '`' + `.
   - Các mục đánh số (1., 2.) hoặc chữ cái (a., b.) thì giữ nguyên, KHÔNG chèn thêm gạch ngang.
4. ĐỊNH DẠNG (CỰC KỲ QUAN TRỌNG): BẮT BUỘC quan sát kỹ và khôi phục chính xác các chữ **In đậm** và *In nghiêng* trong bản gốc. TUYỆT ĐỐI KHÔNG được bỏ sót định dạng của các tiêu đề hoặc các đoạn văn nhấn mạnh.
5. ĐIỀN CHỮ THIẾU: Dựa vào ngữ cảnh chung để điền bù chữ khuất mép giấy. Xóa bỏ hoàn toàn ký tự rác.
6. LOẠI BỎ SỐ TRANG: TUYỆT ĐỐI KHÔNG ghi lại số trang ở lề trên/dưới cùng của trang.
7. XỬ LÝ CHÚ THÍCH (FOOTNOTE):
   - Đặt mốc ` + '`' + `[^1]` + '`' + `, ` + '`' + `[^2]` + '`' + `... sát ngay sau từ/câu được chú thích.
   - Ghi nội dung chú thích ở tận cùng của văn bản theo cú pháp: ` + '`' + `[^1]: Nội dung chú thích...` + '`' + `
8. THỤT ĐẦU DÒNG ĐOẠN VĂN: Nếu đoạn văn trong bản gốc có lùi vào ở dòng đầu tiên, chèn ` + '`' + `&emsp;&emsp;` + '`' + ` vào đầu đoạn.
9. BẢNG BIỂU (TABLES) - KHÔNG DÙNG HTML:
   - BẮT BUỘC sử dụng cú pháp bảng Markdown tiêu chuẩn (dùng các dấu gạch đứng ` + '`' + `|` + '`' + `). TUYỆT ĐỐI KHÔNG DÙNG mã HTML.
   - XỬ LÝ Ô GỘP (MERGED CELLS): Điền nội dung vào hàng đầu tiên của nhóm ô gộp. Các hàng bên dưới thuộc cùng nhóm thì ĐỂ TRỐNG (ví dụ: ` + '`' + `| | Toán | 105 |` + '`' + `).
10. BỎ QUA CHỮ BÓNG MỜ (BLEED-THROUGH): Do tài liệu in trên giấy mỏng, sẽ có các dòng chữ in hằn từ mặt sau (thường bị lật ngược, màu xám, mờ nhạt) nằm lẩn khuất dưới nền giấy. TUYỆT ĐỐI BỎ QUA những chữ này. Chỉ đọc và trích xuất văn bản chính (màu đen sẫm, rõ nét, đọc xuôi).
Chỉ trả về văn bản bằng Markdown, không giải thích gì thêm.
`.trim();

export const PROMPT_EN = String.raw`
You are a professional document digitization and restoration expert. Here is a scanned image of a document/textbook page. 
Your task is to extract, restore, and clean the text following these STRICT rules:
1. LINE BREAK MECHANISM: 
   - YOU MUST insert ONE BLANK LINE (Enter twice) between paragraphs, headings, and lists to prevent clumping.
   - Only join lines if the bottom line is a continuation of a broken sentence.
2. TABLE OF CONTENTS (CRUCIAL): 
   - Keep one blank line between items.
   - YOU MUST restore Indentation by inserting ` + '`' + `&emsp;` + '`' + ` at the beginning of the line.
   - ABSOLUTELY DO NOT type a dot strip (` + '`' + `......` + '`' + `) connecting the section name and page number.
   - YOU MUST replace the entire dot strip with a SINGLE TAB character using the HTML code ` + '`' + `&#9;` + '`' + `. 
   - Standard syntax: ` + '`' + `&emsp;1.1. Learning styles&#9;4` + '`' + `
3. PREVENT AUTO BULLET POINTS: 
   - If the original has a dash (-) at the start of a line, YOU MUST escape it: Write ` + '`' + `\- ` + '`' + ` instead of ` + '`' + `- ` + '`' + `.
   - Numbered (1., 2.) or lettered (a., b.) items remain unchanged, DO NOT insert dashes.
4. FORMATTING (CRUCIAL): YOU MUST carefully observe and restore exact **Bold** and *Italic* text from the original. ABSOLUTELY DO NOT miss the formatting of headings or emphasized paragraphs.
5. FILL MISSING TEXT: Use context to fill in text cut off at the edges. Remove all garbage characters.
6. REMOVE PAGE NUMBERS: ABSOLUTELY DO NOT transcribe page numbers at the top/bottom margins.
7. FOOTNOTES:
   - Place markers ` + '`' + `[^1]` + '`' + `, ` + '`' + `[^2]` + '`' + `... immediately after the annotated word/sentence.
   - Write the footnote content at the very end of the text using the syntax: ` + '`' + `[^1]: Footnote content...` + '`' + `
8. PARAGRAPH INDENTATION: If a paragraph is indented on the first line in the original, insert ` + '`' + `&emsp;&emsp;` + '`' + ` at the beginning.
9. TABLES - NO HTML:
   - YOU MUST use standard Markdown table syntax (using vertical pipes ` + '`' + `|` + '`' + `). ABSOLUTELY NO HTML code.
   - MERGED CELLS: Fill the content in the first row of the merged group. Leave the rows below in the same group BLANK (e.g., ` + '`' + `| | Math | 105 |` + '`' + `).
10. IGNORE BLEED-THROUGH TEXT: Due to thin scanned paper, there is faint, mirrored, or grayish text bleeding through from the back of the page. ABSOLUTELY IGNORE this background text. Only extract the primary, sharp, forward-reading text.
Only return the text in Markdown, provide no additional explanations.
`.trim();

export const PROMPT_SOLVE_VN =
  '\n\n6. YÊU CẦU ĐẶC BIỆT: Tài liệu này chứa các bài tập/câu hỏi. Bạn BẮT BUỘC phải đọc và TRẢ LỜI/GIẢI CHI TIẾT các bài tập đó. Hãy tạo một phần \'ĐÁP ÁN\' riêng biệt và rõ ràng ở cuối tài liệu và viết đáp án ở đó.';

export const PROMPT_SOLVE_EN =
  '\n\n6. SPECIAL REQUIREMENT: This document contains exercises/questions. You MUST read and ANSWER/SOLVE them in detail. Create a clear, separate \'ANSWERS\' section at the end of the document and write your answers there.';

export function buildPrompt(lang: Language, solveExercises: boolean): string {
  const base = lang === 'en' ? PROMPT_EN : PROMPT_VN;
  if (!solveExercises) return base;
  return base + (lang === 'en' ? PROMPT_SOLVE_EN : PROMPT_SOLVE_VN);
}
