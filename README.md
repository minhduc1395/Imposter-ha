# Ai là gián điệp?

App quản trò online cho trò chơi đoán gián điệp. Chủ phòng tạo phòng, gửi link, mọi người vào bằng điện thoại và app tự chia từ khoá.

## Cách chơi

1. Chủ phòng tạo phòng rồi gửi link (hoặc mã QR, mã phòng 5 chữ) cho mọi người. Ai vào cũng chỉ cần nhập tên.
2. Chủ phòng chọn số **gián điệp**, số **mũ trắng**, ngôn ngữ từ khoá (Tiếng Việt / English) và chủ đề. Những người còn lại là **dân thường**.
3. Bấm bắt đầu: dân thường nhận chung một từ, gián điệp nhận chung một từ khác gần nghĩa, mũ trắng không có từ. Dân thường và gián điệp không biết mình thuộc phe nào.
4. Trong ván chỉ chủ phòng thao tác được. App xếp sẵn thứ tự nói: mũ trắng không bao giờ nói đầu; từ ván thứ hai, người bị lật bài cuối cùng ở ván trước nói đầu (nếu người đó không phải mũ trắng ở ván mới).
5. Sau mỗi vòng bỏ phiếu, chủ phòng bấm **Lật bài** người bị loại. Cả phòng chỉ thấy vai trò, không thấy từ. Màn hình người bị loại chuyển sang "Bạn đã bị loại".
6. Mũ trắng chỉ được đoán sau khi bị loại, một lần, phải gõ đúng **cả hai từ** (của dân thường và của gián điệp, không cần đúng thứ tự). Đúng cả hai là mũ trắng thắng. Đoán sai thì app không công bố hai từ đã đoán (tắt được lượt đoán trong cài đặt).
7. Dân thường thắng khi loại hết gián điệp và mũ trắng. Gián điệp thắng khi số dân thường còn lại ít hơn hoặc bằng số gián điệp còn lại. Hết ván app lật toàn bộ vai và hai từ khoá, chủ phòng bấm **Chơi ván mới** để chơi tiếp với cùng nhóm.

Tuỳ chọn thêm: chủ phòng có thể tắt "Chủ phòng cùng chơi" để làm quản trò thuần (xem được hết bài, tự nhập cặp từ riêng).

## Cấu trúc

| Đường dẫn | Nội dung |
| --- | --- |
| `index.html`, `css/`, `js/` | Web tĩnh, không cần build |
| `js/config.js` | URL và khoá publishable của Supabase |
| `Dockerfile`, `nginx.conf.template` | Đóng gói web để chạy trên Cloud Run |
| `supabase/migrations/001_imposter_schema.sql` | Bảng + các hàm RPC `imp_*` |
| `supabase/migrations/002_imposter_words.sql` | Bộ từ khoá. Mỗi cặp (từ dân thường, từ gián điệp) phải có 3–5 điểm chung ghi trong cột `common`; database từ chối cặp không đủ |

Vai trò và từ khoá chỉ nằm trên server. Các bảng bật RLS không có policy nên trình duyệt không đọc trực tiếp được; mọi thao tác đi qua hàm RPC và mỗi người chỉ nhận về đúng phần mình được biết.

## Tự cài đặt

1. Tạo project Supabase, mở SQL Editor và chạy lần lượt hai file trong `supabase/migrations/`.
2. Điền `supabaseUrl` và `supabaseKey` (khoá publishable / anon) vào `js/config.js`.
3. Đưa thư mục này lên bất kỳ dịch vụ web tĩnh nào (GitHub Pages, Netlify, Vercel, Cloudflare Pages).

### Deploy lên Google Cloud Run

Repo có sẵn `Dockerfile` (nginx phục vụ web tĩnh). Trong Cloud Shell hoặc máy đã đăng nhập `gcloud`:

```bash
git clone https://github.com/minhduc1395/Imposter-ha && cd Imposter-ha
gcloud run deploy imposter-ha --source . --region asia-southeast1 --allow-unauthenticated
```

Lệnh in ra `Service URL`, đó là link chơi.

Link mời có dạng `https://<địa-chỉ-web>/?room=ABCDE`.
