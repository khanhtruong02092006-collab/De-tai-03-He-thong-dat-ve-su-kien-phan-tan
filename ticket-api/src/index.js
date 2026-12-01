const express = require('express');
const cors = require('cors');
const swaggerUi = require('swagger-ui-express');

const { pool, waitForDatabase } = require('./db');
const { connectRabbitMQ, getQueueStatus, closeRabbitMQ } = require('./rabbitmq');
const swaggerSpec = require('./swagger');

const eventsRouter = require('./routes/events');
const { router: bookingsRouter } = require('./routes/bookings');
const usersRouter = require('./routes/users');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(cors());
app.use(express.json());

// Log gọn gàng cho từng request
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    if (req.path !== '/health') {
      const duration = Date.now() - start;
      console.log(`[HTTP] ${req.method} ${req.originalUrl} -> ${res.statusCode} (${duration}ms)`);
    }
  });
  next();
});

// Tài liệu Swagger UI trực quan
app.use(
  '/api-docs',
  swaggerUi.serve,
  swaggerUi.setup(swaggerSpec, {
    customSiteTitle: 'Ticket API Docs - Đề Tài 03',
  })
);

// Trang gốc hướng dẫn nhanh
app.get('/', (_req, res) => {
  res.json({
    service: 'Ticket API - Hệ thống đặt vé sự kiện phân tán (Đề tài 03)',
    docs: '/api-docs',
    health: '/health',
    endpoints: [
      'GET  /events',
      'GET  /events/{id}',
      'POST /bookings',
      'GET  /bookings/{id}',
      'GET  /users/{userId}/bookings',
    ],
  });
});

// Kiểm tra sức khỏe hệ thống & thông số hàng đợi RabbitMQ
app.get('/health', async (_req, res) => {
  let dbConnected = false;
  let pendingInDb = 0;

  try {
    const dbCheck = await pool.query(
      `SELECT COUNT(*) FILTER (WHERE status = 'Pending')::int AS pending_count FROM bookings`
    );
    dbConnected = true;
    pendingInDb = dbCheck.rows[0].pending_count;
  } catch (_) {
    dbConnected = false;
  }

  const mqStatus = await getQueueStatus();
  const healthy = dbConnected && mqStatus.connected;

  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'UP' : 'DEGRADED',
    timestamp: new Date().toISOString(),
    database: {
      connected: dbConnected,
      pendingBookings: pendingInDb,
    },
    rabbitmq: mqStatus,
  });
});

// Gắn 5 cụm API theo đúng chuẩn đề tài
app.use('/events', eventsRouter);
app.use('/bookings', bookingsRouter);
app.use('/users', usersRouter);

// Xử lý 404
app.use((req, res) => {
  res.status(404).json({
    error: `Không tìm thấy đường dẫn API: ${req.method} ${req.originalUrl}`,
  });
});

// Xử lý lỗi tập trung
app.use((err, _req, res, _next) => {
  console.error('[Ticket API Error]:', err);
  res.status(err.status || 500).json({
    error: err.message || 'Đã xảy ra lỗi nội bộ tại Ticket API.',
  });
});

async function bootstrap() {
  try {
    await waitForDatabase();
    await connectRabbitMQ();

    const server = app.listen(PORT, '0.0.0.0', () => {
      console.log(`========================================================`);
      console.log(`🚀 Ticket API đang chạy tại cổng ${PORT}`);
      console.log(`📚 Swagger UI: /api-docs`);
      console.log(`========================================================`);
    });

    const shutdown = async (signal) => {
      console.log(`\n[Ticket API] Nhận tín hiệu ${signal}, đang đóng kết nối an toàn...`);
      server.close(async () => {
        await closeRabbitMQ();
        await pool.end();
        process.exit(0);
      });
    };

    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  } catch (err) {
    console.error('[Ticket API] Khởi động thất bại:', err);
    process.exit(1);
  }
}

bootstrap();
