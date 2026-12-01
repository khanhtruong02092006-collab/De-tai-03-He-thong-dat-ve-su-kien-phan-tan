const crypto = require('crypto');
const express = require('express');
const { pool } = require('../db');
const { publishBookingMessage } = require('../rabbitmq');

const router = express.Router();

function generateBookingCode() {
  const now = new Date();
  const ymd = now.toISOString().slice(2, 10).replace(/-/g, '');
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `BK-${ymd}-${rand}`;
}

function formatBookingRow(row) {
  return {
    id: row.id,
    bookingCode: row.booking_code,
    eventId: row.event_id,
    eventTitle: row.event_title,
    eventCategory: row.event_category,
    eventLocation: row.event_location,
    eventDate: row.event_date,
    ticketPrice: row.event_price !== undefined ? Number(row.event_price) : undefined,
    userId: row.user_id,
    userName: row.user_full_name,
    userEmail: row.user_email,
    quantity: Number(row.quantity),
    totalPrice: Number(row.total_price),
    status: row.status,
    statusReason: row.status_reason,
    processedBy: row.processed_by,
    createdAt: row.created_at,
    processedAt: row.processed_at,
    updatedAt: row.updated_at,
  };
}

/**
 * 3. POST /bookings
 * - Nhận yêu cầu đặt vé từ Client
 * - Lưu yêu cầu vào Database với trạng thái "Pending"
 * - Gửi message xác nhận vé vào hàng đợi RabbitMQ để Booking Worker xử lý bất đồng bộ
 */
router.post('/', async (req, res, next) => {
  const body = req.body || {};

  // Hỗ trợ linh hoạt cả camelCase và snake_case khi chấm bài bằng Postman/cURL
  const rawEventId = body.eventId ?? body.event_id;
  const rawUserId = body.userId ?? body.user_id;
  const rawQuantity = body.quantity ?? body.ticketCount ?? body.ticket_count;
  const rawFullName = body.fullName ?? body.userName ?? body.customerName ?? body.full_name;
  const rawEmail = body.email ?? body.customerEmail;
  const rawPhone = body.phone ?? body.customerPhone;

  const eventId = Number(rawEventId);
  const userId = rawUserId !== undefined && rawUserId !== null ? String(rawUserId).trim() : '';
  const quantity = Number(rawQuantity);

  if (!Number.isInteger(eventId) || eventId <= 0) {
    return res.status(400).json({
      error: 'Trường eventId là bắt buộc và phải là số nguyên dương.',
    });
  }

  if (!userId) {
    return res.status(400).json({
      error: 'Trường userId là bắt buộc.',
    });
  }

  if (!Number.isInteger(quantity) || quantity <= 0) {
    return res.status(400).json({
      error: 'Số lượng vé đặt (quantity) phải là số nguyên lớn hơn 0.',
    });
  }

  if (quantity > 100) {
    return res.status(400).json({
      error: 'Mỗi yêu cầu chỉ được đặt tối đa 100 vé.',
    });
  }

  const client = await pool.connect();
  let createdBooking = null;

  try {
    await client.query('BEGIN');

    // Kiểm tra sự kiện tồn tại (không trừ vé ở API — việc kiểm tra tồn kho và trừ vé do Worker xử lý bất đồng bộ)
    const eventRes = await client.query(
      `SELECT id, title, category, location, event_date, price, available_tickets
       FROM events
       WHERE id = $1`,
      [eventId]
    );

    if (eventRes.rowCount === 0) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        error: `Không tìm thấy sự kiện với eventId = ${eventId}.`,
      });
    }

    const event = eventRes.rows[0];

    // Tự động tạo hoặc cập nhật thông tin người dùng nếu chưa có trong bảng users
    const cleanFullName =
      rawFullName && String(rawFullName).trim() !== '' ? String(rawFullName).trim() : null;
    const cleanEmail = rawEmail && String(rawEmail).trim() !== '' ? String(rawEmail).trim() : null;
    const cleanPhone = rawPhone && String(rawPhone).trim() !== '' ? String(rawPhone).trim() : null;

    const userRes = await client.query(
      `INSERT INTO users (id, full_name, email, phone)
       VALUES ($1, COALESCE($2, $3), $4, $5)
       ON CONFLICT (id) DO UPDATE
       SET full_name = COALESCE($2, users.full_name),
           email = COALESCE($4, users.email),
           phone = COALESCE($5, users.phone)
       RETURNING id, full_name, email`,
      [userId, cleanFullName, `Khách hàng (${userId})`, cleanEmail, cleanPhone]
    );

    const user = userRes.rows[0];
    const bookingCode = generateBookingCode();
    const totalPrice = Number(event.price) * quantity;

    // Tạo bản ghi đặt vé với trạng thái khởi tạo là Pending
    const bookingInsert = await client.query(
      `INSERT INTO bookings (
         booking_code, event_id, user_id, quantity, total_price, status, status_reason
       )
       VALUES ($1, $2, $3, $4, $5, 'Pending', $6)
       RETURNING *`,
      [
        bookingCode,
        eventId,
        userId,
        quantity,
        totalPrice,
        'Đang chờ Booking Worker kiểm tra số lượng vé còn lại và xác nhận...',
      ]
    );

    // Commit giao dịch trước khi đẩy message vào RabbitMQ để đảm bảo Worker luôn đọc thấy bản ghi Pending
    await client.query('COMMIT');

    const bookingRow = bookingInsert.rows[0];
    createdBooking = {
      ...bookingRow,
      event_title: event.title,
      event_category: event.category,
      event_location: event.location,
      event_date: event.event_date,
      event_price: event.price,
      user_full_name: user.full_name,
      user_email: user.email,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    return next(err);
  } finally {
    client.release();
  }

  // Đưa yêu cầu xác nhận vé vào RabbitMQ
  try {
    await publishBookingMessage({
      bookingId: createdBooking.id,
      bookingCode: createdBooking.booking_code,
      eventId: createdBooking.event_id,
      userId: createdBooking.user_id,
      quantity: Number(createdBooking.quantity),
      requestedAt: new Date().toISOString(),
    });

    console.log(
      `[Ticket API] Đã tạo Booking #${createdBooking.id} (${createdBooking.booking_code}) [Pending] và gửi vào RabbitMQ.`
    );

    return res.status(202).json(formatBookingRow(createdBooking));
  } catch (mqErr) {
    console.error(
      `[Ticket API] Lỗi đẩy message RabbitMQ cho Booking #${createdBooking.id}:`,
      mqErr.message
    );

    // Đánh dấu lỗi nếu không gửi được vào RabbitMQ để tránh treo trạng thái vô hạn
    await pool
      .query(
        `UPDATE bookings
         SET status = 'Rejected',
             status_reason = 'Hệ thống hàng đợi RabbitMQ tạm thời gián đoạn, vui lòng thử lại.',
             updated_at = NOW()
         WHERE id = $1 AND status = 'Pending'`,
        [createdBooking.id]
      )
      .catch(() => {});

    return res.status(503).json({
      error: 'Không thể gửi yêu cầu xác nhận vé vào RabbitMQ. Vui lòng thử lại sau.',
      bookingId: createdBooking.id,
    });
  }
});

/**
 * 4. GET /bookings/:id
 * Tra cứu trạng thái yêu cầu đặt vé (hỗ trợ cả ID số nguyên hoặc mã vé BK-...)
 */
router.get('/:id', async (req, res, next) => {
  try {
    const rawId = String(req.params.id).trim();
    const isNumericId = /^\d+$/.test(rawId);

    const queryText = `
      SELECT b.*,
             e.title AS event_title,
             e.category AS event_category,
             e.location AS event_location,
             e.event_date AS event_date,
             e.price AS event_price,
             u.full_name AS user_full_name,
             u.email AS user_email
      FROM bookings b
      JOIN events e ON e.id = b.event_id
      JOIN users u ON u.id = b.user_id
      WHERE ${isNumericId ? 'b.id = $1' : 'UPPER(b.booking_code) = UPPER($1)'}
    `;

    const param = isNumericId ? Number(rawId) : rawId;
    const result = await pool.query(queryText, [param]);

    if (result.rowCount === 0) {
      return res.status(404).json({
        error: `Không tìm thấy yêu cầu đặt vé với mã "${rawId}".`,
      });
    }

    res.json(formatBookingRow(result.rows[0]));
  } catch (err) {
    next(err);
  }
});

module.exports = {
  router,
  formatBookingRow,
};
