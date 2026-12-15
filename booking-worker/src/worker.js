const os = require('os');
const amqp = require('amqplib');
const { pool, waitForDatabase } = require('./db');

const RABBITMQ_URL = process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5672';
const QUEUE_NAME = process.env.RABBITMQ_QUEUE || 'booking_confirmation_queue';
const WORKER_DELAY_MS = Math.max(0, Number(process.env.WORKER_DELAY_MS ?? 2000));
const WORKER_ID = process.env.WORKER_ID || `worker-${os.hostname()}`;

let connection = null;
let channel = null;
let isShuttingDown = false;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Xử lý một yêu cầu đặt vé bất đồng bộ với cơ chế:
 * 1. Idempotency (chống xử lý trùng lặp nếu tin nhắn được gửi lại)
 * 2. Pessimistic Row-Level Locking (SELECT ... FOR UPDATE) chống đặt lố số lượng vé (Overselling)
 *    ngay cả khi chạy nhiều Booking Worker song song.
 */
async function processBookingMessage(payload) {
  const bookingId = Number(payload.bookingId);
  if (!Number.isInteger(bookingId) || bookingId <= 0) {
    throw new Error(`bookingId không hợp lệ trong message: ${JSON.stringify(payload)}`);
  }

  // Mô phỏng độ trễ kiểm tra và xử lý phía sau để quan sát rõ trạng thái Pending -> Confirmed/Rejected
  if (WORKER_DELAY_MS > 0) {
    await sleep(WORKER_DELAY_MS);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Bước 1: Khóa bản ghi booking để kiểm tra tính lũy đẳng (Idempotency)
    const bookingRes = await client.query(
      `SELECT id, booking_code, event_id, user_id, quantity, status
       FROM bookings
       WHERE id = $1
       FOR UPDATE`,
      [bookingId]
    );

    if (bookingRes.rowCount === 0) {
      await client.query('ROLLBACK');
      console.warn(`[${WORKER_ID}] Bỏ qua Booking #${bookingId}: không tồn tại trong Database.`);
      return;
    }

    const booking = bookingRes.rows[0];

    if (booking.status !== 'Pending') {
      await client.query('ROLLBACK');
      console.log(
        `[${WORKER_ID}] Bỏ qua Booking #${bookingId} (${booking.booking_code}): đã ở trạng thái "${booking.status}".`
      );
      return;
    }

    // Bước 2: Khóa dòng sự kiện (SELECT ... FOR UPDATE) để tuần tự hóa việc kiểm tra & trừ vé giữa các Worker
    const eventRes = await client.query(
      `SELECT id, title, available_tickets
       FROM events
       WHERE id = $1
       FOR UPDATE`,
      [booking.event_id]
    );

    if (eventRes.rowCount === 0) {
      await client.query(
        `UPDATE bookings
         SET status = 'Rejected',
             status_reason = 'Sự kiện không còn tồn tại trên hệ thống.',
             processed_by = $1,
             processed_at = NOW(),
             updated_at = NOW()
         WHERE id = $2`,
        [WORKER_ID, bookingId]
      );
      await client.query('COMMIT');
      console.warn(`[${WORKER_ID}] Booking #${bookingId} -> Rejected (sự kiện không tồn tại).`);
      return;
    }

    const event = eventRes.rows[0];
    const available = Number(event.available_tickets);
    const requestedQty = Number(booking.quantity);

    // Bước 3: Kiểm tra số vé còn lại -> Xác nhận (Confirmed) hoặc Từ chối (Rejected)
    if (available >= requestedQty) {
      const updateEventRes = await client.query(
        `UPDATE events
         SET available_tickets = available_tickets - $1,
             updated_at = NOW()
         WHERE id = $2
         RETURNING available_tickets`,
        [requestedQty, event.id]
      );

      const remainingTickets = Number(updateEventRes.rows[0].available_tickets);
      const reason = `Xác nhận đặt ${requestedQty} vé thành công (sự kiện còn lại ${remainingTickets} vé).`;

      await client.query(
        `UPDATE bookings
         SET status = 'Confirmed',
             status_reason = $1,
             processed_by = $2,
             processed_at = NOW(),
             updated_at = NOW()
         WHERE id = $3`,
        [reason, WORKER_ID, bookingId]
      );

      await client.query('COMMIT');
      console.log(
        `[${WORKER_ID}] ✅ Booking #${bookingId} (${booking.booking_code}) -> Confirmed | Trừ ${requestedQty} vé "${event.title}" (Còn lại: ${remainingTickets})`
      );
    } else {
      const reason =
        available === 0
          ? `Từ chối: Sự kiện đã hết vé (yêu cầu ${requestedQty} vé, còn 0 vé).`
          : `Từ chối: Số lượng vé còn lại không đủ (còn ${available} vé, yêu cầu ${requestedQty} vé).`;

      await client.query(
        `UPDATE bookings
         SET status = 'Rejected',
             status_reason = $1,
             processed_by = $2,
             processed_at = NOW(),
             updated_at = NOW()
         WHERE id = $3`,
        [reason, WORKER_ID, bookingId]
      );

      await client.query('COMMIT');
      console.log(
        `[${WORKER_ID}] ❌ Booking #${bookingId} (${booking.booking_code}) -> Rejected | Yêu cầu ${requestedQty} vé nhưng chỉ còn ${available} vé`
      );
    }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function startConsumer() {
  while (!isShuttingDown) {
    try {
      connection = await amqp.connect(RABBITMQ_URL);
      channel = await connection.createChannel();

      await channel.assertQueue(QUEUE_NAME, {
        durable: true,
      });

      // Fair Dispatch: Mỗi Worker chỉ nhận tối đa 1 message chưa ACK tại một thời điểm
      await channel.prefetch(1);

      console.log(`========================================================`);
      console.log(`⚙️  Booking Worker [${WORKER_ID}] đã sẵn sàng`);
      console.log(`📥 Đang lắng nghe hàng đợi: "${QUEUE_NAME}"`);
      console.log(`⏱️  Độ trễ mô phỏng xử lý: ${WORKER_DELAY_MS}ms`);
      console.log(`========================================================`);

      channel.consume(
        QUEUE_NAME,
        async (msg) => {
          if (!msg) return;

          let payload;
          try {
            payload = JSON.parse(msg.content.toString());
          } catch (parseErr) {
            console.error(
              `[${WORKER_ID}] Message không đúng định dạng JSON, loại bỏ khỏi queue:`,
              parseErr.message
            );
            channel.nack(msg, false, false);
            return;
          }

          console.log(
            `[${WORKER_ID}] 📩 Nhận yêu cầu từ RabbitMQ: Booking #${payload.bookingId} (User: ${payload.userId}, Event: ${payload.eventId}, SL: ${payload.quantity})`
          );

          try {
            await processBookingMessage(payload);
            // Chỉ ACK sau khi đã COMMIT thành công vào PostgreSQL
            channel.ack(msg);
          } catch (err) {
            console.error(
              `[${WORKER_ID}] Lỗi tạm thời khi xử lý Booking #${payload.bookingId}, đưa lại vào hàng đợi:`,
              err.message
            );
            await sleep(1000);
            try {
              channel.nack(msg, false, true);
            } catch (_) {
              // Kênh đã đóng
            }
          }
        },
        { noAck: false }
      );

      // Chờ đến khi kết nối bị đóng thì vòng lặp sẽ tự động kết nối lại
      await new Promise((resolve) => {
        connection.on('close', resolve);
        connection.on('error', (err) => {
          console.error(`[${WORKER_ID}] Lỗi kết nối RabbitMQ:`, err.message);
        });
      });

      if (!isShuttingDown) {
        console.warn(`[${WORKER_ID}] Mất kết nối RabbitMQ. Thử kết nối lại sau 3 giây...`);
        await sleep(3000);
      }
    } catch (err) {
      if (!isShuttingDown) {
        console.warn(`[${WORKER_ID}] Không thể kết nối RabbitMQ (${err.message}). Thử lại sau 3 giây...`);
        await sleep(3000);
      }
    }
  }
}

async function bootstrap() {
  await waitForDatabase();

  const shutdown = async (signal) => {
    console.log(`\n[${WORKER_ID}] Nhận tín hiệu ${signal}, đang dừng Worker an toàn...`);
    isShuttingDown = true;
    try {
      if (channel) await channel.close();
      if (connection) await connection.close();
      await pool.end();
    } catch (_) {
      // Bỏ qua lỗi khi đóng
    }
    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  await startConsumer();
}

bootstrap().catch((err) => {
  console.error(`[${WORKER_ID}] Khởi động thất bại:`, err);
  process.exit(1);
});
