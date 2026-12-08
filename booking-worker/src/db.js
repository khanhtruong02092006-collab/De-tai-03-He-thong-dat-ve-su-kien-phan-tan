const { Pool } = require('pg');

const pool = new Pool({
  connectionString:
    process.env.DATABASE_URL ||
    'postgresql://ticket_admin:ticket_secret_2026@localhost:5435/event_booking_db',
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
});

pool.on('error', (err) => {
  console.error('[Worker PostgreSQL] Lỗi kết nối không mong muốn:', err.message);
});

async function waitForDatabase(maxRetries = 20, delayMs = 2000) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      await pool.query('SELECT 1');
      console.log('[Worker PostgreSQL] Kết nối cơ sở dữ liệu thành công.');
      return;
    } catch (err) {
      console.warn(
        `[Worker PostgreSQL] Đang chờ Database sẵn sàng (lần thử ${attempt}/${maxRetries}): ${err.message}`
      );
      if (attempt === maxRetries) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

module.exports = {
  pool,
  waitForDatabase,
};
