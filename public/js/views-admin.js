import { apiFetch, confirmDialog, escapeHtml, getToken, showToast } from './api.js';
import { destroyMap, renderGeofenceMap, renderOverviewMap } from './map.js';

export function statusBadge(status) {
  if (status === 'TEPAT_WAKTU') return '<span class="badge badge-success">Tepat Waktu</span>';
  if (status === 'TERLAMBAT') return '<span class="badge badge-warning">Terlambat</span>';
  if (status === 'LUAR_RADIUS') return '<span class="badge badge-danger">Luar Radius</span>';
  return `<span class="badge badge-neutral">${escapeHtml(status)}</span>`;
}

export function verificationBadge(v) {
  if (v === 'terverifikasi') return '<span class="badge badge-success">Terverifikasi</span>';
  if (v === 'perlu_tinjauan') return '<span class="badge badge-warning">Perlu Tinjauan</span>';
  if (v === 'ditolak') return '<span class="badge badge-danger">Ditolak</span>';
  return `<span class="badge badge-neutral">${escapeHtml(v)}</span>`;
}

export function openLogDetailModal(log, onVerified) {
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-card">
      <div class="card-header">
        <div>
          <h3 class="card-title">Detail & Verifikasi Presensi #${log.id}</h3>
          <div style="font-size:12.5px; color:var(--text-muted); margin-top:2px;">
            ${escapeHtml(log.employee_name)} (${escapeHtml(log.employee_nip)}) • ${escapeHtml(log.assignment_title)}
          </div>
        </div>
        <button class="btn btn-outline btn-sm" id="close-detail-modal">Tutup</button>
      </div>

      <div class="grid-2" style="margin-bottom:14px;">
        <div class="card" style="padding:12px; background:var(--surface-alt);">
          <div style="font-size:12px; font-weight:700; color:var(--text-muted); margin-bottom:6px;">
            FOTO TANGKAP WAJAH (${escapeHtml(log.type.toUpperCase())})
          </div>
          <img src="${escapeHtml(log.photo_url)}" alt="Foto Presensi" style="width:100%; height:220px; object-fit:cover; border-radius:10px; background:#0f172a;" />
          <div style="margin-top:8px; display:flex; gap:6px; flex-wrap:wrap;">
            <span class="badge badge-info">Skor Wajah: ${log.face_score}%</span>
            ${log.is_simulated ? '<span class="badge badge-warning">GPS Simulasi</span>' : '<span class="badge badge-success">GPS Asli</span>'}
          </div>
        </div>

        <div class="card" style="padding:12px; background:var(--surface-alt);">
          <div style="font-size:12px; font-weight:700; color:var(--text-muted); margin-bottom:6px;">
            FOTO REFERENSI PEGAWAI
          </div>
          ${log.ref_photo_url
            ? `<img src="${escapeHtml(log.ref_photo_url)}" alt="Referensi" style="width:100%; height:220px; object-fit:cover; border-radius:10px; background:#0f172a;" />`
            : `<div style="height:220px; display:grid; place-items:center; color:var(--text-muted); border:1px dashed var(--border); border-radius:10px;">Belum ada foto referensi</div>`
          }
          <div style="margin-top:8px; font-size:12px; color:var(--text-muted);">
            Perangkat: ${escapeHtml(log.device_info || '-')}
          </div>
        </div>
      </div>

      <div class="card" style="padding:12px; margin-bottom:14px;">
        <div style="display:flex; justify-content:space-between; flex-wrap:wrap; gap:8px; margin-bottom:8px;">
          <div>
            <strong>Waktu:</strong> ${escapeHtml(log.attendance_date)} • <span class="mono">${escapeHtml(log.recorded_time)} WIB</span>
          </div>
          <div>
            <strong>Jarak:</strong> <span class="mono">${log.distance_meters} m</span> (Batas ${log.radius_meters} m)
          </div>
          <div>
            ${statusBadge(log.status)} ${verificationBadge(log.verification_status)}
          </div>
        </div>
        ${log.notes ? `<div style="font-size:13px; margin-bottom:8px;"><strong>Catatan Petugas:</strong> ${escapeHtml(log.notes)}</div>` : ''}
        <div id="detail-modal-map" class="map-box" style="height:220px;"></div>
      </div>

      ${typeof onVerified === 'function' ? `
      <div class="card" style="padding:12px; background:var(--surface-alt);">
        <div class="field" style="margin-bottom:10px;">
          <label>Catatan Verifikasi Koordinator (opsional)</label>
          <input type="text" class="input" id="verify-note-input" value="${escapeHtml(log.verified_note || '')}" placeholder="Contoh: Lokasi valid sesuai izin lapangan" />
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button class="btn btn-success btn-sm" id="btn-approve-log">Setujui / Verifikasi</button>
          <button class="btn btn-danger btn-sm" id="btn-reject-log">Tolak Presensi</button>
        </div>
      </div>
      ` : ''}
    </div>
  `;

  document.body.appendChild(backdrop);

  const mapEl = backdrop.querySelector('#detail-modal-map');
  if (log.target_lat !== undefined && log.target_lon !== undefined) {
    renderGeofenceMap(mapEl, {
      targetLat: Number(log.target_lat),
      targetLon: Number(log.target_lon),
      radiusMeters: Number(log.radius_meters || 100),
      userLat: Number(log.latitude),
      userLon: Number(log.longitude),
      targetLabel: log.location_name || 'Titik Penataan',
    });
  }

  const close = () => {
    destroyMap(mapEl);
    backdrop.remove();
  };
  backdrop.querySelector('#close-detail-modal').addEventListener('click', close);
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });

  if (typeof onVerified === 'function') {
    const submitVerify = async (status) => {
      const note = backdrop.querySelector('#verify-note-input').value;
      try {
        await apiFetch(`/api/admin/attendance/${log.id}/verify`, {
          method: 'PATCH',
          body: { verification_status: status, verified_note: note },
        });
        showToast('Status verifikasi diperbarui.', 'success');
        close();
        onVerified();
      } catch (err) {
        showToast(err.message, 'error');
      }
    };
    backdrop.querySelector('#btn-approve-log').addEventListener('click', () => submitVerify('terverifikasi'));
    backdrop.querySelector('#btn-reject-log').addEventListener('click', () => submitVerify('ditolak'));
  }
}

export async function renderAdminDashboard(root, todayStr) {
  root.innerHTML = `<div class="card">Memuat dashboard koordinator...</div>`;
  let selectedDate = todayStr;

  async function load() {
    const data = await apiFetch(`/api/admin/dashboard?date=${encodeURIComponent(selectedDate)}`);
    const { stats, active_assignments, logs } = data;

    root.innerHTML = `
      <div class="card-header" style="margin-bottom:14px;">
        <div>
          <h2 style="margin:0; font-size:20px; font-weight:800;"></h2>
          <div style="font-size:13px; color:var(--text-muted);">Pemantauan real-time presensi penataan luar kantor, radius GPS, dan tangkap wajah.</div>
        </div>
        <div style="display:flex; align-items:center; gap:8px;">
          <label style="font-size:12.5px; font-weight:600; color:var(--text-muted);">Tanggal:</label>
          <input type="date" class="input" id="dash-date" value="${escapeHtml(selectedDate)}" style="width:auto;" />
        </div>
      </div>

      <div class="grid-4" style="margin-bottom:16px;">
        <div class="kpi-card">
          <div class="kpi-label">Penugasan Aktif</div>
          <div class="kpi-value" style="color:var(--primary);">${stats.active_assignments}</div>
          <div class="kpi-sub">Lokasi penataan periode berjalan</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Petugas Hadir</div>
          <div class="kpi-value" style="color:var(--accent);">${stats.checked_in_staff} <span style="font-size:16px; color:var(--text-muted);">/ ${stats.assigned_staff}</span></div>
          <div class="kpi-sub">Presensi masuk pada tanggal ini</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Terlambat</div>
          <div class="kpi-value" style="color:var(--warning);">${stats.late_count}</div>
          <div class="kpi-sub">Melewati batas jam masuk</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">Perlu Tinjauan / Luar Radius</div>
          <div class="kpi-value" style="color:var(--danger);">${stats.review_pending_count}</div>
          <div class="kpi-sub">${stats.out_radius_count} catatan di luar radius</div>
        </div>
      </div>

      <div class="grid-2" style="margin-bottom:16px;">
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">Peta Titik Penataan & Kehadiran</h3>
            <span class="badge badge-info">${active_assignments.length} Titik Aktif</span>
          </div>
          <div id="admin-overview-map" class="map-box tall"></div>
        </div>

        <div class="card">
          <div class="card-header">
            <h3 class="card-title">Periode Penataan Berjalan</h3>
          </div>
          ${active_assignments.length === 0
            ? `<div style="color:var(--text-muted); font-size:13.5px;">Tidak ada periode penataan aktif pada tanggal ${escapeHtml(selectedDate)}.</div>`
            : `<div style="display:flex; flex-direction:column; gap:10px; max-height:360px; overflow-y:auto;">
                ${active_assignments.map((a) => `
                  <div style="border:1px solid var(--border); border-radius:12px; padding:12px; background:var(--surface-alt);">
                    <div style="display:flex; justify-content:space-between; gap:8px; align-items:start;">
                      <div>
                        <span class="badge badge-info mono">${escapeHtml(a.code)}</span>
                        <div style="font-weight:700; margin-top:4px;">${escapeHtml(a.title)}</div>
                        <div style="font-size:12.5px; color:var(--text-muted);">${escapeHtml(a.location_name)}</div>
                      </div>
                      <span class="badge badge-success">r=${a.radius_meters}m</span>
                    </div>
                    <div style="margin-top:8px; font-size:12px; color:var(--text-muted); display:flex; gap:12px; flex-wrap:wrap;">
                      <span>Periode: <strong>${escapeHtml(a.start_date)}</strong> s.d. <strong>${escapeHtml(a.end_date)}</strong></span>
                      <span>Masuk: ${escapeHtml(a.check_in_start)}–${escapeHtml(a.check_in_end)}</span>
                      <span>Pulang: ${escapeHtml(a.check_out_start)}–${escapeHtml(a.check_out_end)}</span>
                    </div>
                  </div>
                `).join('')}
              </div>`
          }
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Log Presensi (${escapeHtml(selectedDate)})</h3>
          <span class="badge badge-neutral">${logs.length} Catatan</span>
        </div>
        ${renderLogsTableHtml(logs)}
      </div>
    `;

    root.querySelector('#dash-date').addEventListener('change', (e) => {
      selectedDate = e.target.value || todayStr;
      load();
    });

    renderOverviewMap(root.querySelector('#admin-overview-map'), {
      assignments: active_assignments,
      logs,
    });

    bindLogTableDetailButtons(root, logs, load);
  }

  await load();
}

function renderLogsTableHtml(logs) {
  if (!logs.length) {
    return `<div style="padding:22px; text-align:center; color:var(--text-muted);">Belum ada data presensi untuk filter ini.</div>`;
  }
  return `
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Foto</th>
            <th>Petugas</th>
            <th>Lokasi Penataan</th>
            <th>Waktu</th>
            <th>Jarak GPS</th>
            <th>Status</th>
            <th>Verifikasi</th>
            <th>Aksi</th>
          </tr>
        </thead>
        <tbody>
          ${logs.map((l) => `
            <tr>
              <td><img class="thumb-photo" src="${escapeHtml(l.photo_url)}" alt="Wajah" /></td>
              <td>
                <div style="font-weight:700;">${escapeHtml(l.employee_name)}</div>
                <div class="mono" style="font-size:11.5px; color:var(--text-muted);">${escapeHtml(l.employee_nip)}</div>
              </td>
              <td>
                <div style="font-weight:600;">${escapeHtml(l.location_name)}</div>
                <div style="font-size:11.5px; color:var(--text-muted);">${escapeHtml(l.assignment_code)}</div>
              </td>
              <td>
                <span class="badge ${l.type === 'masuk' ? 'badge-info' : 'badge-neutral'}">${escapeHtml(l.type.toUpperCase())}</span>
                <div class="mono" style="font-size:12px; margin-top:3px;">${escapeHtml(l.attendance_date)} ${escapeHtml(l.recorded_time)}</div>
              </td>
              <td>
                <div class="mono" style="font-weight:700;">${l.distance_meters} m</div>
                <div style="font-size:11.5px; color:var(--text-muted);">${l.within_radius ? 'Dalam radius' : 'Luar radius'}</div>
              </td>
              <td>
                ${statusBadge(l.status)}
                ${l.late_minutes > 0 ? `<div style="font-size:11.5px; color:var(--warning); margin-top:3px;">+${l.late_minutes} mnt</div>` : ''}
              </td>
              <td>${verificationBadge(l.verification_status)}</td>
              <td>
                <button class="btn btn-outline btn-sm btn-log-detail" data-id="${l.id}">Detail</button>
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    </div>
  `;
}

function bindLogTableDetailButtons(root, logs, onRefresh) {
  root.querySelectorAll('.btn-log-detail').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.id);
      const log = logs.find((x) => x.id === id);
      if (log) openLogDetailModal(log, onRefresh);
    });
  });
}

export async function renderAdminReports(root, todayStr) {
  const [assignData, empData] = await Promise.all([
    apiFetch('/api/admin/assignments'),
    apiFetch('/api/admin/employees'),
  ]);

  const firstDayOfMonth = `${todayStr.slice(0, 7)}-01`;
  const filters = {
    start_date: firstDayOfMonth,
    end_date: todayStr,
    assignment_id: '',
    employee_id: '',
    status: '',
    verification_status: '',
  };

  root.innerHTML = `
    <div class="card" style="margin-bottom:16px;">
      <div class="card-header">
        <div>
          <h2 class="card-title">Laporan & Rekap Presensi Luar Kantor</h2>
          <div style="font-size:12.5px; color:var(--text-muted);">Filter berdasarkan periode tanggal, lokasi penataan, petugas, atau status verifikasi.</div>
        </div>
        <button class="btn btn-primary btn-sm" id="btn-export-csv">Ekspor CSV (Excel)</button>
      </div>

      <div class="grid-3" style="gap:10px;">
        <div class="field" style="margin:0;">
          <label>Dari Tanggal</label>
          <input type="date" class="input" id="f-start" value="${escapeHtml(filters.start_date)}" />
        </div>
        <div class="field" style="margin:0;">
          <label>Sampai Tanggal</label>
          <input type="date" class="input" id="f-end" value="${escapeHtml(filters.end_date)}" />
        </div>
        <div class="field" style="margin:0;">
          <label>Lokasi / Periode Penataan</label>
          <select class="select" id="f-assign">
            <option value="">Semua Penugasan</option>
            ${assignData.assignments.map((a) => `<option value="${a.id}">${escapeHtml(a.code)} — ${escapeHtml(a.location_name)}</option>`).join('')}
          </select>
        </div>
        <div class="field" style="margin:0;">
          <label>Petugas</label>
          <select class="select" id="f-emp">
            <option value="">Semua Petugas</option>
            ${empData.employees.map((e) => `<option value="${e.id}">${escapeHtml(e.name)} (${escapeHtml(e.nip)})</option>`).join('')}
          </select>
        </div>
        <div class="field" style="margin:0;">
          <label>Status Ketepatan</label>
          <select class="select" id="f-status">
            <option value="">Semua Status</option>
            <option value="TEPAT_WAKTU">Tepat Waktu</option>
            <option value="TERLAMBAT">Terlambat</option>
            <option value="LUAR_RADIUS">Luar Radius</option>
          </select>
        </div>
        <div class="field" style="margin:0;">
          <label>Status Verifikasi</label>
          <select class="select" id="f-verif">
            <option value="">Semua Verifikasi</option>
            <option value="terverifikasi">Terverifikasi</option>
            <option value="perlu_tinjauan">Perlu Tinjauan</option>
            <option value="ditolak">Ditolak</option>
          </select>
        </div>
      </div>
      <div style="margin-top:12px;">
        <button class="btn btn-accent btn-sm" id="btn-apply-filter">Terapkan Filter</button>
      </div>
    </div>

    <div class="card" id="report-table-box">Memuat data...</div>
  `;

  function buildQuery() {
    const qs = new URLSearchParams();
    Object.entries(filters).forEach(([k, v]) => { if (v) qs.set(k, v); });
    return qs.toString();
  }

  async function fetchLogs() {
    const box = root.querySelector('#report-table-box');
    const data = await apiFetch(`/api/admin/attendance?${buildQuery()}`);
    box.innerHTML = `
      <div class="card-header">
        <h3 class="card-title">Hasil Rekap Presensi</h3>
        <span class="badge badge-info">${data.logs.length} Catatan</span>
      </div>
      ${renderLogsTableHtml(data.logs)}
    `;
    bindLogTableDetailButtons(box, data.logs, fetchLogs);
  }

  root.querySelector('#btn-apply-filter').addEventListener('click', () => {
    filters.start_date = root.querySelector('#f-start').value;
    filters.end_date = root.querySelector('#f-end').value;
    filters.assignment_id = root.querySelector('#f-assign').value;
    filters.employee_id = root.querySelector('#f-emp').value;
    filters.status = root.querySelector('#f-status').value;
    filters.verification_status = root.querySelector('#f-verif').value;
    fetchLogs();
  });

  root.querySelector('#btn-export-csv').addEventListener('click', async () => {
    try {
      const res = await fetch(`/api/admin/export?${buildQuery()}`, {
        headers: { Authorization: `Bearer ${getToken()}` },
      });
      if (!res.ok) throw new Error('Gagal mengunduh CSV.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `rekap-presensi-${todayStr}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('Laporan CSV berhasil diunduh.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  await fetchLogs();
}

export async function renderAdminAssignments(root, todayStr) {
  async function load() {
    const [assignData, empData] = await Promise.all([
      apiFetch('/api/admin/assignments'),
      apiFetch('/api/admin/employees'),
    ]);

    root.innerHTML = `
      <div class="card-header" style="margin-bottom:14px;">
        <div>
          <h2 style="margin:0; font-size:20px; font-weight:800;">Lokasi & Periode Penataan Luar Kantor</h2>
          <div style="font-size:13px; color:var(--text-muted);">Atur titik koordinat GPS, radius geofence, rentang tanggal periode, jam presensi, dan petugas yang ditugaskan.</div>
        </div>
        <button class="btn btn-primary" id="btn-new-assign">+ Tambah Lokasi & Periode</button>
      </div>

      <div class="grid-2">
        ${assignData.assignments.map((a) => {
          const p = a.period_status;
          const badgeCls = p.inDateRange && a.is_active ? 'badge-success' : p.phase === 'BELUM_MULAI' ? 'badge-info' : 'badge-neutral';
          return `
            <div class="card">
              <div style="display:flex; justify-content:space-between; gap:8px; align-items:start;">
                <div>
                  <span class="badge badge-info mono">${escapeHtml(a.code)}</span>
                  <span class="badge ${badgeCls}">${escapeHtml(p.phase)}</span>
                  <h3 style="margin:8px 0 4px; font-size:16px;">${escapeHtml(a.title)}</h3>
                  <div style="font-size:13px; font-weight:600; color:var(--primary);">${escapeHtml(a.location_name)}</div>
                  <div style="font-size:12px; color:var(--text-muted);">${escapeHtml(a.address)}</div>
                </div>
              </div>

              <div style="margin-top:12px; padding:10px; border-radius:10px; background:var(--surface-alt); font-size:12.5px; display:grid; gap:4px;">
                <div><strong>Periode:</strong> ${escapeHtml(a.start_date)} s.d. ${escapeHtml(a.end_date)}</div>
                <div><strong>Jam Masuk:</strong> ${escapeHtml(a.check_in_start)}–${escapeHtml(a.check_in_end)} WIB (Tepat waktu &le; ${escapeHtml(a.check_in_ontime)})</div>
                <div><strong>Jam Pulang:</strong> ${escapeHtml(a.check_out_start)}–${escapeHtml(a.check_out_end)} WIB</div>
                <div><strong>Titik GPS:</strong> <span class="mono">${a.latitude}, ${a.longitude}</span> • Radius <strong>${a.radius_meters} m</strong> (${a.strict_geofence ? 'Ketat' : 'Toleran'})</div>
                <div><strong>Petugas Ditugaskan:</strong> ${a.employee_ids.length} orang</div>
              </div>

              <div style="margin-top:12px; display:flex; gap:8px;">
                <button class="btn btn-outline btn-sm btn-edit-assign" data-id="${a.id}">Ubah</button>
                <button class="btn btn-danger btn-sm btn-del-assign" data-id="${a.id}">Hapus</button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;

    root.querySelector('#btn-new-assign').addEventListener('click', () => {
      openAssignmentModal(null, empData.employees, todayStr, load);
    });

    root.querySelectorAll('.btn-edit-assign').forEach((btn) => {
      btn.addEventListener('click', () => {
        const assign = assignData.assignments.find((x) => x.id === Number(btn.dataset.id));
        if (assign) openAssignmentModal(assign, empData.employees, todayStr, load);
      });
    });

    root.querySelectorAll('.btn-del-assign').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.id);
        const assign = assignData.assignments.find((x) => x.id === id);
        const ok = await confirmDialog({
          title: 'Hapus Lokasi & Periode Penataan',
          message: `Yakin ingin menghapus "${assign?.title || 'penugasan ini'}" (${assign?.code || id})? Seluruh log presensi pada penugasan ini juga akan ikut terhapus.`,
          confirmText: 'Ya, Hapus',
          cancelText: 'Batal',
          variant: 'danger',
        });
        if (!ok) return;
        try {
          await apiFetch(`/api/admin/assignments/${id}`, { method: 'DELETE' });
          showToast('Penugasan berhasil dihapus.', 'success');
          load();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    });
  }

  await load();
}

function openAssignmentModal(assign, employees, todayStr, onSaved) {
  const isEdit = Boolean(assign);
  const data = assign || {
    code: `PNT-${todayStr.slice(2, 4)}-${Math.floor(100 + Math.random() * 899)}`,
    title: '',
    location_name: '',
    address: '',
    description: '',
    latitude: -6.902481,
    longitude: 107.61881,
    radius_meters: 150,
    start_date: todayStr,
    end_date: todayStr,
    check_in_start: '07:00',
    check_in_ontime: '08:30',
    check_in_end: '11:00',
    check_out_start: '15:00',
    check_out_end: '21:00',
    strict_geofence: true,
    is_active: true,
    employee_ids: employees.filter((e) => e.role === 'petugas').map((e) => e.id),
  };

  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-card">
      <div class="card-header">
        <h3 class="card-title">${isEdit ? 'Edit Lokasi & Periode Penataan' : 'Tambah Lokasi & Periode Penataan'}</h3>
        <button class="btn btn-outline btn-sm" id="close-assign-modal">Tutup</button>
      </div>

      <form id="assign-form">
        <div class="grid-2">
          <div class="field">
            <label>Kode Penugasan</label>
            <input class="input mono" name="code" value="${escapeHtml(data.code)}" required />
          </div>
          <div class="field">
            <label>Nama Lokasi / Posko</label>
            <input class="input" name="location_name" value="${escapeHtml(data.location_name)}" placeholder="Contoh: Kantor Kec. Coblong" required />
          </div>
        </div>

        <div class="field">
          <label>Judul Kegiatan Penataan</label>
          <input class="input" name="title" value="${escapeHtml(data.title)}" placeholder="Contoh: Penataan Arsip Lapangan Zona Utara" required />
        </div>

        <div class="field">
          <label>Alamat Lengkap</label>
          <input class="input" name="address" value="${escapeHtml(data.address)}" placeholder="Jl. ..." />
        </div>

        <div class="card" style="padding:12px; background:var(--surface-alt); margin-bottom:13px;">
          <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:8px;">
            <strong style="font-size:13px;">Pilih Titik Lokasi GPS (Klik pada peta atau isi manual)</strong>
            <button type="button" class="btn btn-outline btn-sm" id="btn-use-my-gps">Ambil GPS Saya</button>
          </div>
          <div id="picker-map" class="map-box" style="height:230px; margin-bottom:10px;"></div>
          <div class="grid-3">
            <div class="field" style="margin:0;">
              <label>Latitude</label>
              <input class="input mono" type="number" step="any" name="latitude" id="inp-lat" value="${data.latitude}" required />
            </div>
            <div class="field" style="margin:0;">
              <label>Longitude</label>
              <input class="input mono" type="number" step="any" name="longitude" id="inp-lon" value="${data.longitude}" required />
            </div>
            <div class="field" style="margin:0;">
              <label>Radius Geofence (meter)</label>
              <input class="input mono" type="number" min="10" max="50000" name="radius_meters" id="inp-rad" value="${data.radius_meters}" required />
            </div>
          </div>
        </div>

        <div class="grid-2">
          <div class="field">
            <label>Periode Mulai</label>
            <input class="input" type="date" name="start_date" value="${escapeHtml(data.start_date)}" required />
          </div>
          <div class="field">
            <label>Periode Selesai</label>
            <input class="input" type="date" name="end_date" value="${escapeHtml(data.end_date)}" required />
          </div>
        </div>

        <div class="grid-3">
          <div class="field">
            <label>Jam Masuk Buka</label>
            <input class="input" type="time" name="check_in_start" value="${escapeHtml(data.check_in_start)}" required />
          </div>
          <div class="field">
            <label>Batas Tepat Waktu</label>
            <input class="input" type="time" name="check_in_ontime" value="${escapeHtml(data.check_in_ontime)}" required />
          </div>
          <div class="field">
            <label>Jam Masuk Tutup</label>
            <input class="input" type="time" name="check_in_end" value="${escapeHtml(data.check_in_end)}" required />
          </div>
        </div>

        <div class="grid-2">
          <div class="field">
            <label>Jam Pulang Buka</label>
            <input class="input" type="time" name="check_out_start" value="${escapeHtml(data.check_out_start)}" required />
          </div>
          <div class="field">
            <label>Jam Pulang Tutup</label>
            <input class="input" type="time" name="check_out_end" value="${escapeHtml(data.check_out_end)}" required />
          </div>
        </div>

        <div style="display:flex; gap:18px; flex-wrap:wrap; margin-bottom:13px;">
          <label style="display:flex; align-items:center; gap:7px; font-size:13px; font-weight:600;">
            <input type="checkbox" name="strict_geofence" ${data.strict_geofence ? 'checked' : ''} />
            Blokir presensi jika di luar radius (Geofence Ketat)
          </label>
          <label style="display:flex; align-items:center; gap:7px; font-size:13px; font-weight:600;">
            <input type="checkbox" name="is_active" ${data.is_active ? 'checked' : ''} />
            Status Penugasan Aktif
          </label>
        </div>

        <div class="field">
          <label>Petugas yang Ditugaskan</label>
          <div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(210px, 1fr)); gap:6px; border:1px solid var(--border); border-radius:10px; padding:10px; max-height:150px; overflow-y:auto;">
            ${employees.map((e) => `
              <label style="display:flex; align-items:center; gap:6px; font-size:12.5px; font-weight:500;">
                <input type="checkbox" class="emp-check" value="${e.id}" ${data.employee_ids.includes(e.id) ? 'checked' : ''} />
                ${escapeHtml(e.name)} (${escapeHtml(e.role)})
              </label>
            `).join('')}
          </div>
        </div>

        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn btn-outline" id="cancel-assign-modal">Batal</button>
          <button type="submit" class="btn btn-primary">Simpan Penugasan</button>
        </div>
      </form>
    </div>
  `;

  document.body.appendChild(backdrop);
  const mapEl = backdrop.querySelector('#picker-map');
  const latInp = backdrop.querySelector('#inp-lat');
  const lonInp = backdrop.querySelector('#inp-lon');
  const radInp = backdrop.querySelector('#inp-rad');

  function refreshPickerMap() {
    renderGeofenceMap(mapEl, {
      targetLat: Number(latInp.value || -6.902481),
      targetLon: Number(lonInp.value || 107.61881),
      radiusMeters: Number(radInp.value || 100),
      targetLabel: 'Titik Penataan',
      interactivePick: true,
      onPick: (lat, lon) => {
        latInp.value = lat;
        lonInp.value = lon;
        refreshPickerMap();
      },
    });
  }

  refreshPickerMap();
  latInp.addEventListener('change', refreshPickerMap);
  lonInp.addEventListener('change', refreshPickerMap);
  radInp.addEventListener('change', refreshPickerMap);

  backdrop.querySelector('#btn-use-my-gps').addEventListener('click', () => {
    if (!navigator.geolocation) {
      showToast('Geolocation tidak didukung browser ini.', 'error');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        latInp.value = pos.coords.latitude.toFixed(6);
        lonInp.value = pos.coords.longitude.toFixed(6);
        refreshPickerMap();
        showToast('Koordinat GPS saat ini berhasil diambil.', 'success');
      },
      (err) => showToast(`Gagal mengambil GPS: ${err.message}`, 'error'),
      { enableHighAccuracy: true, timeout: 8000 }
    );
  });

  const close = () => {
    destroyMap(mapEl);
    backdrop.remove();
  };
  backdrop.querySelector('#close-assign-modal').addEventListener('click', close);
  backdrop.querySelector('#cancel-assign-modal').addEventListener('click', close);

  backdrop.querySelector('#assign-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const employee_ids = [...backdrop.querySelectorAll('.emp-check:checked')].map((c) => Number(c.value));
    const payload = {
      code: fd.get('code'),
      title: fd.get('title'),
      location_name: fd.get('location_name'),
      address: fd.get('address'),
      latitude: Number(fd.get('latitude')),
      longitude: Number(fd.get('longitude')),
      radius_meters: Number(fd.get('radius_meters')),
      start_date: fd.get('start_date'),
      end_date: fd.get('end_date'),
      check_in_start: fd.get('check_in_start'),
      check_in_ontime: fd.get('check_in_ontime'),
      check_in_end: fd.get('check_in_end'),
      check_out_start: fd.get('check_out_start'),
      check_out_end: fd.get('check_out_end'),
      strict_geofence: Boolean(fd.get('strict_geofence')),
      is_active: Boolean(fd.get('is_active')),
      employee_ids,
    };

    try {
      if (isEdit) {
        await apiFetch(`/api/admin/assignments/${assign.id}`, { method: 'PUT', body: payload });
        showToast('Lokasi & periode penataan diperbarui.', 'success');
      } else {
        await apiFetch('/api/admin/assignments', { method: 'POST', body: payload });
        showToast('Lokasi & periode penataan ditambahkan.', 'success');
      }
      close();
      onSaved();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

export async function renderAdminEmployees(root, currentUserId = null) {
  let searchQuery = '';

  async function load() {
    const data = await apiFetch('/api/admin/employees');
    const allEmployees = data.employees || [];

    root.innerHTML = `
      <div class="card-header" style="margin-bottom:14px; flex-wrap:wrap;">
        <div>
          <h2 style="margin:0; font-size:20px; font-weight:800;">Data Petugas & Koordinator</h2>
          <div style="font-size:13px; color:var(--text-muted);">Kelola akun petugas lapangan, foto referensi wajah, atau impor massal via CSV.</div>
        </div>
        <div style="display:flex; gap:8px; flex-wrap:wrap;">
          <button class="btn btn-outline" id="btn-import-emp-csv">Import CSV</button>
          <button class="btn btn-primary" id="btn-new-emp">+ Tambah Petugas</button>
        </div>
      </div>

      <div class="card">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-bottom:14px;">
          <div style="display:flex; gap:8px; flex:1; min-width:240px; max-width:440px;">
            <input
              type="search"
              class="input"
              id="emp-search-input"
              value="${escapeHtml(searchQuery)}"
              placeholder="Cari nama petugas, NIP, jabatan, atau unit..."
            />
            <button type="button" class="btn btn-outline btn-sm ${searchQuery ? '' : 'hidden'}" id="btn-clear-emp-search">Reset</button>
          </div>
          <span class="badge badge-info" id="emp-count-badge">${allEmployees.length} Petugas</span>
        </div>

        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Foto Ref</th>
                <th>NIP / ID</th>
                <th>Nama & Jabatan</th>
                <th>Unit</th>
                <th>Peran</th>
                <th>Status</th>
                <th>Aksi</th>
              </tr>
            </thead>
            <tbody id="emp-table-body"></tbody>
          </table>
        </div>
      </div>
    `;

    const tbody = root.querySelector('#emp-table-body');
    const searchInput = root.querySelector('#emp-search-input');
    const clearBtn = root.querySelector('#btn-clear-emp-search');
    const countBadge = root.querySelector('#emp-count-badge');

    function renderRows() {
      const q = searchQuery.trim().toLowerCase();
      const filtered = q
        ? allEmployees.filter((e) =>
            [e.name, e.nip, e.position, e.unit].some((f) => String(f || '').toLowerCase().includes(q))
          )
        : allEmployees;

      countBadge.textContent = q
        ? `${filtered.length} dari ${allEmployees.length} Petugas`
        : `${allEmployees.length} Petugas`;
      clearBtn.classList.toggle('hidden', !q);

      if (filtered.length === 0) {
        tbody.innerHTML = `
          <tr>
            <td colspan="7" style="text-align:center; padding:24px; color:var(--text-muted);">
              Tidak ditemukan petugas yang cocok dengan pencarian "<strong>${escapeHtml(searchQuery)}</strong>".
            </td>
          </tr>
        `;
        return;
      }

      tbody.innerHTML = filtered.map((e) => `
        <tr>
          <td>
            ${e.ref_photo_url
              ? `<img class="thumb-photo" src="${escapeHtml(e.ref_photo_url)}" alt="${escapeHtml(e.name)}" />`
              : `<div class="thumb-photo" style="display:grid;place-items:center;color:#fff;font-weight:700;">${escapeHtml(e.name.slice(0, 2).toUpperCase())}</div>`
            }
          </td>
          <td class="mono">${escapeHtml(e.nip)}</td>
          <td>
            <div style="font-weight:700;">${escapeHtml(e.name)}</div>
            <div style="font-size:12px; color:var(--text-muted);">${escapeHtml(e.position)}</div>
          </td>
          <td>${escapeHtml(e.unit)}</td>
          <td><span class="badge ${e.role === 'admin' ? 'badge-info' : 'badge-neutral'}">${escapeHtml(e.role)}</span></td>
          <td><span class="badge ${e.is_active ? 'badge-success' : 'badge-danger'}">${e.is_active ? 'Aktif' : 'Nonaktif'}</span></td>
          <td>
            <div style="display:flex; gap:6px; flex-wrap:wrap;">
              <button class="btn btn-outline btn-sm btn-edit-emp" data-id="${e.id}">Edit</button>
              <button class="btn btn-danger btn-sm btn-del-emp" data-id="${e.id}" ${e.id === currentUserId ? 'disabled title="Tidak dapat menghapus akun yang sedang aktif"' : ''}>Hapus</button>
            </div>
          </td>
        </tr>
      `).join('');

      tbody.querySelectorAll('.btn-edit-emp').forEach((btn) => {
        btn.addEventListener('click', () => {
          const emp = allEmployees.find((x) => x.id === Number(btn.dataset.id));
          if (emp) openEmployeeModal(emp, load);
        });
      });

      tbody.querySelectorAll('.btn-del-emp').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = Number(btn.dataset.id);
          const emp = allEmployees.find((x) => x.id === id);
          const ok = await confirmDialog({
            title: 'Hapus Data Petugas',
            message: `Yakin ingin menghapus akun "${emp?.name || 'petugas'}" (NIP: ${emp?.nip || id})? Seluruh riwayat presensinya juga akan ikut terhapus.`,
            confirmText: 'Ya, Hapus',
            cancelText: 'Batal',
            variant: 'danger',
          });
          if (!ok) return;
          try {
            await apiFetch(`/api/admin/employees/${id}`, { method: 'DELETE' });
            showToast('Data petugas berhasil dihapus.', 'success');
            load();
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      });
    }

    searchInput.addEventListener('input', (e) => {
      searchQuery = e.target.value;
      renderRows();
    });

    clearBtn.addEventListener('click', () => {
      searchQuery = '';
      searchInput.value = '';
      renderRows();
      searchInput.focus();
    });

    root.querySelector('#btn-new-emp').addEventListener('click', () => openEmployeeModal(null, load));
    root.querySelector('#btn-import-emp-csv').addEventListener('click', () => openEmployeeImportModal(load));

    renderRows();
  }

  await load();
}

function openEmployeeImportModal(onImported) {
  let csvText = '';
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-card" style="max-width:600px;">
      <div class="card-header">
        <div>
          <h3 class="card-title">Import Data Petugas (CSV)</h3>
          <div style="font-size:12.5px; color:var(--text-muted); margin-top:2px;">
            Mendukung pemisah koma (<code>,</code>) maupun titik koma (<code>;</code>) dari Excel.
          </div>
        </div>
        <button class="btn btn-outline btn-sm" id="close-import-modal">Tutup</button>
      </div>

      <div class="alert-box alert-info" style="font-weight:500;">
        Kolom wajib: <span class="mono">nip, name, position, unit</span>.
        Kolom opsional: <span class="mono">phone, role, pin, is_active</span> (default PIN: <span class="mono">123456</span>, role: <span class="mono">petugas</span>).
      </div>

      <div style="margin-bottom:14px;">
        <button type="button" class="btn btn-outline btn-sm" id="btn-download-emp-template">
          Unduh Template CSV
        </button>
      </div>

      <form id="import-csv-form">
        <div class="field">
          <label>Pilih File CSV (.csv)</label>
          <input class="input" type="file" accept=".csv,text/csv" id="csv-file-input" />
        </div>

        <div class="field">
          <label>Atau Tempel Isi CSV / Pratinjau</label>
          <textarea class="textarea mono" id="csv-text-area" rows="5" style="font-size:12px;" placeholder="nip,name,position,unit,phone,role,pin,is_active&#10;19960110005,Dewi Lestari,Petugas Lapangan,Tim Zona A,081234567805,petugas,123456,1"></textarea>
        </div>

        <div class="field">
          <label>Jika NIP Sudah Terdaftar</label>
          <select class="select" id="csv-import-mode">
            <option value="skip">Lewati baris yang NIP-nya sudah ada</option>
            <option value="upsert">Perbarui data petugas jika NIP sudah ada</option>
          </select>
        </div>

        <div id="import-result-box" class="hidden" style="margin-bottom:14px;"></div>

        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn btn-outline" id="cancel-import-modal">Tutup</button>
          <button type="submit" class="btn btn-primary" id="btn-submit-import">Proses Import CSV</button>
        </div>
      </form>
    </div>
  `;
  document.body.appendChild(backdrop);

  const fileInput = backdrop.querySelector('#csv-file-input');
  const textArea = backdrop.querySelector('#csv-text-area');
  const resultBox = backdrop.querySelector('#import-result-box');
  const submitBtn = backdrop.querySelector('#btn-submit-import');

  fileInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      showToast('Ukuran file CSV maksimal 2 MB.', 'error');
      fileInput.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      csvText = String(reader.result || '');
      textArea.value = csvText;
    };
    reader.readAsText(file, 'UTF-8');
  });

  backdrop.querySelector('#btn-download-emp-template').addEventListener('click', async () => {
    try {
      const res = await fetch('/api/admin/employees/template', {
        headers: { Authorization: `Bearer ${getToken()}` },
      });
      if (!res.ok) throw new Error('Gagal mengunduh template CSV.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'template-import-petugas.csv';
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  const close = () => backdrop.remove();
  backdrop.querySelector('#close-import-modal').addEventListener('click', close);
  backdrop.querySelector('#cancel-import-modal').addEventListener('click', close);

  backdrop.querySelector('#import-csv-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const rawCsv = textArea.value.trim();
    if (!rawCsv) {
      showToast('Pilih file CSV atau isi data CSV terlebih dahulu.', 'error');
      return;
    }

    submitBtn.disabled = true;
    submitBtn.textContent = 'Mengimpor...';
    resultBox.className = 'hidden';

    try {
      const mode = backdrop.querySelector('#csv-import-mode').value;
      const res = await apiFetch('/api/admin/employees/import', {
        method: 'POST',
        body: { csv_text: rawCsv, mode },
      });

      const hasErrors = res.errors && res.errors.length > 0;
      resultBox.className = `alert-box ${hasErrors ? 'alert-warning' : 'alert-success'}`;
      resultBox.innerHTML = `
        <div><strong>${escapeHtml(res.message)}</strong></div>
        ${hasErrors ? `
          <ul style="margin:8px 0 0; padding-left:18px; font-weight:500; font-size:12.5px;">
            ${res.errors.slice(0, 10).map((er) => `<li>Baris ${er.row} (NIP: ${escapeHtml(er.nip)}): ${escapeHtml(er.reason)}</li>`).join('')}
            ${res.errors.length > 10 ? `<li>...dan ${res.errors.length - 10} baris error lainnya.</li>` : ''}
          </ul>
        ` : ''}
      `;

      showToast(res.message, hasErrors ? 'info' : 'success');
      if (res.inserted > 0 || res.updated > 0) {
        onImported();
      }
    } catch (err) {
      resultBox.className = 'alert-box alert-danger';
      resultBox.textContent = err.message;
      showToast(err.message, 'error');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Proses Import CSV';
    }
  });
}

function openEmployeeModal(emp, onSaved) {
  const isEdit = Boolean(emp);
  const data = emp || {
    nip: '',
    name: '',
    position: 'Petugas Penataan Lapangan',
    unit: 'Tim Penataan Zona A',
    phone: '',
    role: 'petugas',
    is_active: true,
  };

  let uploadedRefBase64 = '';
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-card" style="max-width:520px;">
      <div class="card-header">
        <h3 class="card-title">${isEdit ? 'Edit Data Petugas' : 'Tambah Petugas Baru'}</h3>
        <button class="btn btn-outline btn-sm" id="close-emp-modal">Tutup</button>
      </div>
      <form id="emp-form">
        <div class="grid-2">
          <div class="field">
            <label>NIP / ID Pegawai</label>
            <input class="input mono" name="nip" value="${escapeHtml(data.nip)}" ${isEdit ? 'readonly' : 'required'} />
          </div>
          <div class="field">
            <label>${isEdit ? 'PIN Baru (kosongkan jika tetap)' : 'PIN Login (min. 4 digit)'}</label>
            <input class="input mono" type="password" name="pin" placeholder="${isEdit ? '••••••' : '123456'}" ${isEdit ? '' : 'required'} />
          </div>
        </div>
        <div class="field">
          <label>Nama Lengkap</label>
          <input class="input" name="name" value="${escapeHtml(data.name)}" required />
        </div>
        <div class="grid-2">
          <div class="field">
            <label>Jabatan</label>
            <input class="input" name="position" value="${escapeHtml(data.position)}" required />
          </div>
          <div class="field">
            <label>Unit / Tim</label>
            <input class="input" name="unit" value="${escapeHtml(data.unit)}" required />
          </div>
        </div>
        <div class="grid-2">
          <div class="field">
            <label>Peran</label>
            <select class="select" name="role">
              <option value="petugas" ${data.role === 'petugas' ? 'selected' : ''}>Petugas Lapangan</option>
              <option value="admin" ${data.role === 'admin' ? 'selected' : ''}>Koordinator / Admin</option>
            </select>
          </div>
          <div class="field">
            <label>No. HP</label>
            <input class="input" name="phone" value="${escapeHtml(data.phone || '')}" />
          </div>
        </div>
        <div class="field">
          <label>Unggah Foto Referensi Wajah (Opsional, JPEG/PNG)</label>
          <input class="input" type="file" accept="image/jpeg,image/png,image/webp" id="emp-photo-file" />
        </div>
        <label style="display:flex; align-items:center; gap:8px; font-size:13px; font-weight:600; margin-bottom:14px;">
          <input type="checkbox" name="is_active" ${data.is_active ? 'checked' : ''} />
          Akun Aktif
        </label>
        <div style="display:flex; justify-content:flex-end; gap:8px;">
          <button type="button" class="btn btn-outline" id="cancel-emp-modal">Batal</button>
          <button type="submit" class="btn btn-primary">Simpan</button>
        </div>
      </form>
    </div>
  `;
  document.body.appendChild(backdrop);

  backdrop.querySelector('#emp-photo-file').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => { uploadedRefBase64 = String(reader.result || ''); };
    reader.readAsDataURL(file);
  });

  const close = () => backdrop.remove();
  backdrop.querySelector('#close-emp-modal').addEventListener('click', close);
  backdrop.querySelector('#cancel-emp-modal').addEventListener('click', close);

  backdrop.querySelector('#emp-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const payload = {
      nip: fd.get('nip'),
      pin: fd.get('pin'),
      name: fd.get('name'),
      position: fd.get('position'),
      unit: fd.get('unit'),
      role: fd.get('role'),
      phone: fd.get('phone'),
      is_active: Boolean(fd.get('is_active')),
      ...(uploadedRefBase64 ? { ref_photo_base64: uploadedRefBase64 } : {}),
    };
    try {
      if (isEdit) {
        await apiFetch(`/api/admin/employees/${emp.id}`, { method: 'PUT', body: payload });
        showToast('Data petugas diperbarui.', 'success');
      } else {
        await apiFetch('/api/admin/employees', { method: 'POST', body: payload });
        showToast('Petugas baru ditambahkan.', 'success');
      }
      close();
      onSaved();
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}
