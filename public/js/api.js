const TOKEN_KEY = 'sipreslu_token';
let unauthorizedHandler = null;

export function setUnauthorizedHandler(fn) {
  unauthorizedHandler = fn;
}

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || '';
}

export function setToken(token) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function apiFetch(path, options = {}) {
  const token = getToken();
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  let res;
  try {
    res = await fetch(path, {
      ...options,
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    const err = new Error('Tidak dapat terhubung ke server. Periksa koneksi jaringan atau pastikan server aktif.');
    err.status = 0;
    throw err;
  }

  const contentType = res.headers.get('content-type') || '';
  let data = null;
  try {
    data = contentType.includes('application/json') ? await res.json() : await res.text();
  } catch {
    data = null;
  }

  if (!res.ok) {
    const message = (data && typeof data === 'object' && data.error)
      ? data.error
      : `Permintaan gagal (HTTP ${res.status}).`;
    const err = new Error(message);
    err.status = res.status;
    err.data = data;

    if (res.status === 401 && path !== '/api/auth/login' && typeof unauthorizedHandler === 'function') {
      unauthorizedHandler(message);
    }
    throw err;
  }

  return data;
}

export function haversineMeters(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

export function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 4200);
}

/**
 * Show a styled confirmation modal dialog and resolve to true (confirmed) or false (cancelled).
 */
export function confirmDialog({
  title = 'Konfirmasi',
  message = 'Apakah Anda yakin ingin melanjutkan tindakan ini?',
  confirmText = 'Ya, Lanjutkan',
  cancelText = 'Batal',
  variant = 'danger',
} = {}) {
  return new Promise((resolve) => {
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.style.zIndex = '110';
    backdrop.innerHTML = `
      <div class="modal-card" style="max-width:420px; padding:22px;">
        <div style="display:flex; align-items:flex-start; gap:12px; margin-bottom:14px;">
          <div class="confirm-icon ${variant === 'danger' ? 'danger' : 'primary'}">!</div>
          <div>
            <h3 style="margin:0 0 6px; font-size:17px; font-weight:800;">${escapeHtml(title)}</h3>
            <p style="margin:0; font-size:13.5px; color:var(--text-muted); line-height:1.45;">${escapeHtml(message)}</p>
          </div>
        </div>
        <div style="display:flex; justify-content:flex-end; gap:8px; margin-top:18px;">
          <button type="button" class="btn btn-outline" id="confirm-cancel">${escapeHtml(cancelText)}</button>
          <button type="button" class="btn ${variant === 'danger' ? 'btn-danger' : 'btn-primary'}" id="confirm-ok">${escapeHtml(confirmText)}</button>
        </div>
      </div>
    `;

    const cleanup = (result) => {
      document.removeEventListener('keydown', onKeyDown);
      backdrop.remove();
      resolve(result);
    };

    const onKeyDown = (e) => {
      if (e.key === 'Escape') cleanup(false);
    };

    backdrop.querySelector('#confirm-cancel').addEventListener('click', () => cleanup(false));
    backdrop.querySelector('#confirm-ok').addEventListener('click', () => cleanup(true));
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) cleanup(false);
    });
    document.addEventListener('keydown', onKeyDown);

    document.body.appendChild(backdrop);
    backdrop.querySelector('#confirm-cancel').focus();
  });
}
