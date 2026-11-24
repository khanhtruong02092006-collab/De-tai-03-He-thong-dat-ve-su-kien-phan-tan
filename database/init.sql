-- =====================================================================
-- ĐỀ TÀI 03: HỆ THỐNG ĐẶT VÉ SỰ KIỆN PHÂN TÁN
-- Khởi tạo Schema & Dữ liệu mẫu PostgreSQL
-- =====================================================================

-- 1. Bảng Người dùng (users)
CREATE TABLE IF NOT EXISTS users (
    id VARCHAR(64) PRIMARY KEY,
    full_name VARCHAR(150) NOT NULL,
    email VARCHAR(150),
    phone VARCHAR(30),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Bảng Sự kiện (events)
-- Ràng buộc CHECK đảm bảo số vé còn lại không bao giờ âm (chống overselling ở tầng DB)
CREATE TABLE IF NOT EXISTS events (
    id SERIAL PRIMARY KEY,
    title VARCHAR(255) NOT NULL,
    description TEXT,
    category VARCHAR(100) NOT NULL DEFAULT 'Sự kiện',
    location VARCHAR(255) NOT NULL,
    event_date TIMESTAMPTZ NOT NULL,
    price NUMERIC(12, 0) NOT NULL DEFAULT 0 CHECK (price >= 0),
    total_tickets INTEGER NOT NULL CHECK (total_tickets >= 0),
    available_tickets INTEGER NOT NULL CHECK (available_tickets >= 0 AND available_tickets <= total_tickets),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Bảng Yêu cầu đặt vé (bookings)
-- Trạng thái chuẩn theo đề tài: Pending -> Confirmed | Rejected
CREATE TABLE IF NOT EXISTS bookings (
    id SERIAL PRIMARY KEY,
    booking_code VARCHAR(32) UNIQUE NOT NULL,
    event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    total_price NUMERIC(14, 0) NOT NULL DEFAULT 0 CHECK (total_price >= 0),
    status VARCHAR(20) NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Confirmed', 'Rejected')),
    status_reason TEXT,
    processed_by VARCHAR(100),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Chỉ mục tối ưu truy vấn
CREATE INDEX IF NOT EXISTS idx_bookings_user_id ON bookings(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bookings_event_id ON bookings(event_id);
CREATE INDEX IF NOT EXISTS idx_bookings_status ON bookings(status);

-- =====================================================================
-- DỮ LIỆU MẪU (SEED DATA)
-- =====================================================================

INSERT INTO users (id, full_name, email, phone) VALUES
    ('user01', 'Nguyễn Văn An', 'an.nguyen@student.edu.vn', '0901234567'),
    ('user02', 'Trần Thị Bình', 'binh.tran@student.edu.vn', '0912345678'),
    ('user03', 'Lê Hoàng Nam', 'nam.le@student.edu.vn', '0987654321'),
    ('user04', 'Phạm Minh Châu', 'chau.pham@student.edu.vn', '0933445566')
ON CONFLICT (id) DO NOTHING;

INSERT INTO events (title, description, category, location, event_date, price, total_tickets, available_tickets) VALUES
    (
        'Live Concert: Anh Trai Vượt Ngàn Chông Gai 2026',
        'Đêm nhạc quy mô lớn quy tụ hơn 30 nghệ sĩ hàng đầu với hệ thống sân khấu ánh sáng 3D hiện đại.',
        'Âm nhạc',
        'SVĐ Quốc gia Mỹ Đình, Hà Nội',
        '2027-01-20 19:30:00+07',
        1500000,
        200,
        148
    ),
    (
        'Vietnam Distributed Systems & Cloud Summit 2026',
        'Hội nghị chuyên sâu về Hệ phân tán, Microservices, Message Queue (RabbitMQ/Kafka) và High Concurrency.',
        'Công nghệ',
        'Trung tâm Hội nghị Quốc gia, Hà Nội',
        '2027-01-12 08:30:00+07',
        450000,
        120,
        85
    ),
    (
        'Chung Kết VCS Mùa Đông - Vé VIP Giới Hạn (Demo Tranh Chấp Vé)',
        'Sự kiện chỉ còn đúng 5 vé cuối cùng để dễ dàng kiểm thử kịch bản nhiều người đặt vé đồng thời (Race Condition & chống Overselling).',
        'Esports',
        'Nhà thi đấu Quân khu 7, TP.HCM',
        '2026-12-28 17:00:00+07',
        850000,
        50,
        5
    ),
    (
        'Đêm Nhạc Acoustic: Hoàng Hôn Trên Đồi Thông',
        'Không gian âm nhạc acoustic ấm cúng giữa rừng thông Đà Lạt cùng đồ uống miễn phí.',
        'Âm nhạc',
        'Đồi Mây Lang Thang, Đà Lạt',
        '2027-02-14 16:30:00+07',
        650000,
        60,
        24
    ),
    (
        'Workshop Thực Chiến Kiến Trúc Event-Driven (Đã Hết Vé)',
        'Sự kiện mẫu có số vé còn lại bằng 0 để kiểm thử luồng Worker tự động chuyển trạng thái từ Pending sang Rejected.',
        'Hội thảo',
        'Khu Công nghệ cao Hòa Lạc, Hà Nội',
        '2026-12-22 09:00:00+07',
        300000,
        40,
        0
    );

INSERT INTO bookings (booking_code, event_id, user_id, quantity, total_price, status, status_reason, processed_by, created_at, processed_at) VALUES
    (
        'BK-INIT-0001',
        1,
        'user01',
        2,
        3000000,
        'Confirmed',
        'Xác nhận đặt vé thành công',
        'seed-worker',
        NOW() - INTERVAL '30 minutes',
        NOW() - INTERVAL '29 minutes 58 seconds'
    ),
    (
        'BK-INIT-0002',
        5,
        'user01',
        2,
        600000,
        'Rejected',
        'Từ chối: Không đủ số lượng vé còn lại (còn 0 vé, yêu cầu 2 vé)',
        'seed-worker',
        NOW() - INTERVAL '15 minutes',
        NOW() - INTERVAL '14 minutes 58 seconds'
    );
