const express = require('express');
const { pool } = require('../db');
const { formatBookingRow } = require('./bookings');

const router = express.Router();

/**
 * API bổ trợ giao diện: GET /users
 * Lấy danh sách người dùng có trong hệ thống để chọn nhanh trên giao diện Client
 */
router.get('/', async (_req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT u.id, u.full_name, u.email, u.phone, u.created_at,
              COUNT(b.id)::int AS total_bookings,
              COALESCE(SUM(b.quantity) FILTER (WHERE b.status = 'Confirmed'), 0)::int AS confirmed_tickets
       FROM users u
       LEFT JOIN bookings b ON b.user_id = u.id
       GROUP BY u.id
       ORDER BY u.created_at ASC`
    );

    res.json(
      result.rows.map((u) => ({
        id: u.id,
        fullName: u.full_name,
        email: u.email,
        phone: u.phone,
        totalBookings: u.total_bookings,
        confirmedTickets: u.confirmed_tickets,
        createdAt: u.created_at,
      }))
    );
  } catch (err) {
    next(err);
  }
});

/**
 * 5. GET /users/:userId/bookings
 * Tra cứu danh sách vé / yêu cầu đặt vé của một người dùng
 */
router.get('/:userId/bookings', async (req, res, next) => {
  try {
    const userId = String(req.params.userId).trim();
    if (!userId) {
      return res.status(400).json({
        error: 'Mã người dùng (userId) không hợp lệ.',
      });
    }

    const result = await pool.query(
      `SELECT b.*,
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
       WHERE b.user_id = $1
       ORDER BY b.created_at DESC, b.id DESC`,
      [userId]
    );

    res.json(result.rows.map(formatBookingRow));
  } catch (err) {
    next(err);
  }
});

module.exports = router;
