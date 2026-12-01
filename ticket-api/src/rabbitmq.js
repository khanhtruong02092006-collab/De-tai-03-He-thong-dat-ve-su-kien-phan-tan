const amqp = require('amqplib');

const RABBITMQ_URL = process.env.RABBITMQ_URL || 'amqp://guest:guest@localhost:5675';
const QUEUE_NAME = process.env.RABBITMQ_QUEUE || 'booking_confirmation_queue';

let connection = null;
let channel = null;
let reconnecting = false;

async function connectRabbitMQ(maxRetries = 20, delayMs = 2000) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      connection = await amqp.connect(RABBITMQ_URL);

      connection.on('error', (err) => {
        console.error('[RabbitMQ] Lỗi kết nối:', err.message);
      });

      connection.on('close', () => {
        console.warn('[RabbitMQ] Kết nối bị đóng. Đang tự động kết nối lại...');
        channel = null;
        connection = null;
        scheduleReconnect();
      });

      // Sử dụng ConfirmChannel để đảm bảo broker xác nhận đã nhận tin nhắn bền vững
      channel = await connection.createConfirmChannel();
      await channel.assertQueue(QUEUE_NAME, {
        durable: true,
      });

      console.log(`[RabbitMQ] Đã kết nối và khởi tạo hàng đợi bền vững "${QUEUE_NAME}".`);
      return;
    } catch (err) {
      console.warn(
        `[RabbitMQ] Đang chờ RabbitMQ sẵn sàng (lần thử ${attempt}/${maxRetries}): ${err.message}`
      );
      if (attempt === maxRetries) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

function scheduleReconnect() {
  if (reconnecting) return;
  reconnecting = true;
  setTimeout(async () => {
    try {
      await connectRabbitMQ(10, 3000);
    } catch (err) {
      console.error('[RabbitMQ] Kết nối lại thất bại:', err.message);
      reconnecting = false;
      scheduleReconnect();
      return;
    }
    reconnecting = false;
  }, 2000);
}

function publishBookingMessage(payload) {
  return new Promise((resolve, reject) => {
    if (!channel) {
      return reject(new Error('Kênh RabbitMQ chưa sẵn sàng'));
    }

    const buffer = Buffer.from(JSON.stringify(payload));
    channel.sendToQueue(
      QUEUE_NAME,
      buffer,
      {
        persistent: true,
        contentType: 'application/json',
        timestamp: Date.now(),
      },
      (err) => {
        if (err) {
          return reject(err);
        }
        resolve(true);
      }
    );
  });
}

async function getQueueStatus() {
  if (!channel) {
    return { connected: false, queue: QUEUE_NAME, messageCount: null, consumerCount: null };
  }
  try {
    const info = await channel.checkQueue(QUEUE_NAME);
    return {
      connected: true,
      queue: QUEUE_NAME,
      messageCount: info.messageCount,
      consumerCount: info.consumerCount,
    };
  } catch (err) {
    return { connected: false, queue: QUEUE_NAME, error: err.message };
  }
}

async function closeRabbitMQ() {
  try {
    if (channel) await channel.close();
    if (connection) await connection.close();
  } catch (_) {
    // Bỏ qua lỗi khi đóng kết nối
  }
}

module.exports = {
  QUEUE_NAME,
  connectRabbitMQ,
  publishBookingMessage,
  getQueueStatus,
  closeRabbitMQ,
};
