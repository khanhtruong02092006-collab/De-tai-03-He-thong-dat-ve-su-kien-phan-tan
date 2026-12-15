/**
 * Giao diện Web Client - Đề tài 03: Hệ thống đặt vé sự kiện phân tán
 * Kết nối trực tiếp tới Ticket API (REST) và tự động theo dõi trạng thái xử lý bất đồng bộ
 */

const state = {
  apiBase: '',
  events: [],
  users: [],
  currentUserId: localStorage.getItem('de3_current_user') || 'user01',
  currentFilter: 'all',
  selectedEventForModal: null,
  activeLookupId: null,
  knownStatuses: new Map(), // Theo dõi chuyển đổi trạng thái Pending -> Confirmed / Rejected để bật Toast
  demoBookingIds: [],
  pollTimer: null,
};

// Định dạng tiền tệ VNĐ
function formatCurrency(amount) {
  const num = Number(amount) || 0;
  if (num === 0) return 'Miễn phí';
  return new Intl.NumberFormat('vi-VN').format(num) + ' ₫';
}

// Định dạng ngày giờ tiếng Việt
function formatDateTime(isoStr) {
  if (!isoStr) return '—';
  const d = new Date(isoStr);
  return d.toLocaleString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function renderStatusBadge(status) {
  if (status === 'Confirmed') {
    return `<span class="badge badge-confirmed">Confirmed</span>`;
  }
  if (status === 'Rejected') {
    return `<span class="badge badge-rejected">Rejected</span>`;
  }
  return `<span class="badge badge-pending">Pending</span>`;
}

function showToast(message, type = 'info') {
  const container = document.getElementById('toastContainer');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.innerHTML = message;
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 4500);
}

/**
 * Tự động phát hiện địa chỉ Ticket API:
 * - Ưu tiên cổng trực tiếp http://<host>:3003 để hiển thị đúng đường dẫn gốc /events, /bookings trên DevTools
 * - Dự phòng qua Nginx reverse proxy /api nếu truy cập qua tunnel hoặc cổng khác
 */
async function resolveApiBase() {
  const host = window.location.hostname || 'localhost';
  const directUrl = `${window.location.protocol}//${host}:3000`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1800);
    const res = await fetch(`${directUrl}/health`, { signal: controller.signal });
    clearTimeout(timer);
    if (res.ok || res.status === 503) {
      state.apiBase = directUrl;
      document.getElementById('linkSwagger').href = `${directUrl}/api-docs`;
      document.getElementById('linkRabbit').href = `${window.location.protocol}//${host}:15672`;
      return;
    }
  } catch (_) {
    // Chuyển sang reverse proxy /api
  }

  state.apiBase = '/api';
}

async function apiFetch(path, options = {}) {
  const res = await fetch(`${state.apiBase}${path}`, {
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Lỗi HTTP ${res.status}`);
  }
  return data;
}

// =====================================================================
// 1. GIÁM SÁT TRẠNG THÁI KIẾN TRÚC PHÂN TÁN (/health)
// =====================================================================
async function loadSystemHealth() {
  const dot = document.getElementById('systemDot');
  if (!dot) return;
  try {
    const health = await apiFetch('/health');
    const apiStatus = document.getElementById('apiStatusText');
    const mqPending = document.getElementById('mqPendingCount');
    const workerCount = document.getElementById('workerCount');
    const dbPending = document.getElementById('dbPendingCount');

    const isUp = health.status === 'UP';
    dot.className = `status-dot ${isUp ? 'online' : 'offline'}`;
    if (apiStatus) apiStatus.textContent = isUp ? 'Hoạt động tốt (UP)' : 'Gián đoạn';

    const mqMsgs = health.rabbitmq?.messageCount ?? 0;
    const consumers = health.rabbitmq?.consumerCount ?? 0;
    const pendingDb = health.database?.pendingBookings ?? 0;

    if (mqPending) mqPending.textContent = mqMsgs;
    if (workerCount) workerCount.textContent = consumers;
    if (dbPending) dbPending.textContent = pendingDb;

    const isBusy = mqMsgs > 0 || pendingDb > 0;
    ['nodeMq', 'nodeWorker', 'nodeDb'].forEach((id) => {
      document.getElementById(id)?.classList.toggle('processing', isBusy);
    });
    ['arrowApi', 'arrowMq', 'arrowWorker', 'arrowDb'].forEach((id) => {
      document.getElementById(id)?.classList.toggle('flowing', isBusy);
    });
  } catch (_) {
    dot.className = 'status-dot offline';
    const apiStatus = document.getElementById('apiStatusText');
    if (apiStatus) apiStatus.textContent = 'Mất kết nối API';
  }
}

// =====================================================================
// 2. DANH SÁCH NGƯỜI DÙNG & CHUYỂN ĐỔI USER
// =====================================================================
async function loadUsers() {
  try {
    const users = await apiFetch('/users');
    state.users = users;

    if (!state.users.some((u) => u.id === state.currentUserId)) {
      state.users.unshift({
        id: state.currentUserId,
        fullName: `Khách hàng (${state.currentUserId})`,
      });
    }

    const select = document.getElementById('userSelect');
    select.innerHTML = state.users
      .map(
        (u) =>
          `<option value="${escapeHtml(u.id)}" ${u.id === state.currentUserId ? 'selected' : ''}>
            ${escapeHtml(u.id)} — ${escapeHtml(u.fullName)}
          </option>`
      )
      .join('');

    document.getElementById('currentUserBadge').textContent = state.currentUserId;
  } catch (err) {
    console.error('Lỗi tải danh sách user:', err);
  }
}

// =====================================================================
// 3. TRA CỨU DANH SÁCH SỰ KIỆN & SỐ VÉ CÒN LẠI (GET /events)
// =====================================================================
async function loadEvents() {
  try {
    const events = await apiFetch('/events');
    state.events = events;
    renderEvents();
    populateDemoEventSelect();
  } catch (err) {
    document.getElementById('eventsGrid').innerHTML =
      `<div class="loading-state">Không thể tải sự kiện: ${escapeHtml(err.message)}</div>`;
  }
}

function renderEvents() {
  const grid = document.getElementById('eventsGrid');
  let filtered = state.events;

  if (state.currentFilter === 'available') {
    filtered = state.events.filter((e) => e.availableTickets > 0);
  } else if (state.currentFilter === 'low') {
    filtered = state.events.filter((e) => e.availableTickets > 0 && e.availableTickets <= 10);
  } else if (state.currentFilter === 'soldout') {
    filtered = state.events.filter((e) => e.availableTickets === 0);
  }

  if (filtered.length === 0) {
    grid.innerHTML = `<div class="loading-state">Không có sự kiện nào khớp với bộ lọc hiện tại.</div>`;
    return;
  }

  grid.innerHTML = filtered
    .map((ev) => {
      const ratio = ev.totalTickets > 0 ? Math.round((ev.availableTickets / ev.totalTickets) * 100) : 0;
      const barClass =
        ev.availableTickets === 0 ? 'empty' : ev.availableTickets <= 10 ? 'low' : 'high';
      const stockLabel =
        ev.availableTickets === 0
          ? `<span style="color:var(--danger)">Hết vé (0/${ev.totalTickets})</span>`
          : ev.availableTickets <= 10
            ? `<span style="color:var(--warning)">Còn ${ev.availableTickets}/${ev.totalTickets} vé</span>`
            : `<span style="color:var(--success)">Còn ${ev.availableTickets}/${ev.totalTickets} vé</span>`;

      return `
        <article class="event-card ${ev.isSoldOut ? 'sold-out' : ''}">
          <div class="event-clickable" onclick="openEventDetail(${ev.id})" title="Bấm để xem giới thiệu chi tiết">
            <div class="event-top">
              <span class="category-tag">${escapeHtml(ev.category)}</span>
              <span class="event-id-tag">#${ev.id}</span>
            </div>
            <h3 class="event-title">${escapeHtml(ev.title)}</h3>
            <div class="event-meta compact">
              <span>${escapeHtml(ev.location)}</span>
              <span>${formatDateTime(ev.eventDate)}</span>
            </div>
          </div>

          <div class="ticket-meter">
            <div class="ticket-meter-labels">
              ${stockLabel}
              <span class="event-price-inline">${formatCurrency(ev.price)}</span>
            </div>
            <div class="progress-track">
              <div class="progress-bar ${barClass}" style="width: ${Math.max(ratio, ev.availableTickets > 0 ? 6 : 0)}%"></div>
            </div>
          </div>

          <div class="event-footer">
            <button class="btn btn-ghost btn-sm" onclick="openEventDetail(${ev.id})">
              Xem chi tiết
            </button>
            <button class="btn ${ev.isSoldOut ? 'btn-outline' : 'btn-primary'} btn-sm" onclick="openBookingModal(${ev.id})" title="${ev.isSoldOut ? 'Thử gửi yêu cầu để xem Worker từ chối' : 'Đặt vé sự kiện này'}">
              ${ev.isSoldOut ? 'Đặt thử' : 'Đặt vé'}
            </button>
          </div>
        </article>
      `;
    })
    .join('');
}

function populateDemoEventSelect() {
  const sel = document.getElementById('demoEventSelect');
  const prevVal = sel.value;
  sel.innerHTML = state.events
    .map(
      (ev) =>
        `<option value="${ev.id}">
          #${ev.id} - ${escapeHtml(ev.title.slice(0, 42))} (Còn ${ev.availableTickets} vé)
        </option>`
    )
    .join('');

  if (prevVal && state.events.some((e) => String(e.id) === String(prevVal))) {
    sel.value = prevVal;
  } else if (state.events.some((e) => e.id === 3)) {
    sel.value = '3';
  }
}

// =====================================================================
// 4. CHI TIẾT SỰ KIỆN (GET /events/{id}) & RESET VÉ DEMO
// =====================================================================
async function openEventDetail(eventId) {
  const modal = document.getElementById('eventDetailModal');
  const content = document.getElementById('eventDetailContent');
  modal.classList.remove('hidden');
  content.innerHTML = `<div class="loading-state">Đang gọi <code>GET /events/${eventId}</code>...</div>`;

  try {
    const ev = await apiFetch(`/events/${eventId}`);
    const stats = ev.bookingStats || {};

    content.innerHTML = `
      <div>
        <span class="category-tag">${escapeHtml(ev.category)}</span>
        <h4 style="font-size:17px;margin-top:6px;">#${ev.id} — ${escapeHtml(ev.title)}</h4>
        <p style="color:var(--text-muted);margin-top:4px;">${escapeHtml(ev.description || '')}</p>
      </div>

      <div class="event-meta">
        <div><strong>Địa điểm:</strong> ${escapeHtml(ev.location)}</div>
        <div><strong>Thời gian:</strong> ${formatDateTime(ev.eventDate)}</div>
        <div><strong>Giá vé:</strong> ${formatCurrency(ev.price)}</div>
        <div><strong>Vé còn lại:</strong> <strong>${ev.availableTickets}</strong> / ${ev.totalTickets} vé (Đã bán: ${ev.soldTickets} vé)</div>
      </div>

      <div class="stats-row">
        <div class="stat-box">
          <span>Đang Pending</span>
          <strong style="color:var(--warning)">${stats.pendingRequests ?? 0}</strong>
        </div>
        <div class="stat-box">
          <span>Đã Confirmed</span>
          <strong style="color:var(--success)">${stats.confirmedRequests ?? 0}</strong>
        </div>
        <div class="stat-box">
          <span>Bị Rejected</span>
          <strong style="color:var(--danger)">${stats.rejectedRequests ?? 0}</strong>
        </div>
      </div>

      <div class="modal-footer" style="margin-top:6px;">
        <button class="btn btn-outline btn-sm" onclick="resetEventTickets(${ev.id}, 5)">
          Đặt lại 5 vé
        </button>
        <button class="btn btn-outline btn-sm" onclick="resetEventTickets(${ev.id}, ${ev.totalTickets})">
          Khôi phục ${ev.totalTickets} vé
        </button>
        <button class="btn btn-primary btn-sm" onclick="closeModal('eventDetailModal'); openBookingModal(${ev.id});">
          Đặt vé
        </button>
      </div>
    `;
  } catch (err) {
    content.innerHTML = `<div class="loading-state">${escapeHtml(err.message)}</div>`;
  }
}

async function resetEventTickets(eventId, availableTickets) {
  try {
    const res = await apiFetch(`/events/${eventId}/reset`, {
      method: 'POST',
      body: JSON.stringify({ availableTickets }),
    });
    showToast(`${escapeHtml(res.message)}`, 'success');
    await loadEvents();
    if (!document.getElementById('eventDetailModal').classList.contains('hidden')) {
      await openEventDetail(eventId);
    }
  } catch (err) {
    showToast(`Lỗi khôi phục vé: ${escapeHtml(err.message)}`, 'error');
  }
}

// =====================================================================
// 5. GỬI YÊU CẦU ĐẶT VÉ (POST /bookings)
// =====================================================================
function openBookingModal(eventId) {
  const ev = state.events.find((e) => e.id === eventId);
  if (!ev) return;

  state.selectedEventForModal = ev;
  document.getElementById('bookEventId').value = ev.id;
  document.getElementById('bookUserId').value = state.currentUserId;

  const matchedUser = state.users.find((u) => u.id === state.currentUserId);
  document.getElementById('bookFullName').value = matchedUser ? matchedUser.fullName : '';
  document.getElementById('bookQuantity').value = 1;

  document.getElementById('bookEventSummary').innerHTML = `
    <div style="font-weight:700;font-size:14.5px;">#${ev.id} — ${escapeHtml(ev.title)}</div>
    <div style="color:var(--text-muted);margin-top:3px;">
      ${escapeHtml(ev.location)} • Giá: <strong>${formatCurrency(ev.price)}</strong> • Vé còn lại: <strong>${ev.availableTickets}</strong>
    </div>
  `;

  updateModalTotalPrice();
  document.getElementById('bookingModal').classList.remove('hidden');
}

function updateModalTotalPrice() {
  if (!state.selectedEventForModal) return;
  const qty = Math.max(1, Number(document.getElementById('bookQuantity').value) || 1);
  const total = qty * state.selectedEventForModal.price;
  document.getElementById('bookTotalPrice').textContent = formatCurrency(total);
}

async function handleBookingSubmit(e) {
  e.preventDefault();
  const btn = document.getElementById('btnSubmitBooking');
  btn.disabled = true;
  btn.textContent = 'Đang gửi vào RabbitMQ...';

  const eventId = Number(document.getElementById('bookEventId').value);
  const userId = document.getElementById('bookUserId').value.trim();
  const fullName = document.getElementById('bookFullName').value.trim();
  const quantity = Number(document.getElementById('bookQuantity').value);

  try {
    const created = await apiFetch('/bookings', {
      method: 'POST',
      body: JSON.stringify({
        eventId,
        userId,
        fullName: fullName || undefined,
        quantity,
      }),
    });

    state.knownStatuses.set(created.id, created.status);

    // Chuyển user hiện tại sang user vừa đặt vé để hiển thị ngay trong danh sách
    if (userId !== state.currentUserId) {
      state.currentUserId = userId;
      localStorage.setItem('de3_current_user', userId);
      await loadUsers();
    }

    closeModal('bookingModal');
    showToast(
      `Đã tạo yêu cầu <strong>#${created.id}</strong> (${escapeHtml(created.bookingCode)}) với trạng thái <strong>Pending</strong>. Đang chờ Worker xác nhận...`,
      'warning'
    );

    // Đưa ngay lên ô Tra cứu trạng thái GET /bookings/{id}
    document.getElementById('lookupInput').value = created.id;
    state.activeLookupId = created.id;

    await Promise.all([
      lookupBookingById(created.id),
      loadUserBookings(),
      loadSystemHealth(),
    ]);
  } catch (err) {
    showToast(`Đặt vé thất bại: ${escapeHtml(err.message)}`, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Gửi yêu cầu đặt vé';
  }
}

// =====================================================================
// 6. TRA CỨU TRẠNG THÁI ĐẶT VÉ (GET /bookings/{id})
// =====================================================================
async function lookupBookingById(idOrCode, silent = false) {
  const box = document.getElementById('lookupResult');
  if (!silent) {
    box.classList.remove('empty');
    box.innerHTML = `<div class="loading-state">Đang tra cứu <code>GET /bookings/${escapeHtml(idOrCode)}</code>...</div>`;
  }

  try {
    const b = await apiFetch(`/bookings/${encodeURIComponent(idOrCode)}`);
    state.activeLookupId = b.id;

    checkAndNotifyTransition(b);

    box.classList.remove('empty');
    box.innerHTML = `
      <div class="lookup-card-head">
        <div>
          <span class="booking-code">#${b.id} • ${escapeHtml(b.bookingCode)}</span>
        </div>
        ${renderStatusBadge(b.status)}
      </div>

      <div style="font-weight:700;margin-bottom:8px;">${escapeHtml(b.eventTitle)}</div>

      <div class="lookup-grid">
        <div><strong>Người đặt:</strong> ${escapeHtml(b.userName)} (<code>${escapeHtml(b.userId)}</code>)</div>
        <div><strong>Số lượng:</strong> ${b.quantity} vé</div>
        <div><strong>Tổng tiền:</strong> ${formatCurrency(b.totalPrice)}</div>
        <div><strong>Worker xử lý:</strong> <code>${escapeHtml(b.processedBy || 'Đang chờ...')}</code></div>
        <div><strong>Gửi lúc:</strong> ${formatDateTime(b.createdAt)}</div>
        <div><strong>Xử lý lúc:</strong> ${formatDateTime(b.processedAt)}</div>
      </div>

      <div class="lookup-reason">
        <strong>Kết quả xử lý:</strong> ${escapeHtml(b.statusReason || 'Đang chờ xử lý')}
      </div>
    `;
    return b;
  } catch (err) {
    if (!silent) {
      box.classList.remove('empty');
      box.innerHTML = `<div style="color:var(--danger);text-align:center;">${escapeHtml(err.message)}</div>`;
    }
    return null;
  }
}

// =====================================================================
// 7. TRA CỨU DANH SÁCH VÉ CỦA NGƯỜI DÙNG (GET /users/{userId}/bookings)
// =====================================================================
async function loadUserBookings() {
  const listEl = document.getElementById('userBookingsList');
  document.getElementById('currentUserBadge').textContent = state.currentUserId;

  try {
    const bookings = await apiFetch(`/users/${encodeURIComponent(state.currentUserId)}/bookings`);
    document.getElementById('userBookingCount').textContent = `${bookings.length} đơn`;

    bookings.forEach(checkAndNotifyTransition);

    if (bookings.length === 0) {
      listEl.innerHTML = `<div class="loading-state">Người dùng <code>${escapeHtml(state.currentUserId)}</code> chưa có yêu cầu đặt vé nào.</div>`;
      return bookings;
    }

    listEl.innerHTML = bookings
      .map(
        (b) => `
        <div class="booking-item" onclick="selectBookingForLookup(${b.id})">
          <div class="booking-item-top">
            <span class="booking-code">#${b.id} • ${escapeHtml(b.bookingCode)}</span>
            ${renderStatusBadge(b.status)}
          </div>
          <div class="booking-event-name">${escapeHtml(b.eventTitle)}</div>
          <div class="booking-meta-row">
            <span><strong>${b.quantity} vé</strong> • ${formatCurrency(b.totalPrice)}</span>
            <span>${formatDateTime(b.createdAt)}</span>
          </div>
        </div>
      `
      )
      .join('');

    return bookings;
  } catch (err) {
    listEl.innerHTML = `<div class="loading-state">${escapeHtml(err.message)}</div>`;
    return [];
  }
}

function selectBookingForLookup(bookingId) {
  document.getElementById('lookupInput').value = bookingId;
  lookupBookingById(bookingId);
}

function checkAndNotifyTransition(booking) {
  const prev = state.knownStatuses.get(booking.id);
  if (prev === 'Pending' && booking.status !== 'Pending') {
    if (booking.status === 'Confirmed') {
      showToast(
        `Booking <strong>#${booking.id}</strong> đã được Worker xác nhận thành công (${booking.quantity} vé).`,
        'success'
      );
    } else if (booking.status === 'Rejected') {
      showToast(
        `Booking <strong>#${booking.id}</strong> bị từ chối: ${escapeHtml(booking.statusReason)}`,
        'error'
      );
    }
    // Cập nhật lại số lượng vé sự kiện ngay khi có đơn hoàn tất
    loadEvents();
  }
  state.knownStatuses.set(booking.id, booking.status);
}

// =====================================================================
// 8. DEMO BẮN ĐỒNG THỜI NHIỀU YÊU CẦU ĐẶT VÉ (CONCURRENCY TEST)
// =====================================================================
async function runConcurrencyTest() {
  const eventId = Number(document.getElementById('demoEventSelect').value);
  const reqCount = Math.min(25, Math.max(2, Number(document.getElementById('demoRequestCount').value) || 8));
  const qtyPerReq = Math.min(10, Math.max(1, Number(document.getElementById('demoTicketPerReq').value) || 1));

  const btn = document.getElementById('btnRunConcurrency');
  btn.disabled = true;
  btn.textContent = `Đang bắn ${reqCount} request...`;

  document.getElementById('demoResultBox').classList.remove('hidden');
  document.getElementById('demoTableBody').innerHTML = `<tr><td colspan="6" style="text-align:center;">Đang đồng thời gửi ${reqCount} yêu cầu POST /bookings...</td></tr>`;

  try {
    // Bắn song song toàn bộ request cùng một thời điểm bằng Promise.all
    const tasks = Array.from({ length: reqCount }, (_, idx) => {
      const simUser = `khach_demo_${String(idx + 1).padStart(2, '0')}`;
      return apiFetch('/bookings', {
        method: 'POST',
        body: JSON.stringify({
          eventId,
          userId: simUser,
          fullName: `Khách Đồng Thời #${idx + 1}`,
          quantity: qtyPerReq,
        }),
      });
    });

    const createdBookings = await Promise.all(tasks);
    state.demoBookingIds = createdBookings.map((b) => b.id);

    showToast(
      `Đã bắn đồng thời ${createdBookings.length} yêu cầu đặt vé vào RabbitMQ.`,
      'warning'
    );

    await refreshDemoTable();
    await loadSystemHealth();
  } catch (err) {
    showToast(`Lỗi chạy test đồng thời: ${escapeHtml(err.message)}`, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Bắn đồng thời';
  }
}

async function refreshDemoTable() {
  if (state.demoBookingIds.length === 0) return false;

  const details = await Promise.all(
    state.demoBookingIds.map((id) => apiFetch(`/bookings/${id}`).catch(() => null))
  );
  const valid = details.filter(Boolean);

  const pendingCnt = valid.filter((b) => b.status === 'Pending').length;
  const confirmedCnt = valid.filter((b) => b.status === 'Confirmed').length;
  const rejectedCnt = valid.filter((b) => b.status === 'Rejected').length;

  document.getElementById('demoSummary').innerHTML = `
    <div><strong>Tổng số request đồng thời:</strong> ${valid.length}</div>
    <div>
      <span style="color:var(--warning);font-weight:700;">Pending: ${pendingCnt}</span> &nbsp;|&nbsp;
      <span style="color:var(--success);font-weight:700;">Confirmed: ${confirmedCnt}</span> &nbsp;|&nbsp;
      <span style="color:var(--danger);font-weight:700;">Rejected: ${rejectedCnt}</span>
    </div>
  `;

  document.getElementById('demoTableBody').innerHTML = valid
    .map(
      (b) => `
      <tr>
        <td><code>#${b.id}</code></td>
        <td>${escapeHtml(b.userName)} (<code>${escapeHtml(b.userId)}</code>)</td>
        <td><strong>${b.quantity}</strong></td>
        <td>${renderStatusBadge(b.status)}</td>
        <td><code>${escapeHtml(b.processedBy || 'Đang trong queue...')}</code></td>
        <td>${escapeHtml(b.statusReason || '')}</td>
      </tr>
    `
    )
    .join('');

  if (pendingCnt === 0) {
    await loadEvents();
  }

  return pendingCnt > 0;
}

// =====================================================================
// 9. TẠO SỰ KIỆN MỚI & VÒNG LẶP AUTO-POLLING THÔNG MINH
// =====================================================================
async function handleCreateEvent(e) {
  e.preventDefault();
  try {
    const payload = {
      title: document.getElementById('newEventTitle').value.trim(),
      category: document.getElementById('newEventCategory').value.trim(),
      price: Number(document.getElementById('newEventPrice').value),
      location: document.getElementById('newEventLocation').value.trim(),
      totalTickets: Number(document.getElementById('newEventTotal').value),
      availableTickets: Number(document.getElementById('newEventAvailable').value),
      description: document.getElementById('newEventDesc').value.trim(),
    };

    const ev = await apiFetch('/events', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    closeModal('createEventModal');
    e.target.reset();
    showToast(`Đã tạo sự kiện mới #${ev.id}: <strong>${escapeHtml(ev.title)}</strong>`, 'success');
    await loadEvents();
  } catch (err) {
    showToast(`Không thể tạo sự kiện: ${escapeHtml(err.message)}`, 'error');
  }
}

function closeModal(id) {
  document.getElementById(id).classList.add('hidden');
}

// Vòng lặp tự động cập nhật khi có đơn Pending đang được Worker xử lý
async function startPollingLoop() {
  const tick = async () => {
    await loadSystemHealth();

    let hasPending = false;
    for (const status of state.knownStatuses.values()) {
      if (status === 'Pending') {
        hasPending = true;
        break;
      }
    }

    if (state.demoBookingIds.length > 0) {
      const demoStillPending = await refreshDemoTable();
      if (demoStillPending) hasPending = true;
    }

    if (hasPending) {
      await loadUserBookings();
      if (state.activeLookupId) {
        await lookupBookingById(state.activeLookupId, true);
      }
    }
  };

  state.pollTimer = setInterval(tick, 1200);
}

// =====================================================================
// KHỞI TẠO SỰ KIỆN GIAO DIỆN
// =====================================================================
async function init() {
  await resolveApiBase();

  // Gắn sự kiện đổi người dùng
  document.getElementById('userSelect').addEventListener('change', async (e) => {
    state.currentUserId = e.target.value;
    localStorage.setItem('de3_current_user', state.currentUserId);
    await loadUserBookings();
  });

  document.getElementById('btnAddUser').addEventListener('click', async () => {
    const customId = prompt('Nhập mã người dùng (userId) muốn sử dụng (ví dụ: sv2026, user05):', '');
    if (!customId || !customId.trim()) return;
    state.currentUserId = customId.trim();
    localStorage.setItem('de3_current_user', state.currentUserId);
    await loadUsers();
    await loadUserBookings();
    showToast(`Đã chuyển sang người dùng <strong>${escapeHtml(state.currentUserId)}</strong>`);
  });

  // Làm mới toàn bộ (nếu có nút)
  document.getElementById('btnRefreshAll')?.addEventListener('click', async () => {
    await Promise.all([loadSystemHealth(), loadEvents(), loadUsers(), loadUserBookings()]);
    if (state.activeLookupId) await lookupBookingById(state.activeLookupId, true);
    showToast('Đã đồng bộ dữ liệu mới nhất.');
  });

  // Bộ lọc sự kiện
  document.getElementById('eventFilters').addEventListener('click', (e) => {
    const btn = e.target.closest('.pill');
    if (!btn) return;
    document.querySelectorAll('#eventFilters .pill').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    state.currentFilter = btn.dataset.filter;
    renderEvents();
  });

  // Form tra cứu GET /bookings/{id}
  document.getElementById('lookupForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const val = document.getElementById('lookupInput').value.trim();
    if (val) lookupBookingById(val);
  });

  // Form đặt vé POST /bookings
  document.getElementById('bookQuantity').addEventListener('input', updateModalTotalPrice);
  document.getElementById('bookingForm').addEventListener('submit', handleBookingSubmit);

  // Modal Tạo sự kiện
  document.getElementById('btnOpenCreateEvent').addEventListener('click', () => {
    document.getElementById('createEventModal').classList.remove('hidden');
  });
  document.getElementById('createEventForm').addEventListener('submit', handleCreateEvent);

  // Bảng Demo Concurrency
  document.getElementById('btnToggleDemo').addEventListener('click', (e) => {
    const body = document.getElementById('demoBody');
    const isHidden = body.classList.toggle('hidden');
    e.target.textContent = isHidden ? 'Mở test' : 'Thu gọn';
  });
  document.getElementById('btnRunConcurrency').addEventListener('click', runConcurrencyTest);
  document.getElementById('btnResetDemoEvent').addEventListener('click', () => {
    const eventId = Number(document.getElementById('demoEventSelect').value);
    if (eventId) resetEventTickets(eventId, 5);
  });

  // Nút đóng modal
  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.close));
  });
  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.classList.add('hidden');
    });
  });

  await Promise.all([loadSystemHealth(), loadUsers(), loadEvents(), loadUserBookings()]);
  startPollingLoop();
}

window.openBookingModal = openBookingModal;
window.openEventDetail = openEventDetail;
window.resetEventTickets = resetEventTickets;
window.selectBookingForLookup = selectBookingForLookup;
window.closeModal = closeModal;

document.addEventListener('DOMContentLoaded', init);
