const express = require('express');
const { pool } = require('../db');

const router = express.Router();

function formatEventRow(row) {
  const totalTickets = Number(row.total_tickets);
  const availableTickets = Number(row.available_tickets);
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    category: row.category,
    location: row.location,
    eventDate: row.event_date,
    price: Number(row.price),
    totalTickets,
    availableTickets,
    soldTickets: Math.max(0, totalTickets - availableTickets),
    isSoldOut: availableTickets <= 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * 1. GET /events
 * Tra cứu danh sách sự kiện và số vé còn lại
 */
router.get('/', async (_req, res, next) => {
  try {
    const result = await pool.query(
      `SELECT id, title, description, category, location, event_date,
              price, total_tickets, available_tickets, created_at, updated_at
       FROM events
       ORDER BY id ASC`
    );
    res.json(result.rows.map(formatEventRow));
  } catch (err) {
    next(err);
  }
});

/**
 * 2. GET /events/:id
 * Xem chi tiết một sự kiện và số vé còn lại
 */
router.get('/:id', async (req, res, next) => {
  try {
    const eventId = Number(req.params.id);
    if (!Number.isInteger(eventId) || eventId <= 0) {
      return res.status(400).json({
        error: 'Mã sự kiện (id) phải là số nguyên dương.',
      });
    }

    const eventRes = await pool.query(
      `SELECT id, title, description, category, location, event_date,
              price, total_tickets, available_tickets, created_at, updated_at
       FROM events
       WHERE id = $1`,
      [eventId]
    );

    if (eventRes.rowCount === 0) {
      return res.status(404).json({
        error: `Không tìm thấy sự kiện với id = ${eventId}.`,
      });
    }

    const statsRes = await pool.query(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'Pending')::int AS pending_requests,
         COUNT(*) FILTER (WHERE status = 'Confirmed')::int AS confirmed_requests,
         COUNT(*) FILTER (WHERE status = 'Rejected')::int AS rejected_requests,
         COALESCE(SUM(quantity) FILTER (WHERE status = 'Confirmed'), 0)::int AS confirmed_tickets
       FROM bookings
       WHERE event_id = $1`,
      [eventId]
    );

    const formatted = formatEventRow(eventRes.rows[0]);
    formatted.bookingStats = {
      pendingRequests: statsRes.rows[0].pending_requests,
      confirmedRequests: statsRes.rows[0].confirmed_requests,
      rejectedRequests: statsRes.rows[0].rejected_requests,
      confirmedTickets: statsRes.rows[0].confirmed_tickets,
    };

    res.json(formatted);
  } catch (err) {
    next(err);
  }
});

/**
 * API bổ trợ demo: POST /events
 * Tạo sự kiện mới
 */
router.post('/', async (req, res, next) => {
  try {
    const {
      title,
      description = '',
      category = 'Sự kiện',
      location,
      eventDate,
      price = 0,
      totalTickets,
      availableTickets,
    } = req.body || {};

    if (!title || String(title).trim() === '') {
      return res.status(400).json({ error: 'Tên sự kiện (title) không được để trống.' });
    }
    if (!location || String(location).trim() === '') {
      return res.status(400).json({ error: 'Địa điểm (location) không được để trống.' });
    }

    const total = Number(totalTickets);
    if (!Number.isInteger(total) || total < 0) {
      return res.status(400).json({ error: 'Tổng số vé (totalTickets) phải là số nguyên >= 0.' });
    }

    const available = availableTickets !== undefined ? Number(availableTickets) : total;
    if (!Number.isInteger(available) || available < 0 || available > total) {
      return res.status(400).json({
        error: 'Số vé còn lại (availableTickets) phải nằm trong khoảng từ 0 đến totalTickets.',
      });
    }

    const parsedDate = eventDate ? new Date(eventDate) : new Date(Date.now() + 7 * 86400000);
    if (Number.isNaN(parsedDate.getTime())) {
      return res.status(400).json({ error: 'Thời gian sự kiện (eventDate) không hợp lệ.' });
    }

    const ticketPrice = Number(price);
    if (Number.isNaN(ticketPrice) || ticketPrice < 0) {
      return res.status(400).json({ error: 'Giá vé (price) phải >= 0.' });
    }

    const insertRes = await pool.query(
      `INSERT INTO events (title, description, category, location, event_date, price, total_tickets, available_tickets)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        String(title).trim(),
        String(description).trim(),
        String(category).trim() || 'Sự kiện',
        String(location).trim(),
        parsedDate.toISOString(),
        ticketPrice,
        total,
        available,
      ]
    );

    res.status(201).json(formatEventRow(insertRes.rows[0]));
  } catch (err) {
    next(err);
  }
});

/**
 * API bổ trợ demo: POST /events/:id/reset
 * Khôi phục lại số lượng vé để thuận tiện demo nhiều lần trên lớp
 */
router.post('/:id/reset', async (req, res, next) => {
  try {
    const eventId = Number(req.params.id);
    if (!Number.isInteger(eventId) || eventId <= 0) {
      return res.status(400).json({ error: 'Mã sự kiện (id) không hợp lệ.' });
    }

    const eventCheck = await pool.query('SELECT id, total_tickets FROM events WHERE id = $1', [
      eventId,
    ]);
    if (eventCheck.rowCount === 0) {
      return res.status(404).json({ error: `Không tìm thấy sự kiện với id = ${eventId}.` });
    }

    const total = Number(eventCheck.rows[0].total_tickets);
    const requestedAvailable =
      req.body && req.body.availableTickets !== undefined
        ? Number(req.body.availableTickets)
        : eventId === 3
          ? Math.min(5, total)
          : total;

    if (
      !Number.isInteger(requestedAvailable) ||
      requestedAvailable < 0 ||
      requestedAvailable > total
    ) {
      return res.status(400).json({
        error: `Số vé khôi phục phải nằm trong khoảng 0 đến ${total}.`,
      });
    }

    const updated = await pool.query(
      `UPDATE events
       SET available_tickets = $1, updated_at = NOW()
       WHERE id = $2
       RETURNING *`,
      [requestedAvailable, eventId]
    );

    res.json({
      message: `Đã cập nhật số vé còn lại của sự kiện #${eventId} thành ${requestedAvailable} vé.`,
      event: formatEventRow(updated.rows[0]),
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
