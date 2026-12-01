const swaggerSpec = {
  openapi: '3.0.3',
  info: {
    title: 'Hệ Thống Đặt Vé Sự Kiện Phân Tán - Ticket API (Đề Tài 03)',
    version: '1.0.0',
    description:
      'Tài liệu REST API cho hệ thống đặt vé sự kiện phân tán sử dụng **PostgreSQL**, **RabbitMQ** và **Booking Worker** xử lý xác nhận vé bất đồng bộ.',
  },
  tags: [
    { name: 'Events', description: 'Tra cứu và quản lý sự kiện, số lượng vé còn lại' },
    { name: 'Bookings', description: 'Gửi yêu cầu đặt vé bất đồng bộ và tra cứu trạng thái xử lý' },
    { name: 'Users', description: 'Tra cứu danh sách vé đã đặt của một người dùng' },
    { name: 'System', description: 'Giám sát trạng thái kết nối Database, RabbitMQ & Worker' },
  ],
  paths: {
    '/events': {
      get: {
        tags: ['Events'],
        summary: '1. Tra cứu danh sách sự kiện và số vé còn lại',
        responses: {
          200: {
            description: 'Danh sách tất cả sự kiện kèm số lượng vé còn lại',
          },
        },
      },
      post: {
        tags: ['Events'],
        summary: 'Tạo mới sự kiện (hỗ trợ demo)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['title', 'location', 'totalTickets'],
                properties: {
                  title: { type: 'string', example: 'Tech Meetup: RabbitMQ & Microservices' },
                  description: { type: 'string', example: 'Buổi chia sẻ chuyên sâu về hệ phân tán' },
                  category: { type: 'string', example: 'Công nghệ' },
                  location: { type: 'string', example: 'ĐH Bách Khoa Hà Nội' },
                  eventDate: { type: 'string', format: 'date-time', example: '2027-03-15T09:00:00+07:00' },
                  price: { type: 'number', example: 250000 },
                  totalTickets: { type: 'integer', example: 30 },
                  availableTickets: { type: 'integer', example: 10 },
                },
              },
            },
          },
        },
        responses: {
          201: { description: 'Tạo sự kiện thành công' },
        },
      },
    },
    '/events/{id}': {
      get: {
        tags: ['Events'],
        summary: '2. Tra cứu chi tiết một sự kiện và số vé còn lại',
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'integer', example: 1 },
            description: 'ID sự kiện',
          },
        ],
        responses: {
          200: { description: 'Thông tin chi tiết sự kiện và thống kê đặt vé' },
          404: { description: 'Không tìm thấy sự kiện' },
        },
      },
    },
    '/events/{id}/reset': {
      post: {
        tags: ['Events'],
        summary: 'Khôi phục số vé còn lại cho sự kiện (hỗ trợ demo lại nhiều lần)',
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'integer', example: 3 },
          },
        ],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  availableTickets: { type: 'integer', example: 5 },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Khôi phục vé thành công' },
        },
      },
    },
    '/bookings': {
      post: {
        tags: ['Bookings'],
        summary: '3. Gửi yêu cầu đặt vé (Tạo trạng thái Pending & đẩy vào RabbitMQ)',
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['eventId', 'userId', 'quantity'],
                properties: {
                  eventId: { type: 'integer', example: 3 },
                  userId: { type: 'string', example: 'user01' },
                  quantity: { type: 'integer', example: 2 },
                  fullName: { type: 'string', example: 'Nguyễn Văn An' },
                  email: { type: 'string', example: 'an.nguyen@student.edu.vn' },
                },
              },
            },
          },
        },
        responses: {
          202: {
            description: 'Đã tiếp nhận yêu cầu đặt vé ở trạng thái Pending và gửi vào RabbitMQ',
          },
          400: { description: 'Dữ liệu đầu vào không hợp lệ' },
          404: { description: 'Không tìm thấy sự kiện' },
        },
      },
    },
    '/bookings/{id}': {
      get: {
        tags: ['Bookings'],
        summary: '4. Tra cứu trạng thái xử lý yêu cầu đặt vé (Pending / Confirmed / Rejected)',
        parameters: [
          {
            name: 'id',
            in: 'path',
            required: true,
            schema: { type: 'string', example: '1' },
            description: 'ID đặt vé (ví dụ: 1) hoặc mã vé (ví dụ: BK-INIT-0001)',
          },
        ],
        responses: {
          200: { description: 'Thông tin và trạng thái hiện tại của yêu cầu đặt vé' },
          404: { description: 'Không tìm thấy yêu cầu đặt vé' },
        },
      },
    },
    '/users/{userId}/bookings': {
      get: {
        tags: ['Users'],
        summary: '5. Tra cứu danh sách vé của một người dùng',
        parameters: [
          {
            name: 'userId',
            in: 'path',
            required: true,
            schema: { type: 'string', example: 'user01' },
            description: 'Mã người dùng',
          },
        ],
        responses: {
          200: { description: 'Danh sách các yêu cầu đặt vé của người dùng' },
        },
      },
    },
    '/users': {
      get: {
        tags: ['Users'],
        summary: 'Lấy danh sách người dùng mẫu trong hệ thống',
        responses: {
          200: { description: 'Danh sách người dùng' },
        },
      },
    },
    '/health': {
      get: {
        tags: ['System'],
        summary: 'Kiểm tra trạng thái Ticket API, PostgreSQL, hàng đợi RabbitMQ và số Worker đang hoạt động',
        responses: {
          200: { description: 'Trạng thái hệ thống phân tán' },
        },
      },
    },
  },
};

module.exports = swaggerSpec;
