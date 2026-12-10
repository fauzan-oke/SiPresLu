import {
  apiFetch,
  confirmDialog,
  escapeHtml,
  getToken,
  haversineMeters,
  setToken,
  setUnauthorizedHandler,
  showToast,
} from './api.js';
import { FaceCameraController } from './camera.js';
import { destroyMap, renderGeofenceMap } from './map.js';
import {
  openLogDetailModal,
  renderAdminAssignments,
  renderAdminDashboard,
  renderAdminEmployees,
  renderAdminReports,
  statusBadge,
  verificationBadge,
} from './views-admin.js';

const appEl = document.getElementById('app');
const cameraCtrl = new FaceCameraController();
let clockInterval = null;

const state = {
  user: null,
  tab: 'presensi',
  todayStr: new Date().toISOString().slice(0, 10),
  assignments: [],
  selectedAssignmentId: null,
  gps: {
    lat: null,
    lon: null,
    accuracy: null,
    isSimulated: false,
    error: '',
    loading: false,
  },
  capture: null, // { dataUrl, faceDetected, faceScore }
  cameraActive: false,
};

function getJakartaClockText() {
  const now = new Date();
  const timeStr = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(now);
  const dateLabel = new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(now);
  return { timeStr: timeStr.replace(/\./g, ':'), dateLabel };
}

async function bootstrap() {
  setUnauthorizedHandler((msg) => {
    setToken('');
    state.user = null;
    renderLogin(msg || 'Sesi login Anda telah berakhir. Silakan masuk kembali.');
  });

  const token = getToken();
  if (token) {
    try {
      const me = await apiFetch('/api/auth/me');
      state.user = me.user;
      state.tab = me.user.role === 'admin' ? 'admin-dashboard' : 'presensi';
      await renderShell();
      return;
    } catch {
      setToken('');
    }
  }
  renderLogin();
}

function renderLogin(initialNotice = '') {
  cameraCtrl.stop();
  if (clockInterval) clearInterval(clockInterval);

  appEl.innerHTML = `
    <div class="login-shell">
      <div class="login-card">
        <div class="brand-badge">
          <div class="brand-icon">SP</div>
          <div>
            <div class="brand-title">SiPresLu</div>
            <div class="brand-sub">Sistem Presensi Online Luar Kantor</div>
          </div>
        </div>

        <div id="login-error-box" class="alert-box ${initialNotice ? 'alert-warning' : 'hidden'}" role="alert">
          ${initialNotice ? escapeHtml(initialNotice) : ''}
        </div>

        <form id="login-form" novalidate>
          <div class="field">
            <label>NIP / ID Pegawai</label>
            <input class="input mono" id="login-nip" maxlength="50" autocomplete="username" placeholder="Contoh: 202611102026051001" required />
          </div>
          <div class="field">
            <label>PIN Keamanan</label>
            <input class="input mono" type="password" id="login-pin" maxlength="64" autocomplete="current-password" placeholder="••••••" required />
          </div>
          <button type="submit" class="btn btn-primary btn-lg" id="btn-login-submit">Masuk Aplikasi</button>
        </form>

        <div style="margin-top:20px; padding-top:16px; border-top:1px solid var(--border);">
          <div style="font-size:12px; font-weight:700; color:var(--text-muted); margin-bottom:8px;">
            
          </div>
          <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
            
          </div>
        </div>
      </div>
    </div>
  `;

  const nipInput = document.getElementById('login-nip');
  const pinInput = document.getElementById('login-pin');
  const errorBox = document.getElementById('login-error-box');

  const showLoginError = (msg, level = 'danger') => {
    errorBox.textContent = msg;
    errorBox.className = `alert-box alert-${level}`;
  };
  const clearLoginError = () => {
    errorBox.className = 'alert-box hidden';
    errorBox.textContent = '';
  };

  nipInput.addEventListener('input', clearLoginError);
  pinInput.addEventListener('input', clearLoginError);

  document.getElementById('login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    clearLoginError();

    const nip = nipInput.value.trim();
    const pin = pinInput.value.trim();

    if (!nip || !pin) {
      showLoginError('NIP / ID Pegawai dan PIN keamanan wajib diisi.', 'warning');
      if (!nip) nipInput.focus();
      else pinInput.focus();
      return;
    }

    const btn = document.getElementById('btn-login-submit');
    btn.disabled = true;
    btn.textContent = 'Memeriksa...';
    try {
      const data = await apiFetch('/api/auth/login', {
        method: 'POST',
        body: { nip, pin },
      });
      setToken(data.token);
      state.user = data.user;
      state.tab = data.user.role === 'admin' ? 'admin-dashboard' : 'presensi';
      showToast(`Selamat datang, ${data.user.name}`, 'success');
      await renderShell();
    } catch (err) {
      let msg = err.message || 'Gagal login.';
      if (err.status === 401 && typeof err.data?.remaining_attempts === 'number' && err.data.remaining_attempts <= 2) {
        msg += ` (Sisa percobaan: ${err.data.remaining_attempts}x sebelum dikunci sementara)`;
      }
      showLoginError(msg, err.status === 429 ? 'warning' : 'danger');
      showToast(msg, 'error');
      if (err.status === 401) {
        pinInput.value = '';
        pinInput.focus();
      }
      btn.disabled = false;
      btn.textContent = 'Masuk Aplikasi';
    }
  });
}

function getTabsForRole(role) {
  const tabs = [
    { id: 'presensi', label: 'Presensi Lapangan' },
    { id: 'riwayat', label: 'Riwayat Saya' },
  ];
  if (role === 'admin') {
    tabs.unshift({ id: 'admin-dashboard', label: 'Dashboard' });
    tabs.push({ id: 'admin-assignments', label: 'Lokasi & Periode' });
    tabs.push({ id: 'admin-reports', label: 'Laporan & Verifikasi' });
    tabs.push({ id: 'admin-employees', label: 'Data Petugas' });
  }
  return tabs;
}

async function renderShell() {
  const tabs = getTabsForRole(state.user.role);
  appEl.innerHTML = `
    <header class="topbar">
      <div class="topbar-inner">
        <div class="brand-badge" style="margin:0;">
          <div class="brand-icon" style="width:36px;height:36px;font-size:14px;">SP</div>
          <div>
            <div style="font-size:15px;font-weight:800;line-height:1.1;">SiPresLu</div>
            <div style="font-size:11px;color:var(--text-muted);">${escapeHtml(state.user.name)} (${escapeHtml(state.user.role)})</div>
          </div>
        </div>

        <nav class="nav-tabs" id="desktop-nav">
          ${tabs.map((t) => `<button class="nav-tab ${state.tab === t.id ? 'active' : ''}" data-tab="${t.id}">${t.label}</button>`).join('')}
        </nav>

        <button class="btn btn-outline btn-sm" id="btn-logout">Keluar</button>
      </div>
    </header>

    <main class="container" id="main-content"></main>

    <nav class="mobile-bottom-nav" id="mobile-nav">
      ${tabs.slice(0, 4).map((t) => `<button class="${state.tab === t.id ? 'active' : ''}" data-tab="${t.id}">${t.label.split(' ')[0]}</button>`).join('')}
    </nav>
  `;

  document.getElementById('btn-logout').addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: 'Konfirmasi Keluar',
      message: 'Apakah Anda yakin ingin keluar dari sesi aplikasi saat ini?',
      confirmText: 'Ya, Keluar',
      cancelText: 'Batal',
      variant: 'danger',
    });
    if (!ok) return;
    setToken('');
    state.user = null;
    state.capture = null;
    showToast('Anda telah keluar dari aplikasi.', 'info');
    renderLogin();
  });

  const switchTab = async (tabId) => {
    if (state.tab === tabId) return;
    cameraCtrl.stop();
    state.cameraActive = false;
    state.tab = tabId;
    document.querySelectorAll('[data-tab]').forEach((el) => {
      el.classList.toggle('active', el.dataset.tab === tabId);
    });
    await renderActiveTab();
  };

  document.querySelectorAll('[data-tab]').forEach((el) => {
    el.addEventListener('click', () => switchTab(el.dataset.tab));
  });

  await renderActiveTab();
}

async function renderActiveTab() {
  const main = document.getElementById('main-content');
  if (clockInterval) {
    clearInterval(clockInterval);
    clockInterval = null;
  }

  try {
    const health = await apiFetch('/api/health');
    if (health?.server_time) {
      state.todayStr = health.server_time.slice(0, 10);
    }
  } catch {
    // keep fallback local date
  }

  try {
    if (state.tab === 'presensi') return await renderPresensiView(main);
    if (state.tab === 'riwayat') return await renderHistoryView(main);
    if (state.tab === 'admin-dashboard') return await renderAdminDashboard(main, state.todayStr);
    if (state.tab === 'admin-assignments') return await renderAdminAssignments(main, state.todayStr);
    if (state.tab === 'admin-reports') return await renderAdminReports(main, state.todayStr);
    if (state.tab === 'admin-employees') return await renderAdminEmployees(main, state.user?.id);
  } catch (err) {
    if (err?.status === 401) return;
    main.innerHTML = `
      <div class="card">
        <div class="alert-box alert-danger" style="margin-bottom:12px;">
          Gagal memuat halaman: ${escapeHtml(err?.message || 'Terjadi kesalahan.')}
        </div>
        <button type="button" class="btn btn-outline btn-sm" id="btn-retry-tab">Muat Ulang</button>
      </div>
    `;
    document.getElementById('btn-retry-tab')?.addEventListener('click', () => renderActiveTab());
  }
}

async function renderPresensiView(main) {
  main.innerHTML = `<div class="card">Memuat jadwal luar kantor...</div>`;
  const data = await apiFetch('/api/assignments/my');
  state.assignments = data.assignments || [];
  state.todayStr = data.server_time?.dateStr || state.todayStr;

  if (
    state.assignments.length > 0 &&
    !state.assignments.some((a) => a.id === state.selectedAssignmentId)
  ) {
    const activeFirst = state.assignments.find((a) => a.period_status.inDateRange && a.is_active);
    state.selectedAssignmentId = (activeFirst || state.assignments[0]).id;
  }

  const selected = state.assignments.find((a) => a.id === state.selectedAssignmentId) || null;
  const clock = getJakartaClockText();

  main.innerHTML = `
    <div class="hero-banner">
      <div>
        <div style="font-size:12px; text-transform:uppercase; letter-spacing:0.08em; opacity:0.8; font-weight:700;">
          Presensi di Luar Kantor
        </div>
        <div style="font-size:20px; font-weight:800; margin-top:4px;">${escapeHtml(state.user.name)}</div>
        <div style="font-size:13px; opacity:0.86;">${escapeHtml(state.user.position)} • ${escapeHtml(state.user.unit)}</div>
      </div>
      <div style="text-align:right;">
        <div class="live-clock" id="hero-clock">${clock.timeStr} WIB</div>
        <div style="font-size:13px; opacity:0.86; margin-top:4px;" id="hero-date">${clock.dateLabel}</div>
      </div>
    </div>

    ${state.assignments.length === 0 ? `
      <div class="card" style="text-align:center; padding:36px;">
        <h3 style="margin-top:0;">Belum Ada Penugasan Luar Kantor</h3>
        <p style="color:var(--text-muted);">Hubungi Koordinator untuk menambahkan Anda ke lokasi & periode.</p>
      </div>
    ` : `
      <div class="card" style="margin-bottom:16px;">
        <div class="card-header">
          <h3 class="card-title">Pilih Lokasi & Periode</h3>
          <span class="badge badge-info">${state.assignments.length} Penugasan</span>
        </div>
        <div class="field" style="margin-bottom:10px;">
          <select class="select" id="select-assignment">
            ${state.assignments.map((a) => `
              <option value="${a.id}" ${a.id === selected.id ? 'selected' : ''}>
                [${escapeHtml(a.code)}] ${escapeHtml(a.location_name)} (${escapeHtml(a.start_date)} s.d. ${escapeHtml(a.end_date)})
              </option>
            `).join('')}
          </select>
        </div>
        <div id="assignment-summary-box"></div>
      </div>

      <div class="grid-2" style="align-items:start;">
        <!-- STEP 1: TITIK LOKASI GPS -->
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">1. Titik Lokasi & Geofence</h3>
            <div style="display:flex; gap:6px;">
              <button class="btn btn-outline btn-sm" id="btn-refresh-gps">Perbarui GPS</button>
            </div>
          </div>

          <div id="gps-status-box" style="margin-bottom:12px;"></div>
          <div id="presensi-map" class="map-box" style="margin-bottom:12px;"></div>

          <div style="padding:10px; border-radius:10px; background:var(--surface-alt); border:1px dashed var(--border);">
            <div style="font-size:12px; font-weight:700; color:var(--text-muted); margin-bottom:6px;">
              MODE SIMULASI LOKASI (UNTUK PENGUJIAN DESKTOP / TANPA GPS)
            </div>
            <div style="display:flex; gap:8px; flex-wrap:wrap;">
              <button type="button" class="btn btn-outline btn-sm" id="btn-sim-inside">Simulasikan di Titik Penataan (0m)</button>
              <button type="button" class="btn btn-outline btn-sm" id="btn-sim-outside">Simulasikan Luar Radius (~250m)</button>
            </div>
          </div>
        </div>

        <!-- STEP 2 & 3: TANGKAP WAJAH & KIRIM -->
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">2. Tangkap Wajah & Kirim Presensi</h3>
            <span class="badge badge-neutral" id="face-hud-badge">Kamera Siap</span>
          </div>

          <div class="camera-frame" style="margin-bottom:12px;">
            <video id="camera-video" class="camera-video mirrored" autoplay playsinline muted></video>
            <img id="camera-preview" class="camera-preview hidden" alt="Hasil Tangkap Wajah" />
            <div class="face-oval-overlay" id="face-overlay">
              <div class="face-oval-guide" id="face-oval"></div>
            </div>
            <div class="camera-hud" id="camera-hud-text">
              <span>Klik "Aktifkan Kamera" untuk mulai deteksi wajah</span>
            </div>
          </div>

          <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:14px;">
            <button type="button" class="btn btn-accent btn-sm" id="btn-start-cam">Aktifkan Kamera</button>
            <button type="button" class="btn btn-primary btn-sm hidden" id="btn-snap-face">Tangkap Wajah</button>
            <button type="button" class="btn btn-outline btn-sm hidden" id="btn-retake-face">Ulangi Foto</button>
          </div>

          <div class="field">
            <label>Catatan Kegiatan Penataan (Opsional)</label>
            <textarea class="textarea" id="presensi-notes" rows="2" placeholder="Contoh: Penataan dokumen tahap 1 di Posko Lapangan"></textarea>
          </div>

          <div class="grid-2" style="gap:10px;" id="submit-buttons-box"></div>
        </div>
      </div>
    `}
  `;

  clockInterval = setInterval(() => {
    const elClock = document.getElementById('hero-clock');
    const elDate = document.getElementById('hero-date');
    if (!elClock) return;
    const c = getJakartaClockText();
    elClock.textContent = `${c.timeStr} WIB`;
    elDate.textContent = c.dateLabel;
  }, 1000);

  if (!selected) return;

  const selectEl = document.getElementById('select-assignment');
  selectEl.addEventListener('change', () => {
    state.selectedAssignmentId = Number(selectEl.value);
    state.capture = null;
    cameraCtrl.stop();
    renderPresensiView(main);
  });

  renderAssignmentSummary(selected);
  updateGpsAndSubmitUI(selected);
  bindCameraHandlers(selected, main);

  document.getElementById('btn-refresh-gps').addEventListener('click', () => acquireRealGps(selected));
  document.getElementById('btn-sim-inside').addEventListener('click', () => {
    state.gps = {
      lat: Number((selected.latitude + 0.00004).toFixed(6)),
      lon: Number((selected.longitude + 0.00004).toFixed(6)),
      accuracy: 8,
      isSimulated: true,
      error: '',
      loading: false,
    };
    showToast('Lokasi disimulasikan di dalam radius penataan.', 'info');
    updateGpsAndSubmitUI(selected);
  });
  document.getElementById('btn-sim-outside').addEventListener('click', () => {
    state.gps = {
      lat: Number((selected.latitude + 0.0022).toFixed(6)),
      lon: Number((selected.longitude + 0.0008).toFixed(6)),
      accuracy: 15,
      isSimulated: true,
      error: '',
      loading: false,
    };
    showToast('Lokasi disimulasikan di luar radius (~250m).', 'info');
    updateGpsAndSubmitUI(selected);
  });

  if (state.gps.lat === null) {
    acquireRealGps(selected);
  }
}

function renderAssignmentSummary(a) {
  const box = document.getElementById('assignment-summary-box');
  if (!box) return;
  const p = a.period_status;
  const statusPill = p.inDateRange && a.is_active
    ? `<span class="badge badge-success">Periode Aktif</span>`
    : `<span class="badge badge-warning">${escapeHtml(p.phase)}</span>`;

  box.innerHTML = `
    <div style="padding:12px; border-radius:12px; background:var(--surface-alt); border:1px solid var(--border);">
      <div style="display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px; margin-bottom:8px;">
        <div>
          <div style="font-weight:800; font-size:15px;">${escapeHtml(a.title)}</div>
          <div style="font-size:12.5px; color:var(--text-muted);">${escapeHtml(a.address || a.location_name)}</div>
        </div>
        <div style="display:flex; gap:6px; align-items:center;">
          ${statusPill}
          <span class="badge badge-info">Radius ${a.radius_meters} m</span>
        </div>
      </div>

      <div style="display:flex; flex-wrap:wrap; gap:14px; font-size:12.5px; color:var(--text); margin-bottom:8px;">
        <span><strong>Periode:</strong> ${escapeHtml(a.start_date)} s.d. ${escapeHtml(a.end_date)}</span>
        <span><strong>Masuk:</strong> ${escapeHtml(a.check_in_start)}–${escapeHtml(a.check_in_end)} WIB</span>
        <span><strong>Pulang:</strong> ${escapeHtml(a.check_out_start)}–${escapeHtml(a.check_out_end)} WIB</span>
      </div>

      <div style="font-size:12.5px; font-weight:600; color:var(--primary); margin-bottom:8px;">
        ${escapeHtml(p.message)}
      </div>

      <div style="display:flex; gap:10px; flex-wrap:wrap;">
        <div class="badge ${a.today_logs.masuk ? 'badge-success' : 'badge-neutral'}">
          Masuk Hari Ini: ${a.today_logs.masuk ? `${a.today_logs.masuk.recorded_time} WIB` : 'Belum'}
        </div>
        <div class="badge ${a.today_logs.pulang ? 'badge-success' : 'badge-neutral'}">
          Pulang Hari Ini: ${a.today_logs.pulang ? `${a.today_logs.pulang.recorded_time} WIB` : 'Belum'}
        </div>
      </div>
    </div>
  `;
}

function acquireRealGps(selected) {
  if (!navigator.geolocation) {
    state.gps.error = 'Browser tidak mendukung GPS Geolocation. Gunakan Mode Simulasi di bawah.';
    updateGpsAndSubmitUI(selected);
    return;
  }
  state.gps.loading = true;
  state.gps.error = '';
  updateGpsAndSubmitUI(selected);

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      state.gps = {
        lat: Number(pos.coords.latitude.toFixed(6)),
        lon: Number(pos.coords.longitude.toFixed(6)),
        accuracy: Math.round(pos.coords.accuracy || 0),
        isSimulated: false,
        error: '',
        loading: false,
      };
      updateGpsAndSubmitUI(selected);
    },
    (err) => {
      state.gps.loading = false;
      state.gps.error = `GPS tidak tersedia (${err.message}). Anda dapat mencoba lagi atau menggunakan Mode Simulasi Lokasi.`;
      updateGpsAndSubmitUI(selected);
    },
    { enableHighAccuracy: true, timeout: 9000, maximumAge: 10000 }
  );
}

function updateGpsAndSubmitUI(selected) {
  const gpsBox = document.getElementById('gps-status-box');
  const mapEl = document.getElementById('presensi-map');
  const submitBox = document.getElementById('submit-buttons-box');
  if (!gpsBox || !mapEl || !submitBox) return;

  const hasCoord = state.gps.lat !== null && state.gps.lon !== null;
  const dist = hasCoord
    ? haversineMeters(state.gps.lat, state.gps.lon, selected.latitude, selected.longitude)
    : null;
  const within = dist !== null && dist <= selected.radius_meters;

  if (state.gps.loading) {
    gpsBox.innerHTML = `<span class="badge badge-info">Sedang mengunci sinyal GPS...</span>`;
  } else if (state.gps.error && !hasCoord) {
    gpsBox.innerHTML = `<div class="badge badge-danger" style="white-space:normal; border-radius:10px; padding:8px 10px;">${escapeHtml(state.gps.error)}</div>`;
  } else if (hasCoord) {
    gpsBox.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px;">
        <div>
          <span class="badge ${within ? 'badge-success' : 'badge-danger'}">
            ${within ? 'Dalam Radius Lokasi' : 'Di Luar Radius Lokasi'} (${dist} m / maks ${selected.radius_meters} m)
          </span>
          ${state.gps.isSimulated ? '<span class="badge badge-warning">Simulasi</span>' : ''}
        </div>
        <div class="mono" style="font-size:12px; color:var(--text-muted);">
          ${state.gps.lat}, ${state.gps.lon} (±${state.gps.accuracy ?? 0}m)
        </div>
      </div>
    `;
  }

  renderGeofenceMap(mapEl, {
    targetLat: selected.latitude,
    targetLon: selected.longitude,
    radiusMeters: selected.radius_meters,
    userLat: state.gps.lat,
    userLon: state.gps.lon,
    targetLabel: selected.location_name,
  });

  const p = selected.period_status;
  const alreadyMasuk = Boolean(selected.today_logs.masuk);
  const alreadyPulang = Boolean(selected.today_logs.pulang);
  const blockedByFence = hasCoord && !within && selected.strict_geofence;
  const readyCommon = hasCoord && Boolean(state.capture) && !blockedByFence;

  const canDoMasuk = readyCommon && p.canCheckIn && !alreadyMasuk;
  const canDoPulang = readyCommon && p.canCheckOut && !alreadyPulang;

  submitBox.innerHTML = `
    <button type="button" class="btn btn-primary btn-lg" id="btn-submit-masuk" ${canDoMasuk ? '' : 'disabled'}>
      ${alreadyMasuk ? 'Sudah Presensi Masuk' : 'Kirim Presensi Masuk'}
    </button>
    <button type="button" class="btn btn-accent btn-lg" id="btn-submit-pulang" ${canDoPulang ? '' : 'disabled'}>
      ${alreadyPulang ? 'Sudah Presensi Pulang' : 'Kirim Presensi Pulang'}
    </button>
  `;

  document.getElementById('btn-submit-masuk')?.addEventListener('click', () => submitAttendance('masuk', selected));
  document.getElementById('btn-submit-pulang')?.addEventListener('click', () => submitAttendance('pulang', selected));
}

function bindCameraHandlers(selected, main) {
  const videoEl = document.getElementById('camera-video');
  const previewEl = document.getElementById('camera-preview');
  const overlayEl = document.getElementById('face-overlay');
  const ovalEl = document.getElementById('face-oval');
  const hudText = document.getElementById('camera-hud-text');
  const hudBadge = document.getElementById('face-hud-badge');

  const btnStart = document.getElementById('btn-start-cam');
  const btnSnap = document.getElementById('btn-snap-face');
  const btnRetake = document.getElementById('btn-retake-face');

  function showPreview(capture) {
    state.capture = capture;
    cameraCtrl.stop();
    previewEl.src = capture.dataUrl;
    previewEl.classList.remove('hidden');
    videoEl.classList.add('hidden');
    overlayEl.classList.add('hidden');
    btnStart.classList.add('hidden');
    btnSnap.classList.add('hidden');
    btnRetake.classList.remove('hidden');
    hudBadge.className = 'badge badge-success';
    hudBadge.textContent = `Foto Siap (${capture.faceScore}%)`;
    hudText.innerHTML = `<span>Wajah tertangkap dengan watermark lokasi & waktu</span>`;
    updateGpsAndSubmitUI(selected);
  }

  btnStart.addEventListener('click', async () => {
    try {
      state.capture = null;
      previewEl.classList.add('hidden');
      videoEl.classList.remove('hidden');
      overlayEl.classList.remove('hidden');

      await cameraCtrl.start(videoEl, (analysis) => {
        ovalEl.classList.toggle('detected', analysis.faceDetected);
        hudBadge.className = `badge ${analysis.faceDetected ? 'badge-success' : 'badge-warning'}`;
        hudBadge.textContent = analysis.faceDetected ? `Wajah Terdeteksi (${analysis.score}%)` : 'Cari Wajah';
        hudText.innerHTML = `<span>${escapeHtml(analysis.message)}</span>`;
      });

      btnStart.classList.add('hidden');
      btnSnap.classList.remove('hidden');
      btnRetake.classList.add('hidden');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  btnSnap.addEventListener('click', () => {
    try {
      const dist = state.gps.lat !== null
        ? haversineMeters(state.gps.lat, state.gps.lon, selected.latitude, selected.longitude)
        : null;
      const c = getJakartaClockText();
      const cap = cameraCtrl.captureWatermarked({
        userName: state.user.name,
        nip: state.user.nip,
        assignmentCode: selected.code,
        lat: state.gps.lat,
        lon: state.gps.lon,
        distanceMeters: dist,
        timeLabel: `${state.todayStr} ${c.timeStr} WIB`,
      });
      showPreview(cap);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  btnRetake.addEventListener('click', () => {
    state.capture = null;
    previewEl.classList.add('hidden');
    videoEl.classList.remove('hidden');
    overlayEl.classList.remove('hidden');
    btnRetake.classList.add('hidden');
    btnStart.classList.remove('hidden');
    hudBadge.className = 'badge badge-neutral';
    hudBadge.textContent = 'Kamera Siap';
    updateGpsAndSubmitUI(selected);
  });

  if (state.capture) {
    showPreview(state.capture);
  }
}

async function submitAttendance(type, selected) {
  if (!state.capture || state.gps.lat === null) return;
  const btn = document.getElementById(`btn-submit-${type}`);
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Mengirim...';
  }

  try {
    const notes = document.getElementById('presensi-notes')?.value || '';
    const res = await apiFetch('/api/attendance/check', {
      method: 'POST',
      body: {
        assignment_id: selected.id,
        type,
        latitude: state.gps.lat,
        longitude: state.gps.lon,
        accuracy: state.gps.accuracy,
        is_simulated: state.gps.isSimulated,
        photo_base64: state.capture.dataUrl,
        face_detected: state.capture.faceDetected,
        face_score: state.capture.faceScore,
        notes,
        device_info: navigator.userAgent.slice(0, 120),
      },
    });
    showToast(res.message, 'success');
    state.capture = null;
    await renderPresensiView(document.getElementById('main-content'));
  } catch (err) {
    showToast(err.message, 'error');
    updateGpsAndSubmitUI(selected);
  }
}

async function renderHistoryView(main) {
  main.innerHTML = `<div class="card">Memuat riwayat presensi...</div>`;
  const data = await apiFetch('/api/attendance/history');
  const logs = data.logs || [];

  main.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">Riwayat Presensi Penataan Saya</h2>
          <div style="font-size:12.5px; color:var(--text-muted);">Catatan kehadiran beserta titik koordinat, jarak, dan foto tangkap wajah.</div>
        </div>
        <span class="badge badge-info">${logs.length} Catatan</span>
      </div>

      ${logs.length === 0
        ? `<div style="padding:24px; text-align:center; color:var(--text-muted);">Belum ada catatan presensi.</div>`
        : `<div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Foto</th>
                  <th>Tanggal & Jam</th>
                  <th>Jenis</th>
                  <th>Lokasi Penataan</th>
                  <th>Jarak GPS</th>
                  <th>Status</th>
                  <th>Verifikasi</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                ${logs.map((l) => `
                  <tr>
                    <td><img class="thumb-photo" src="${escapeHtml(l.photo_url)}" alt="Foto" /></td>
                    <td>
                      <div style="font-weight:700;">${escapeHtml(l.attendance_date)}</div>
                      <div class="mono" style="font-size:12px; color:var(--text-muted);">${escapeHtml(l.recorded_time)} WIB</div>
                    </td>
                    <td><span class="badge ${l.type === 'masuk' ? 'badge-info' : 'badge-neutral'}">${escapeHtml(l.type.toUpperCase())}</span></td>
                    <td>
                      <div style="font-weight:600;">${escapeHtml(l.location_name)}</div>
                      <div style="font-size:11.5px; color:var(--text-muted);">${escapeHtml(l.assignment_code)}</div>
                    </td>
                    <td class="mono">${l.distance_meters} m</td>
                    <td>${statusBadge(l.status)}</td>
                    <td>${verificationBadge(l.verification_status)}</td>
                    <td><button class="btn btn-outline btn-sm btn-hist-detail" data-id="${l.id}">Lihat</button></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>`
      }
    </div>
  `;

  main.querySelectorAll('.btn-hist-detail').forEach((btn) => {
    btn.addEventListener('click', () => {
      const log = logs.find((x) => x.id === Number(btn.dataset.id));
      if (log) {
        openLogDetailModal({
          ...log,
          employee_name: state.user.name,
          employee_nip: state.user.nip,
          ref_photo_url: state.user.ref_photo_url,
        });
      }
    });
  });
}

bootstrap();
