import {
  calculateDistanceMeters,
  createLoginRateLimiter,
  DUMMY_SECRET_HASH,
  evaluatePeriodStatus,
  getJakartaDateTime,
  hashSecret,
  parseCsv,
  saveBase64Image,
  signToken,
  toCsv,
  verifySecret,
  verifyToken,
} from './utils.js';

function sanitizeUser(row) {
  if (!row) return null;
  const { pin_hash, ...rest } = row;
  return {
    ...rest,
    is_active: Boolean(rest.is_active),
    ref_photo_url: rest.ref_photo ? `/uploads/${rest.ref_photo}` : '',
  };
}

function enrichLog(row) {
  return {
    ...row,
    photo_url: row.photo_file ? `/uploads/${row.photo_file}` : '',
    ref_photo_url: row.employee_ref_photo ? `/uploads/${row.employee_ref_photo}` : '',
    within_radius: Boolean(row.within_radius),
    is_simulated: Boolean(row.is_simulated),
    face_detected: Boolean(row.face_detected),
  };
}

function isDuplicateError(err) {
  return err?.code === 'ER_DUP_ENTRY' || String(err?.message || '').includes('UNIQUE') || String(err?.message || '').includes('Duplicate');
}

function validateAssignmentPayload(body) {
  const required = ['title', 'location_name', 'latitude', 'longitude', 'radius_meters', 'start_date', 'end_date'];
  for (const field of required) {
    if (body[field] === undefined || body[field] === null || body[field] === '') {
      return `Field "${field}" wajib diisi.`;
    }
  }
  const lat = Number(body.latitude);
  const lon = Number(body.longitude);
  const radius = Number(body.radius_meters);
  if (Number.isNaN(lat) || lat < -90 || lat > 90) return 'Latitude tidak valid (-90 s.d. 90).';
  if (Number.isNaN(lon) || lon < -180 || lon > 180) return 'Longitude tidak valid (-180 s.d. 180).';
  if (Number.isNaN(radius) || radius < 10 || radius > 50000) return 'Radius harus antara 10 hingga 50.000 meter.';
  if (body.start_date > body.end_date) return 'Tanggal mulai tidak boleh melebihi tanggal selesai.';
  return null;
}

export function createRouter({ db, uploadsDir, rateLimitOptions }) {
  const loginLimiter = createLoginRateLimiter(rateLimitOptions);

  async function authenticate(req) {
    const auth = req.headers.authorization || '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    const payload = verifyToken(token);
    if (!payload) return null;
    const user = await db.queryOne('SELECT * FROM employees WHERE id = ? AND is_active = 1', [payload.sub]);
    return user ? sanitizeUser(user) : null;
  }

  return async function handleApi(req, res, url, readJsonBody) {
    const method = req.method;
    const pathname = url.pathname;

    // Health check (verifies DB connectivity for Docker HEALTHCHECK)
    if (method === 'GET' && pathname === '/api/health') {
      await db.queryOne('SELECT 1 AS ok');
      const { isoLike } = getJakartaDateTime();
      return res.json(200, { ok: true, db: 'mysql', server_time: isoLike });
    }

    // Auth: Login with rate-limiting and timing-safe uniform errors
    if (method === 'POST' && pathname === '/api/auth/login') {
      const body = await readJsonBody();
      const nip = String(body.nip || '').trim();
      const pin = String(body.pin || '').trim();
      if (!nip || !pin) {
        return res.json(400, { error: 'NIP / ID Pegawai dan PIN keamanan wajib diisi.' });
      }
      if (nip.length > 50 || pin.length > 64) {
        return res.json(400, { error: 'Panjang NIP atau PIN melebihi batas yang diizinkan.' });
      }

      const clientIp = req.socket?.remoteAddress || 'unknown';
      const limiterKey = `${clientIp}:${nip}`;
      const limitCheck = loginLimiter.check(limiterKey);
      if (!limitCheck.allowed) {
        const mins = Math.ceil(limitCheck.retryAfterSeconds / 60);
        res.setHeader('Retry-After', String(limitCheck.retryAfterSeconds));
        return res.json(429, {
          error: `Terlalu banyak percobaan login gagal. Akun dikunci sementara selama ${mins} menit (${limitCheck.retryAfterSeconds} detik).`,
          retry_after_seconds: limitCheck.retryAfterSeconds,
        });
      }

      const user = await db.queryOne('SELECT * FROM employees WHERE nip = ?', [nip]);
      const validPin = verifySecret(pin, user ? user.pin_hash : DUMMY_SECRET_HASH);

      if (!user || !user.is_active || !validPin) {
        const fail = loginLimiter.recordFailure(limiterKey);
        if (fail.locked) {
          const mins = Math.ceil(fail.retryAfterSeconds / 60);
          res.setHeader('Retry-After', String(fail.retryAfterSeconds));
          return res.json(429, {
            error: `Terlalu banyak percobaan login gagal. Coba lagi dalam ${mins} menit (${fail.retryAfterSeconds} detik).`,
            retry_after_seconds: fail.retryAfterSeconds,
          });
        }
        return res.json(401, {
          error: 'NIP / ID Pegawai atau PIN keamanan tidak sesuai.',
          remaining_attempts: fail.remainingAttempts,
        });
      }

      loginLimiter.reset(limiterKey);
      const token = signToken({ sub: user.id, role: user.role });
      return res.json(200, { token, user: sanitizeUser(user) });
    }

    // Auth required below
    const user = await authenticate(req);
    if (!user) {
      return res.json(401, { error: 'Sesi berakhir atau tidak terautentikasi. Silakan login kembali.' });
    }

    if (method === 'GET' && pathname === '/api/auth/me') {
      return res.json(200, { user });
    }

    // Get assignments for logged-in user
    if (method === 'GET' && pathname === '/api/assignments/my') {
      const now = new Date();
      const { dateStr } = getJakartaDateTime(now);
      const rows = await db.queryAll(`
        SELECT a.*
        FROM assignments a
        INNER JOIN assignment_employees ae ON ae.assignment_id = a.id
        WHERE ae.employee_id = ?
        ORDER BY a.is_active DESC, a.start_date ASC, a.id DESC
      `, [user.id]);

      const enriched = await Promise.all(rows.map(async (a) => {
        const logs = await db.queryAll(`
          SELECT * FROM attendance_logs
          WHERE employee_id = ? AND assignment_id = ? AND attendance_date = ?
        `, [user.id, a.id, dateStr]);
        const masuk = logs.find((l) => l.type === 'masuk') || null;
        const pulang = logs.find((l) => l.type === 'pulang') || null;
        return {
          ...a,
          strict_geofence: Boolean(a.strict_geofence),
          is_active: Boolean(a.is_active),
          period_status: evaluatePeriodStatus(a, now),
          today_logs: {
            masuk: masuk ? enrichLog(masuk) : null,
            pulang: pulang ? enrichLog(pulang) : null,
          },
        };
      }));

      return res.json(200, {
        server_time: getJakartaDateTime(now),
        assignments: enriched,
      });
    }

    // Submit attendance check-in or check-out
    if (method === 'POST' && pathname === '/api/attendance/check') {
      const body = await readJsonBody();
      const assignmentId = Number(body.assignment_id);
      const type = body.type;
      const lat = Number(body.latitude);
      const lon = Number(body.longitude);
      const accuracy = Number(body.accuracy || 0);
      const isSimulated = body.is_simulated ? 1 : 0;
      const faceDetected = body.face_detected === false ? 0 : 1;
      const faceScore = Math.max(0, Math.min(100, Math.round(Number(body.face_score ?? 85))));
      const notes = String(body.notes || '').trim().slice(0, 300);
      const deviceInfo = String(body.device_info || req.headers['user-agent'] || '').slice(0, 160);

      if (!assignmentId || !['masuk', 'pulang'].includes(type)) {
        return res.json(400, { error: 'Penugasan dan jenis presensi (masuk/pulang) wajib valid.' });
      }
      if (Number.isNaN(lat) || Number.isNaN(lon)) {
        return res.json(400, { error: 'Koordinat lokasi GPS tidak valid.' });
      }

      const assignment = await db.queryOne('SELECT * FROM assignments WHERE id = ?', [assignmentId]);
      if (!assignment) {
        return res.json(404, { error: 'Data lokasi penataan tidak ditemukan.' });
      }

      const assigned = await db.queryOne(
        'SELECT 1 AS ok FROM assignment_employees WHERE assignment_id = ? AND employee_id = ?',
        [assignmentId, user.id]
      );
      if (!assigned && user.role !== 'admin') {
        return res.json(403, { error: 'Anda tidak terdaftar pada penugasan lokasi ini.' });
      }

      const now = new Date();
      const { dateStr, timeStr, isoLike } = getJakartaDateTime(now);
      const periodStatus = evaluatePeriodStatus(assignment, now);

      if (!periodStatus.inDateRange || !assignment.is_active) {
        return res.json(400, { error: periodStatus.message });
      }
      if (type === 'masuk' && !periodStatus.canCheckIn) {
        return res.json(400, {
          error: `Presensi masuk hanya dibuka pukul ${assignment.check_in_start}–${assignment.check_in_end} WIB.`,
        });
      }
      if (type === 'pulang' && !periodStatus.canCheckOut) {
        return res.json(400, {
          error: `Presensi pulang hanya dibuka pukul ${assignment.check_out_start}–${assignment.check_out_end} WIB.`,
        });
      }

      const existing = await db.queryOne(`
        SELECT id FROM attendance_logs
        WHERE employee_id = ? AND assignment_id = ? AND attendance_date = ? AND type = ?
      `, [user.id, assignmentId, dateStr, type]);
      if (existing) {
        return res.json(409, {
          error: `Anda sudah melakukan presensi ${type} hari ini untuk penugasan ini.`,
        });
      }

      const distanceMeters = calculateDistanceMeters(lat, lon, assignment.latitude, assignment.longitude);
      const withinRadius = distanceMeters <= assignment.radius_meters ? 1 : 0;

      if (!withinRadius && assignment.strict_geofence) {
        return res.json(400, {
          error: `Di luar radius lokasi penataan (${distanceMeters} m dari titik, batas maksimal ${assignment.radius_meters} m).`,
          distance_meters: distanceMeters,
          radius_meters: assignment.radius_meters,
        });
      }

      let photoFile;
      try {
        photoFile = saveBase64Image(body.photo_base64, uploadsDir, `presensi-${user.nip}-${type}`);
      } catch (err) {
        return res.json(400, { error: err.message });
      }

      const lateMinutes = type === 'masuk' ? periodStatus.lateMinutes : 0;
      let status = 'TEPAT_WAKTU';
      if (!withinRadius) {
        status = 'LUAR_RADIUS';
      } else if (lateMinutes > 0) {
        status = 'TERLAMBAT';
      }

      const verificationStatus = (!withinRadius || isSimulated || !faceDetected)
        ? 'perlu_tinjauan'
        : 'terverifikasi';

      const result = await db.execute(`
        INSERT INTO attendance_logs (
          employee_id, assignment_id, attendance_date, type,
          recorded_at, recorded_time, latitude, longitude, accuracy_meters,
          distance_meters, within_radius, is_simulated, photo_file,
          face_detected, face_score, late_minutes, status, verification_status,
          notes, device_info, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `, [
        user.id, assignmentId, dateStr, type,
        isoLike, timeStr, lat, lon, accuracy,
        distanceMeters, withinRadius, isSimulated, photoFile,
        faceDetected, faceScore, lateMinutes, status, verificationStatus,
        notes, deviceInfo, isoLike,
      ]);

      const created = await db.queryOne(`
        SELECT l.*, a.title AS assignment_title, a.location_name, a.code AS assignment_code
        FROM attendance_logs l
        INNER JOIN assignments a ON a.id = l.assignment_id
        WHERE l.id = ?
      `, [result.insertId]);

      return res.json(201, {
        message: `Presensi ${type} berhasil dicatat.`,
        log: enrichLog(created),
      });
    }

    // User's own attendance history
    if (method === 'GET' && pathname === '/api/attendance/history') {
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') || 50)));
      const rows = await db.queryAll(`
        SELECT l.*, a.title AS assignment_title, a.location_name, a.code AS assignment_code,
               a.latitude AS target_lat, a.longitude AS target_lon, a.radius_meters
        FROM attendance_logs l
        INNER JOIN assignments a ON a.id = l.assignment_id
        WHERE l.employee_id = ?
        ORDER BY l.attendance_date DESC, l.recorded_time DESC, l.id DESC
        LIMIT ?
      `, [user.id, limit]);

      return res.json(200, { logs: rows.map(enrichLog) });
    }

    // ---------------- ADMIN ROUTES ----------------
    if (pathname.startsWith('/api/admin')) {
      if (user.role !== 'admin') {
        return res.json(403, { error: 'Akses khusus Koordinator / Admin.' });
      }

      // Admin Dashboard summary
      if (method === 'GET' && pathname === '/api/admin/dashboard') {
        const now = new Date();
        const { dateStr: today } = getJakartaDateTime(now);
        const dateFilter = url.searchParams.get('date') || today;

        const activeAssignments = await db.queryAll(`
          SELECT * FROM assignments
          WHERE is_active = 1 AND start_date <= ? AND end_date >= ?
          ORDER BY id DESC
        `, [dateFilter, dateFilter]);

        const assignedStaffRow = await db.queryOne(`
          SELECT COUNT(DISTINCT ae.employee_id) AS total
          FROM assignment_employees ae
          INNER JOIN assignments a ON a.id = ae.assignment_id
          INNER JOIN employees e ON e.id = ae.employee_id
          WHERE a.is_active = 1 AND a.start_date <= ? AND a.end_date >= ? AND e.is_active = 1
        `, [dateFilter, dateFilter]);

        const logsToday = await db.queryAll(`
          SELECT l.*, e.name AS employee_name, e.nip AS employee_nip, e.position AS employee_position,
                 e.ref_photo AS employee_ref_photo,
                 a.title AS assignment_title, a.location_name, a.code AS assignment_code,
                 a.latitude AS target_lat, a.longitude AS target_lon, a.radius_meters
          FROM attendance_logs l
          INNER JOIN employees e ON e.id = l.employee_id
          INNER JOIN assignments a ON a.id = l.assignment_id
          WHERE l.attendance_date = ?
          ORDER BY l.recorded_time DESC
        `, [dateFilter]);

        const uniqueCheckInToday = new Set(
          logsToday.filter((l) => l.type === 'masuk').map((l) => l.employee_id)
        ).size;

        const lateCount = logsToday.filter((l) => l.status === 'TERLAMBAT').length;
        const outRadiusCount = logsToday.filter((l) => !l.within_radius).length;
        const reviewPendingCount = logsToday.filter((l) => l.verification_status === 'perlu_tinjauan').length;

        return res.json(200, {
          date: dateFilter,
          stats: {
            active_assignments: activeAssignments.length,
            assigned_staff: Number(assignedStaffRow?.total || 0),
            checked_in_staff: uniqueCheckInToday,
            late_count: lateCount,
            out_radius_count: outRadiusCount,
            review_pending_count: reviewPendingCount,
          },
          active_assignments: activeAssignments.map((a) => ({
            ...a,
            strict_geofence: Boolean(a.strict_geofence),
            is_active: Boolean(a.is_active),
            period_status: evaluatePeriodStatus(a, now),
          })),
          logs: logsToday.map(enrichLog),
        });
      }

      // Admin: list assignments
      if (method === 'GET' && pathname === '/api/admin/assignments') {
        const rows = await db.queryAll('SELECT * FROM assignments ORDER BY is_active DESC, start_date DESC, id DESC');
        const links = await db.queryAll('SELECT assignment_id, employee_id FROM assignment_employees');
        const now = new Date();

        const empByAssign = new Map();
        for (const link of links) {
          if (!empByAssign.has(link.assignment_id)) empByAssign.set(link.assignment_id, []);
          empByAssign.get(link.assignment_id).push(link.employee_id);
        }

        const assignments = rows.map((a) => ({
          ...a,
          strict_geofence: Boolean(a.strict_geofence),
          is_active: Boolean(a.is_active),
          employee_ids: empByAssign.get(a.id) || [],
          period_status: evaluatePeriodStatus(a, now),
        }));
        return res.json(200, { assignments });
      }

      // Admin: create assignment
      if (method === 'POST' && pathname === '/api/admin/assignments') {
        const body = await readJsonBody();
        const errMsg = validateAssignmentPayload(body);
        if (errMsg) return res.json(400, { error: errMsg });

        const { isoLike } = getJakartaDateTime();
        const code = String(body.code || `PNT-${Date.now().toString().slice(-6)}`).trim().toUpperCase();

        try {
          const info = await db.execute(`
            INSERT INTO assignments (
              code, title, location_name, address, description,
              latitude, longitude, radius_meters,
              start_date, end_date,
              check_in_start, check_in_ontime, check_in_end,
              check_out_start, check_out_end,
              strict_geofence, is_active, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `, [
            code,
            String(body.title).trim(),
            String(body.location_name).trim(),
            String(body.address || '').trim(),
            String(body.description || '').trim(),
            Number(body.latitude),
            Number(body.longitude),
            Math.round(Number(body.radius_meters)),
            body.start_date,
            body.end_date,
            body.check_in_start || '07:00',
            body.check_in_ontime || '08:30',
            body.check_in_end || '11:00',
            body.check_out_start || '15:00',
            body.check_out_end || '21:00',
            body.strict_geofence === false ? 0 : 1,
            body.is_active === false ? 0 : 1,
            isoLike,
          ]);

          const assignId = info.insertId;
          const empIds = Array.isArray(body.employee_ids) ? [...new Set(body.employee_ids.map(Number))] : [];
          for (const eid of empIds) {
            await db.execute(
              'INSERT IGNORE INTO assignment_employees (assignment_id, employee_id) VALUES (?, ?)',
              [assignId, eid]
            );
          }

          return res.json(201, { message: 'Periode & titik penataan berhasil dibuat.', id: assignId });
        } catch (err) {
          if (isDuplicateError(err)) {
            return res.json(409, { error: `Kode penugasan "${code}" sudah digunakan.` });
          }
          throw err;
        }
      }

      // Admin: update assignment
      const assignMatch = pathname.match(/^\/api\/admin\/assignments\/(\d+)$/);
      if (assignMatch && method === 'PUT') {
        const assignId = Number(assignMatch[1]);
        const existing = await db.queryOne('SELECT id FROM assignments WHERE id = ?', [assignId]);
        if (!existing) return res.json(404, { error: 'Penugasan tidak ditemukan.' });

        const body = await readJsonBody();
        const errMsg = validateAssignmentPayload(body);
        if (errMsg) return res.json(400, { error: errMsg });

        await db.execute(`
          UPDATE assignments SET
            code = ?, title = ?, location_name = ?, address = ?, description = ?,
            latitude = ?, longitude = ?, radius_meters = ?,
            start_date = ?, end_date = ?,
            check_in_start = ?, check_in_ontime = ?, check_in_end = ?,
            check_out_start = ?, check_out_end = ?,
            strict_geofence = ?, is_active = ?
          WHERE id = ?
        `, [
          String(body.code).trim().toUpperCase(),
          String(body.title).trim(),
          String(body.location_name).trim(),
          String(body.address || '').trim(),
          String(body.description || '').trim(),
          Number(body.latitude),
          Number(body.longitude),
          Math.round(Number(body.radius_meters)),
          body.start_date,
          body.end_date,
          body.check_in_start || '07:00',
          body.check_in_ontime || '08:30',
          body.check_in_end || '11:00',
          body.check_out_start || '15:00',
          body.check_out_end || '21:00',
          body.strict_geofence === false ? 0 : 1,
          body.is_active === false ? 0 : 1,
          assignId,
        ]);

        if (Array.isArray(body.employee_ids)) {
          await db.execute('DELETE FROM assignment_employees WHERE assignment_id = ?', [assignId]);
          const empIds = [...new Set(body.employee_ids.map(Number))];
          for (const eid of empIds) {
            await db.execute(
              'INSERT IGNORE INTO assignment_employees (assignment_id, employee_id) VALUES (?, ?)',
              [assignId, eid]
            );
          }
        }

        return res.json(200, { message: 'Periode & lokasi penataan berhasil diperbarui.' });
      }

      if (assignMatch && method === 'DELETE') {
        const assignId = Number(assignMatch[1]);
        const resDel = await db.execute('DELETE FROM assignments WHERE id = ?', [assignId]);
        if (resDel.affectedRows === 0) return res.json(404, { error: 'Penugasan tidak ditemukan.' });
        return res.json(200, { message: 'Penugasan berhasil dihapus.' });
      }

      // Admin: Employees CRUD & CSV Import
      if (method === 'GET' && pathname === '/api/admin/employees') {
        const rows = await db.queryAll('SELECT * FROM employees ORDER BY role ASC, name ASC');
        return res.json(200, { employees: rows.map(sanitizeUser) });
      }

      if (method === 'GET' && pathname === '/api/admin/employees/template') {
        const headers = ['nip', 'name', 'position', 'unit', 'phone', 'role', 'pin', 'is_active'];
        const sampleRows = [
          ['19960110005', 'Dewi Lestari', 'Petugas Penataan Lapangan', 'Tim Penataan Zona A', '081234567805', 'petugas', '123456', '1'],
          ['19970514006', 'Fajar Nugroho', 'Surveyor Lapangan', 'Tim Penataan Zona B', '081234567806', 'petugas', '123456', '1'],
        ];
        const csv = toCsv(headers, sampleRows);
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': 'attachment; filename="template-import-petugas.csv"',
        });
        res.end(csv);
        return;
      }

      if (method === 'POST' && pathname === '/api/admin/employees/import') {
        const body = await readJsonBody();
        const csvText = String(body.csv_text || '');
        const mode = body.mode === 'upsert' ? 'upsert' : 'skip';
        if (!csvText.trim()) {
          return res.json(400, { error: 'Konten file CSV tidak boleh kosong.' });
        }

        const { headers, rows } = parseCsv(csvText);
        if (headers.length === 0 || rows.length === 0) {
          return res.json(400, { error: 'File CSV harus berisi baris header dan minimal 1 baris data.' });
        }
        if (rows.length > 500) {
          return res.json(400, { error: 'Maksimal 500 baris petugas dalam sekali impor CSV.' });
        }

        const colIdx = (aliases) => headers.findIndex((h) => aliases.includes(h));
        const idxNip = colIdx(['nip', 'id_pegawai', 'id']);
        const idxName = colIdx(['name', 'nama', 'nama_lengkap']);
        const idxPos = colIdx(['position', 'jabatan']);
        const idxUnit = colIdx(['unit', 'tim', 'bagian']);
        const idxPhone = colIdx(['phone', 'no_hp', 'telepon', 'hp']);
        const idxRole = colIdx(['role', 'peran']);
        const idxPin = colIdx(['pin', 'pin_keamanan']);
        const idxActive = colIdx(['is_active', 'aktif', 'status']);

        if (idxNip === -1 || idxName === -1 || idxPos === -1 || idxUnit === -1) {
          return res.json(400, {
            error: 'Header CSV wajib memiliki kolom: nip, name (atau nama), position (atau jabatan), dan unit.',
          });
        }

        let inserted = 0;
        let updated = 0;
        let skipped = 0;
        const errors = [];
        const { isoLike } = getJakartaDateTime();

        for (let r = 0; r < rows.length; r++) {
          const row = rows[r];
          const rowNum = r + 2;
          const nip = String(row[idxNip] || '').trim();
          const name = String(row[idxName] || '').trim();
          const position = String(row[idxPos] || '').trim();
          const unit = String(row[idxUnit] || '').trim();
          const phone = idxPhone >= 0 ? String(row[idxPhone] || '').trim() : '';
          const rawRole = idxRole >= 0 ? String(row[idxRole] || 'petugas').trim().toLowerCase() : 'petugas';
          const rawPin = idxPin >= 0 ? String(row[idxPin] || '').trim() : '';
          const rawActive = idxActive >= 0 ? String(row[idxActive] || '1').trim().toLowerCase() : '1';

          if (!nip || !name || !position || !unit) {
            errors.push({ row: rowNum, nip: nip || '-', reason: 'Kolom wajib (nip, name, position, unit) tidak lengkap.' });
            continue;
          }
          if (nip.length > 50) {
            errors.push({ row: rowNum, nip: nip.slice(0, 20), reason: 'NIP melebihi 50 karakter.' });
            continue;
          }
          if (!['petugas', 'admin', ''].includes(rawRole)) {
            errors.push({ row: rowNum, nip, reason: `Peran "${rawRole}" tidak valid (gunakan "petugas" atau "admin").` });
            continue;
          }
          const role = rawRole === 'admin' ? 'admin' : 'petugas';
          const pin = rawPin || '123456';
          if (pin.length < 4 || pin.length > 64) {
            errors.push({ row: rowNum, nip, reason: 'PIN harus 4–64 karakter.' });
            continue;
          }
          const isActive = ['0', 'false', 'tidak', 'nonaktif', 'no'].includes(rawActive) ? 0 : 1;

          const existing = await db.queryOne('SELECT id, pin_hash FROM employees WHERE nip = ?', [nip]);
          if (existing) {
            if (mode === 'skip') {
              skipped++;
              continue;
            }
            const nextPinHash = rawPin ? hashSecret(pin) : existing.pin_hash;
            await db.execute(`
              UPDATE employees SET name = ?, position = ?, unit = ?, phone = ?, role = ?, pin_hash = ?, is_active = ?
              WHERE id = ?
            `, [name, position, unit, phone, role, nextPinHash, isActive, existing.id]);
            updated++;
          } else {
            await db.execute(`
              INSERT INTO employees (nip, name, position, unit, phone, role, pin_hash, ref_photo, is_active, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?)
            `, [nip, name, position, unit, phone, role, hashSecret(pin), isActive, isoLike]);
            inserted++;
          }
        }

        return res.json(200, {
          message: `Import selesai: ${inserted} ditambahkan, ${updated} diperbarui, ${skipped} dilewati, ${errors.length} gagal.`,
          inserted,
          updated,
          skipped,
          failed: errors.length,
          errors,
        });
      }

      if (method === 'POST' && pathname === '/api/admin/employees') {
        const body = await readJsonBody();
        const nip = String(body.nip || '').trim();
        const name = String(body.name || '').trim();
        const position = String(body.position || '').trim();
        const unit = String(body.unit || '').trim();
        const pin = String(body.pin || '123456').trim();
        const role = body.role === 'admin' ? 'admin' : 'petugas';

        if (!nip || !name || !position || !unit) {
          return res.json(400, { error: 'NIP, Nama, Jabatan, dan Unit wajib diisi.' });
        }
        if (nip.length > 50) {
          return res.json(400, { error: 'NIP maksimal 50 karakter.' });
        }
        if (pin.length < 4 || pin.length > 64) {
          return res.json(400, { error: 'PIN harus 4 hingga 64 karakter.' });
        }

        let refPhoto = '';
        if (body.ref_photo_base64) {
          try {
            refPhoto = saveBase64Image(body.ref_photo_base64, uploadsDir, `ref-${nip}`);
          } catch (err) {
            return res.json(400, { error: err.message });
          }
        }

        try {
          const { isoLike } = getJakartaDateTime();
          const info = await db.execute(`
            INSERT INTO employees (nip, name, position, unit, phone, role, pin_hash, ref_photo, is_active, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `, [
            nip, name, position, unit, String(body.phone || '').trim(),
            role, hashSecret(pin), refPhoto, body.is_active === false ? 0 : 1, isoLike,
          ]);
          return res.json(201, { message: 'Data petugas berhasil ditambahkan.', id: info.insertId });
        } catch (err) {
          if (isDuplicateError(err)) {
            return res.json(409, { error: `NIP "${nip}" sudah terdaftar.` });
          }
          throw err;
        }
      }

      const empMatch = pathname.match(/^\/api\/admin\/employees\/(\d+)$/);
      if (empMatch && method === 'PUT') {
        const empId = Number(empMatch[1]);
        const existing = await db.queryOne('SELECT * FROM employees WHERE id = ?', [empId]);
        if (!existing) return res.json(404, { error: 'Pegawai tidak ditemukan.' });

        const body = await readJsonBody();
        let refPhoto = existing.ref_photo;
        if (body.ref_photo_base64) {
          try {
            refPhoto = saveBase64Image(body.ref_photo_base64, uploadsDir, `ref-${existing.nip}`);
          } catch (err) {
            return res.json(400, { error: err.message });
          }
        }

        const pinHash = body.pin && String(body.pin).trim().length >= 4
          ? hashSecret(String(body.pin).trim())
          : existing.pin_hash;

        await db.execute(`
          UPDATE employees SET
            name = ?, position = ?, unit = ?, phone = ?, role = ?, pin_hash = ?, ref_photo = ?, is_active = ?
          WHERE id = ?
        `, [
          String(body.name || existing.name).trim(),
          String(body.position || existing.position).trim(),
          String(body.unit || existing.unit).trim(),
          String(body.phone ?? existing.phone).trim(),
          body.role === 'admin' ? 'admin' : 'petugas',
          pinHash,
          refPhoto,
          body.is_active === false ? 0 : 1,
          empId,
        ]);
        return res.json(200, { message: 'Data petugas berhasil diperbarui.' });
      }

      if (empMatch && method === 'DELETE') {
        const empId = Number(empMatch[1]);
        if (empId === user.id) {
          return res.json(400, { error: 'Tidak dapat menghapus akun yang sedang aktif login.' });
        }
        const del = await db.execute('DELETE FROM employees WHERE id = ?', [empId]);
        if (del.affectedRows === 0) return res.json(404, { error: 'Pegawai tidak ditemukan.' });
        return res.json(200, { message: 'Data petugas dihapus.' });
      }

      // Admin: Attendance logs query & export
      if (method === 'GET' && (pathname === '/api/admin/attendance' || pathname === '/api/admin/export')) {
        const clauses = ['1=1'];
        const params = [];

        const startDate = url.searchParams.get('start_date');
        const endDate = url.searchParams.get('end_date');
        const assignmentId = url.searchParams.get('assignment_id');
        const employeeId = url.searchParams.get('employee_id');
        const status = url.searchParams.get('status');
        const verification = url.searchParams.get('verification_status');

        if (startDate) { clauses.push('l.attendance_date >= ?'); params.push(startDate); }
        if (endDate) { clauses.push('l.attendance_date <= ?'); params.push(endDate); }
        if (assignmentId) { clauses.push('l.assignment_id = ?'); params.push(Number(assignmentId)); }
        if (employeeId) { clauses.push('l.employee_id = ?'); params.push(Number(employeeId)); }
        if (status) { clauses.push('l.status = ?'); params.push(status); }
        if (verification) { clauses.push('l.verification_status = ?'); params.push(verification); }

        const sql = `
          SELECT l.*, e.name AS employee_name, e.nip AS employee_nip, e.position AS employee_position,
                 e.unit AS employee_unit, e.ref_photo AS employee_ref_photo,
                 a.title AS assignment_title, a.location_name, a.code AS assignment_code,
                 a.latitude AS target_lat, a.longitude AS target_lon, a.radius_meters
          FROM attendance_logs l
          INNER JOIN employees e ON e.id = l.employee_id
          INNER JOIN assignments a ON a.id = l.assignment_id
          WHERE ${clauses.join(' AND ')}
          ORDER BY l.attendance_date DESC, l.recorded_time DESC, l.id DESC
          LIMIT 1000
        `;
        const rows = await db.queryAll(sql, params);

        if (pathname === '/api/admin/export') {
          const headers = [
            'Tanggal', 'Waktu (WIB)', 'Jenis', 'NIP', 'Nama Petugas', 'Unit',
            'Kode Penugasan', 'Lokasi Penataan', 'Jarak (m)', 'Dalam Radius',
            'Koordinat GPS', 'Status Ketepatan', 'Terlambat (mnt)', 'Skor Wajah (%)',
            'Mode Simulasi', 'Status Verifikasi', 'Catatan',
          ];
          const csvRows = rows.map((r) => [
            r.attendance_date,
            r.recorded_time,
            r.type.toUpperCase(),
            r.employee_nip,
            r.employee_name,
            r.employee_unit,
            r.assignment_code,
            r.location_name,
            r.distance_meters,
            r.within_radius ? 'Ya' : 'Tidak',
            `${r.latitude}, ${r.longitude}`,
            r.status,
            r.late_minutes,
            r.face_score,
            r.is_simulated ? 'Simulasi' : 'GPS Asli',
            r.verification_status,
            r.notes,
          ]);
          const csv = toCsv(headers, csvRows);
          res.writeHead(200, {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="rekap-presensi-luar-kantor-${getJakartaDateTime().dateStr}.csv"`,
          });
          res.end(csv);
          return;
        }

        return res.json(200, { logs: rows.map(enrichLog) });
      }

      // Admin: Verify / Reject log
      const verifyMatch = pathname.match(/^\/api\/admin\/attendance\/(\d+)\/verify$/);
      if (verifyMatch && method === 'PATCH') {
        const logId = Number(verifyMatch[1]);
        const body = await readJsonBody();
        const vStatus = body.verification_status;
        if (!['terverifikasi', 'ditolak', 'perlu_tinjauan'].includes(vStatus)) {
          return res.json(400, { error: 'Status verifikasi tidak valid.' });
        }
        const upd = await db.execute(`
          UPDATE attendance_logs
          SET verification_status = ?, verified_by = ?, verified_note = ?
          WHERE id = ?
        `, [vStatus, user.id, String(body.verified_note || '').trim().slice(0, 200), logId]);

        if (upd.affectedRows === 0) return res.json(404, { error: 'Catatan presensi tidak ditemukan.' });
        return res.json(200, { message: 'Status verifikasi diperbarui.' });
      }
    }

    return res.json(404, { error: `Endpoint tidak ditemukan: ${method} ${pathname}` });
  };
}
