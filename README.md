# Đề Tài 03 — Hệ Thống Đặt Vé Sự Kiện Phân Tán

Hệ thống đặt vé sự kiện phân tán theo mô hình **kiến trúc hướng sự kiện bất đồng bộ (Event-Driven / Message Queue Architecture)** sử dụng **Node.js (Express)**, **RabbitMQ**, **Booking Worker**, **PostgreSQL** và **Web Client (Nginx)**.

---

## 1. Kiến trúc hệ thống

```text
+-------------+        HTTP REST         +--------------+      AMQP (Durable)      +------------------+
|  Web Client | -----------------------> |  Ticket API  | -----------------------> |     RabbitMQ     |
|  (Port 8083)| <----------------------- |  (Port 3003) |                          | (Port 5675/15675)|
+-------------+     JSON / Polling       +--------------+                          +------------------+
                                                |                                           |
                                                | 1. Tạo Booking (Pending)                  | 2. Consume Message
                                                |    Tra cứu Event / Booking                |    (Fair Dispatch: prefetch=1)
                                                v                                           v
                                         +----------------------------------------------------+
                                         |               PostgreSQL Database                  |
                                         |    (events, users, bookings - Row-Level Locking)   |
                                         +----------------------------------------------------+
                                                                    ^
                                                                    | 3. Transaction + SELECT ... FOR UPDATE
                                                                    |    Kiểm tra vé -> Confirmed / Rejected
                                                            +----------------+
                                                            | Booking Worker | (Có thể scale N instance song song)
                                                            +----------------+
```

### Luồng xử lý đặt vé bất đồng bộ
1. **Người dùng (Client)** xem danh sách sự kiện (`GET /events`) và gửi yêu cầu đặt vé (`POST /bookings`).
2. **Ticket API** kiểm tra dữ liệu đầu vào, lưu ngay yêu cầu đặt vé vào **PostgreSQL** với trạng thái khởi tạo là **`Pending`**, sau đó đẩy message xác nhận vé bền vững (`persistent: true`) vào hàng đợi **RabbitMQ** và trả kết quả `HTTP 202 Accepted` ngay lập tức cho Client (không bắt người dùng chờ khóa DB).
3. **Booking Worker** lắng nghe hàng đợi `booking_confirmation_queue` trên RabbitMQ:
   - Mở giao dịch PostgreSQL (`BEGIN`).
   - Khóa bản ghi đặt vé và kiểm tra **tính lũy đẳng (Idempotency)**: chỉ xử lý nếu trạng thái đang là `Pending`.
   - Khóa dòng sự kiện bằng **`SELECT ... FOR UPDATE`** (Pessimistic Row-Level Lock) để tuần tự hóa các Worker đang chạy song song.
   - Nếu `available_tickets >= quantity`: trừ số vé còn lại và cập nhật trạng thái thành **`Confirmed`**.
   - Nếu `available_tickets < quantity`: giữ nguyên số vé và cập nhật trạng thái thành **`Rejected`** kèm lý do chi tiết.
   - `COMMIT` giao dịch rồi mới gửi `ACK` về RabbitMQ (đảm bảo không mất tin nhắn nếu Worker gặp sự cố giữa chừng).
4. **Web Client** tự động truy vấn `GET /bookings/{id}` và `GET /users/{userId}/bookings` để cập nhật trạng thái trực tiếp từ `Pending` sang `Confirmed` hoặc `Rejected`.

---

## 2. Điểm nhấn kỹ thuật Hệ phân tán (Dùng khi thuyết trình / bảo vệ)

| Bài toán phân tán | Giải pháp áp dụng trong dự án |
| :--- | :--- |
| **Tách rời dịch vụ & Chịu lỗi (Decoupling & Fault Tolerance)** | Hàng đợi RabbitMQ cấu hình `durable: true`, tin nhắn `persistent: true` + `ConfirmChannel` và `Manual ACK`. Nếu toàn bộ `booking-worker` tạm dừng, Ticket API vẫn nhận đơn `Pending` bình thường; khi Worker chạy lại sẽ tự xử lý hết đơn tồn đọng. |
| **Chống đặt quá số lượng vé (Anti-Overselling / Race Condition)** | Kết hợp 2 lớp bảo vệ: Khóa dòng `SELECT ... FOR UPDATE` trong Transaction tại Worker và ràng buộc toàn vẹn `CHECK (available_tickets >= 0)` ngay trên bảng `events` của PostgreSQL. |
| **Chống xử lý trùng lặp (Idempotency)** | Nếu một message được RabbitMQ phát lại (redelivered), Worker kiểm tra `booking.status !== 'Pending'` để bỏ qua an toàn, không bao giờ trừ vé hai lần. |
| **Mở rộng ngang (Horizontal Scaling)** | `booking-worker` không gắn cứng tên container, sử dụng `channel.prefetch(1)` để phân phối tải công bằng và ghi nhận mã container vào cột `processed_by` giúp quan sát rõ Worker nào xử lý đơn nào. |

---

## 3. Cấu trúc thư mục

```text
.
├── .env                        # Biến môi trường & cấu hình cổng
├── docker-compose.yml          # Khởi chạy toàn bộ 5 thành phần bằng Docker Compose
├── database/
│   └── init.sql                # Lược đồ PostgreSQL (users, events, bookings) & dữ liệu mẫu
├── ticket-api/                 # Dịch vụ REST API + RabbitMQ Producer + Swagger UI
│   ├── Dockerfile
│   ├── package.json
│   └── src/
│       ├── index.js
│       ├── db.js
│       ├── rabbitmq.js
│       ├── swagger.js
│       └── routes/
│           ├── events.js       # GET /events, GET /events/:id
│           ├── bookings.js     # POST /bookings, GET /bookings/:id
│           └── users.js        # GET /users/:userId/bookings
├── booking-worker/             # Dịch vụ Consumer xử lý xác nhận vé bất đồng bộ
│   ├── Dockerfile
│   ├── package.json
│   └── src/
│       ├── worker.js
│       └── db.js
└── client/                     # Giao diện Web trực quan (Nginx + HTML/CSS/JS)
    ├── Dockerfile
    ├── nginx.conf
    └── public/
        ├── index.html
        ├── styles.css
        └── app.js
```

---

## 4. Hướng dẫn cài đặt và chạy hệ thống

### Khởi chạy toàn bộ hệ thống (kèm 2 Worker chạy song song)
```powershell
docker compose up -d --build --scale booking-worker=2
```

### Danh sách địa chỉ truy cập sau khi chạy

| Thành phần | Địa chỉ URL | Ghi chú |
| :--- | :--- | :--- |
| **Giao diện Web Client** | http://localhost:8083 | Đặt vé, theo dõi `Pending -> Confirmed/Rejected`, test đặt vé đồng thời |
| **Ticket API (REST)** | http://localhost:3003 | Base URL của các API theo đề tài |
| **Swagger API Docs** | http://localhost:3003/api-docs | Giao diện test trực tiếp toàn bộ API trên trình duyệt |
| **RabbitMQ Management** | http://localhost:15675 | Tài khoản: `guest` / Mật khẩu: `guest` |
| **PostgreSQL** | `localhost:5435` | DB: `event_booking_db`, User: `ticket_admin`, Pass: `ticket_secret_2026` |

*(Lưu ý: Nếu muốn đổi cổng, chỉ cần chỉnh trong file `.env` rồi chạy lại `docker compose up -d`).*

---

## 5. Danh sách API đầy đủ theo đề bài

### 5.1. Tra cứu danh sách sự kiện và số vé còn lại
```http
GET http://localhost:3003/events
```

### 5.2. Xem chi tiết một sự kiện
```http
GET http://localhost:3003/events/3
```

### 5.3. Gửi yêu cầu đặt vé (Trả về trạng thái `Pending`)
```http
POST http://localhost:3003/bookings
Content-Type: application/json

{
  "eventId": 3,
  "userId": "user01",
  "quantity": 2,
  "fullName": "Nguyễn Văn An"
}
```
Phản hồi tức thì (`HTTP 202 Accepted`):
```json
{
  "id": 3,
  "bookingCode": "BK-261215-A1B2C3",
  "eventId": 3,
  "userId": "user01",
  "quantity": 2,
  "totalPrice": 1700000,
  "status": "Pending",
  "statusReason": "Đang chờ Booking Worker kiểm tra số lượng vé còn lại và xác nhận..."
}
```

### 5.4. Tra cứu trạng thái yêu cầu đặt vé
```http
GET http://localhost:3003/bookings/3
```
Sau khoảng 2 giây khi Worker xử lý xong, `status` sẽ chuyển thành `Confirmed` (nếu đủ vé) hoặc `Rejected` (nếu không đủ vé), kèm tên Worker xử lý trong `processedBy`.

### 5.5. Tra cứu danh sách vé của một người dùng
```http
GET http://localhost:3003/users/user01/bookings
```

---

## 6. Kịch bản Demo bảo vệ đồ án cực hay

### Kịch bản 1: Đặt vé thành công & Đặt vé bị từ chối
1. Mở giao diện Web tại **http://localhost:8083**.
2. Chọn đặt **2 vé** ở **Sự kiện #1** -> Quan sát đơn mới xuất hiện ngay ở trạng thái **`⏳ Pending`**, thanh kiến trúc phía trên sáng đèn báo hàng đợi đang xử lý, và sau 2 giây tự động chuyển sang **`✅ Confirmed`**, số vé sự kiện giảm đi 2.
3. Chọn **Sự kiện #5 (Đã hết vé - còn 0 vé)**, bấm **"Thử đặt (Test từ chối)"** -> Đơn vẫn được Ticket API tiếp nhận ở trạng thái **`⏳ Pending`**, đẩy qua RabbitMQ, sau đó Worker kiểm tra tồn kho = 0 và chuyển sang **`❌ Rejected`**.

### Kịch bản 2: Chống Race Condition / Overselling với nhiều Worker song song
1. Trên giao diện Web, mở khung **"⚡ Mô Phỏng Đặt Vé Đồng Thời"**.
2. Chọn **Sự kiện #3 (Chỉ còn đúng 5 vé)**, nhập **8 request đồng thời**, mỗi request **1 vé**, bấm **"🚀 Bắn đồng thời"**.
3. Hệ thống gửi song song 8 yêu cầu `POST /bookings` cùng lúc. Quan sát bảng kết quả trực tiếp:
   - Cả 8 đơn ban đầu đều là `Pending`.
   - 2 `Booking Worker` chia nhau xử lý từ RabbitMQ (cột `Worker xử lý` hiển thị 2 mã container khác nhau).
   - Kết quả cuối cùng luôn chính xác tuyệt đối: **5 đơn `Confirmed`**, **3 đơn `Rejected`**, số vé còn lại của Sự kiện #3 về đúng **`0`** (không bao giờ bị âm vé).
4. Bấm **"🔄 Reset về 5 vé"** để khôi phục dữ liệu cho lần demo tiếp theo.

### Kịch bản 3: Chứng minh khả năng chịu lỗi (Fault Tolerance) khi Worker sập
1. Tạm dừng toàn bộ Worker:
   ```powershell
   docker compose stop booking-worker
   ```
2. Đặt thử 3 vé trên giao diện Web -> Các đơn giữ nguyên trạng thái `Pending`. Mở RabbitMQ UI (`http://localhost:15675` -> tab **Queues**) sẽ thấy 3 message đang nằm chờ an toàn trong `booking_confirmation_queue`.
3. Khởi động lại (hoặc nhân bản lên 3 Worker):
   ```powershell
   docker compose up -d --scale booking-worker=3
   ```
4. Toàn bộ đơn `Pending` lập tức được các Worker tiêu thụ và cập nhật thành `Confirmed` / `Rejected` trên giao diện Web!
