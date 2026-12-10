import fs from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { getJakartaDateTime, hashSecret } from './utils.js';

function getMysqlConfig(overrides = {}) {
  if (overrides.databaseUrl || process.env.DATABASE_URL) {
    return {
      uri: overrides.databaseUrl || process.env.DATABASE_URL,
    };
  }

  return {
    host: overrides.host || process.env.DB_HOST || '127.0.0.1',
    port: Number(overrides.port || process.env.DB_PORT || 3306),
    user: overrides.user || process.env.DB_USER || 'root',
    password: overrides.password ?? process.env.DB_PASSWORD ?? '',
    database: overrides.database || process.env.DB_NAME || 'presensi_luar_kantor',
    ssl: (overrides.ssl || process.env.DB_SSL) === 'true' ? { rejectUnauthorized: false } : undefined,
    waitForConnections: true,
    connectionLimit: Number(process.env.DB_POOL_SIZE || 10),
    queueLimit: 0,
    timezone: '+07:00',
  };
}

async function waitForConnection(pool, retries = 10, delayMs = 2000) {
  let lastErr;
  for (let i = 1; i <= retries; i++) {
    try {
      const conn = await pool.getConnection();
      await conn.ping();
      conn.release();
      return;
    } catch (err) {
      lastErr = err;
      if (i < retries) {
        console.warn(`[MySQL] Menunggu koneksi database (percobaan ${i}/${retries}): ${err.message}`);
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
  }
  throw lastErr;
}

/**
 * Initialize MySQL connection pool, ensure tables exist, and seed demo data if empty.
 */
export async function initDatabase(dataDir, mysqlOverrides = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const uploadsDir = path.join(dataDir, 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });

  const cfg = getMysqlConfig(mysqlOverrides);

  // Optional auto-create database when DB_CREATE_IF_MISSING=true
  if (!cfg.uri && process.env.DB_CREATE_IF_MISSING === 'true') {
    const { database, ...serverCfg } = cfg;
    const bootstrapConn = await mysql.createConnection(serverCfg);
    await bootstrapConn.query(
      `CREATE DATABASE IF NOT EXISTS \`${database.replace(/`/g, '')}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
    );
    await bootstrapConn.end();
  }

  const pool = cfg.uri ? mysql.createPool(cfg.uri) : mysql.createPool(cfg);
  await waitForConnection(pool);

  const db = {
    pool,
    async queryAll(sql, params = []) {
      const [rows] = await pool.query(sql, params);
      return rows;
    },
    async queryOne(sql, params = []) {
      const [rows] = await pool.query(sql, params);
      return rows[0] || null;
    },
    async execute(sql, params = []) {
      const [result] = await pool.query(sql, params);
      return {
        insertId: Number(result.insertId || 0),
        affectedRows: Number(result.affectedRows || 0),
      };
    },
    async close() {
      await pool.end();
    },
  };

  await createSchema(db);
  await seedIfEmpty(db, uploadsDir);
  return { db, uploadsDir };
}

async function createSchema(db) {
  await db.execute(`
    CREATE TABLE IF NOT EXISTS employees (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      nip VARCHAR(50) NOT NULL UNIQUE,
      name VARCHAR(150) NOT NULL,
      position VARCHAR(150) NOT NULL,
      unit VARCHAR(150) NOT NULL,
      phone VARCHAR(50) NOT NULL DEFAULT '',
      role ENUM('admin', 'petugas') NOT NULL DEFAULT 'petugas',
      pin_hash VARCHAR(255) NOT NULL,
      ref_photo VARCHAR(255) NOT NULL DEFAULT '',
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at VARCHAR(40) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS assignments (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      code VARCHAR(60) NOT NULL UNIQUE,
      title VARCHAR(200) NOT NULL,
      location_name VARCHAR(200) NOT NULL,
      address VARCHAR(255) NOT NULL DEFAULT '',
      description TEXT,
      latitude DOUBLE NOT NULL,
      longitude DOUBLE NOT NULL,
      radius_meters INT NOT NULL DEFAULT 100,
      start_date VARCHAR(10) NOT NULL,
      end_date VARCHAR(10) NOT NULL,
      check_in_start VARCHAR(5) NOT NULL DEFAULT '07:00',
      check_in_ontime VARCHAR(5) NOT NULL DEFAULT '08:30',
      check_in_end VARCHAR(5) NOT NULL DEFAULT '11:00',
      check_out_start VARCHAR(5) NOT NULL DEFAULT '15:00',
      check_out_end VARCHAR(5) NOT NULL DEFAULT '21:00',
      strict_geofence TINYINT(1) NOT NULL DEFAULT 1,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at VARCHAR(40) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS assignment_employees (
      assignment_id INT UNSIGNED NOT NULL,
      employee_id INT UNSIGNED NOT NULL,
      PRIMARY KEY (assignment_id, employee_id),
      CONSTRAINT fk_ae_assign FOREIGN KEY (assignment_id) REFERENCES assignments(id) ON DELETE CASCADE,
      CONSTRAINT fk_ae_emp FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await db.execute(`
    CREATE TABLE IF NOT EXISTS attendance_logs (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      employee_id INT UNSIGNED NOT NULL,
      assignment_id INT UNSIGNED NOT NULL,
      attendance_date VARCHAR(10) NOT NULL,
      type ENUM('masuk', 'pulang') NOT NULL,
      recorded_at VARCHAR(40) NOT NULL,
      recorded_time VARCHAR(12) NOT NULL,
      latitude DOUBLE NOT NULL,
      longitude DOUBLE NOT NULL,
      accuracy_meters DOUBLE NOT NULL DEFAULT 0,
      distance_meters INT NOT NULL,
      within_radius TINYINT(1) NOT NULL,
      is_simulated TINYINT(1) NOT NULL DEFAULT 0,
      photo_file VARCHAR(255) NOT NULL,
      face_detected TINYINT(1) NOT NULL DEFAULT 1,
      face_score INT NOT NULL DEFAULT 85,
      late_minutes INT NOT NULL DEFAULT 0,
      status VARCHAR(30) NOT NULL,
      verification_status ENUM('terverifikasi', 'perlu_tinjauan', 'ditolak') NOT NULL DEFAULT 'terverifikasi',
      notes VARCHAR(350) NOT NULL DEFAULT '',
      device_info VARCHAR(200) NOT NULL DEFAULT '',
      verified_by INT UNSIGNED NULL DEFAULT NULL,
      verified_note VARCHAR(255) NOT NULL DEFAULT '',
      created_at VARCHAR(40) NOT NULL,
      UNIQUE KEY uniq_daily_attendance (employee_id, assignment_id, attendance_date, type),
      INDEX idx_att_date (attendance_date),
      CONSTRAINT fk_log_emp FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE,
      CONSTRAINT fk_log_assign FOREIGN KEY (assignment_id) REFERENCES assignments(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}

function createSamplePortraitSvg(uploadsDir, filename, initials, bgColor, label) {
  const fullPath = path.join(uploadsDir, filename);
  if (fs.existsSync(fullPath)) return filename;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="360" viewBox="0 0 320 360">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${bgColor}"/>
      <stop offset="100%" stop-color="#0f172a"/>
    </linearGradient>
  </defs>
  <rect width="320" height="360" fill="url(#g)"/>
  <circle cx="160" cy="128" r="54" fill="#e2e8f0" opacity="0.92"/>
  <path d="M72 288 C72 222 110 194 160 194 C210 194 248 222 248 288 Z" fill="#cbd5e1" opacity="0.88"/>
  <text x="160" y="142" font-family="sans-serif" font-size="34" font-weight="700" fill="#0f172a" text-anchor="middle">${initials}</text>
  <rect x="0" y="308" width="320" height="52" fill="#020617" opacity="0.72"/>
  <text x="16" y="330" font-family="monospace" font-size="13" fill="#34d399">${label}</text>
  <text x="16" y="348" font-family="sans-serif" font-size="11" fill="#cbd5e1">Foto Referensi / Sampel Sistem</text>
</svg>`;
  fs.writeFileSync(fullPath, svg, 'utf8');
  return filename;
}

function addDays(baseDate, days) {
  const d = new Date(baseDate.getTime() + days * 86400000);
  return getJakartaDateTime(d).dateStr;
}

export async function seedIfEmpty(db, uploadsDir) {
  const existing = await db.queryOne('SELECT COUNT(*) AS count FROM employees');
  if (Number(existing?.count || 0) > 0) return;

  const now = new Date();
  const { dateStr: today, isoLike: nowIso } = getJakartaDateTime(now);
  const yesterday = addDays(now, -1);

  const refAdmin = createSamplePortraitSvg(uploadsDir, 'ref-admin.svg', 'RA', '#0f766e', 'ADMIN KOORDINATOR');
  const refBudi = createSamplePortraitSvg(uploadsDir, 'ref-budi.svg', 'BS', '#0369a1', 'PETUGAS - BUDI');
  const refSiti = createSamplePortraitSvg(uploadsDir, 'ref-siti.svg', 'SA', '#7c3aed', 'PETUGAS - SITI');
  const refAndi = createSamplePortraitSvg(uploadsDir, 'ref-andi.svg', 'AW', '#b45309', 'PETUGAS - ANDI');

  const empSql = `
    INSERT INTO employees (nip, name, position, unit, phone, role, pin_hash, ref_photo, is_active, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
  `;
  const defaultPinHash = hashSecret('123456');

  const adminId = (await db.execute(empSql, ['19880101001', 'Rizky Pratama', 'Koordinator Penataan Lapangan', 'Subbag Umum & Penataan', '0812-3456-7801', 'admin', defaultPinHash, refAdmin, nowIso])).insertId;
  const budiId = (await db.execute(empSql, ['19920415002', 'Budi Santoso', 'Petugas Penataan Lapangan', 'Tim Penataan Zona A', '0812-3456-7802', 'petugas', defaultPinHash, refBudi, nowIso])).insertId;
  const sitiId = (await db.execute(empSql, ['19950822003', 'Siti Aminah', 'Analis Penataan Aset', 'Tim Penataan Zona A', '0812-3456-7803', 'petugas', defaultPinHash, refSiti, nowIso])).insertId;
  const andiId = (await db.execute(empSql, ['19941103004', 'Andi Wijaya', 'Surveyor Lapangan', 'Tim Penataan Zona B', '0812-3456-7804', 'petugas', defaultPinHash, refAndi, nowIso])).insertId;

  const assignSql = `
    INSERT INTO assignments (
      code, title, location_name, address, description,
      latitude, longitude, radius_meters,
      start_date, end_date,
      check_in_start, check_in_ontime, check_in_end,
      check_out_start, check_out_end,
      strict_geofence, is_active, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
  `;

  const a1Id = (await db.execute(assignSql, [
    'PNT-2026-01',
    'Penataan Arsip & Inventaris Lapangan (Zona A)',
    'Posko Penataan Gedung Sate / Lapangan Gasibu',
    'Jl. Diponegoro No. 22, Citarum, Kec. Bandung Wetan',
    'Penataan dokumen dan inventarisasi aset eksternal periode Desember tahap I.',
    -6.902481, 107.61881, 150,
    addDays(now, -3), addDays(now, 14),
    '06:00', '08:30', '22:30', '12:00', '23:30',
    1, nowIso,
  ])).insertId;

  const a2Id = (await db.execute(assignSql, [
    'PNT-2026-02',
    'Penataan Ruang & Aset Wilayah Selatan (Zona B)',
    'Kantor Kecamatan Regol (Posko Selatan)',
    'Jl. Denpasar No. 45, Kec. Regol, Bandung',
    'Penataan ruang pelayanan dan verifikasi aset fisik luar kantor.',
    -6.93552, 107.61349, 100,
    addDays(now, -2), addDays(now, 10),
    '07:00', '08:15', '10:00', '15:30', '20:30',
    0, nowIso,
  ])).insertId;

  const a3Id = (await db.execute(assignSql, [
    'PNT-2026-03',
    'Penataan Lapangan Periode Akhir Tahun (Zona C)',
    'Balai Wilayah Timur - Gedebage',
    'Jl. Soekarno Hatta No. 720, Gedebage',
    'Penugasan lanjutan penataan gudang dan arsip cabang timur.',
    -6.9432, 107.6889, 200,
    addDays(now, 4), addDays(now, 21),
    '07:30', '08:30', '09:30', '16:00', '18:00',
    1, nowIso,
  ])).insertId;

  for (const empId of [adminId, budiId, sitiId, andiId]) {
    await db.execute('INSERT INTO assignment_employees (assignment_id, employee_id) VALUES (?, ?)', [a1Id, empId]);
  }
  for (const empId of [budiId, andiId]) {
    await db.execute('INSERT INTO assignment_employees (assignment_id, employee_id) VALUES (?, ?)', [a2Id, empId]);
  }
  for (const empId of [sitiId, andiId]) {
    await db.execute('INSERT INTO assignment_employees (assignment_id, employee_id) VALUES (?, ?)', [a3Id, empId]);
  }

  const sampleInBudi = createSamplePortraitSvg(uploadsDir, 'sample-budi-in.svg', 'BS', '#0284c7', 'MASUK 08:12 WIB');
  const sampleOutBudi = createSamplePortraitSvg(uploadsDir, 'sample-budi-out.svg', 'BS', '#0f766e', 'PULANG 17:04 WIB');
  const sampleInSiti = createSamplePortraitSvg(uploadsDir, 'sample-siti-in.svg', 'SA', '#6d28d9', 'MASUK 08:44 WIB');
  const sampleInAndi = createSamplePortraitSvg(uploadsDir, 'sample-andi-in.svg', 'AW', '#b45309', 'LUAR RADIUS 245m');

  const logSql = `
    INSERT INTO attendance_logs (
      employee_id, assignment_id, attendance_date, type,
      recorded_at, recorded_time, latitude, longitude, accuracy_meters,
      distance_meters, within_radius, is_simulated, photo_file,
      face_detected, face_score, late_minutes, status, verification_status,
      notes, device_info, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;

  await db.execute(logSql, [
    budiId, a1Id, yesterday, 'masuk',
    `${yesterday}T08:12:15+07:00`, '08:12:15', -6.90252, 107.61886, 12,
    8, 1, 0, sampleInBudi,
    1, 94, 0, 'TEPAT_WAKTU', 'terverifikasi',
    'Mulai penataan rak arsip blok A1', 'Android Chrome Mobile', `${yesterday}T08:12:15+07:00`,
  ]);

  await db.execute(logSql, [
    budiId, a1Id, yesterday, 'pulang',
    `${yesterday}T17:04:40+07:00`, '17:04:40', -6.90241, 107.61875, 14,
    10, 1, 0, sampleOutBudi,
    1, 92, 0, 'TEPAT_WAKTU', 'terverifikasi',
    'Selesai penataan 140 bundel dokumen', 'Android Chrome Mobile', `${yesterday}T17:04:40+07:00`,
  ]);

  await db.execute(logSql, [
    sitiId, a1Id, today, 'masuk',
    `${today}T08:44:10+07:00`, '08:44:10', -6.90261, 107.61892, 15,
    19, 1, 0, sampleInSiti,
    1, 91, 14, 'TERLAMBAT', 'terverifikasi',
    'Tiba di Posko Gasibu untuk verifikasi aset', 'iOS Safari', `${today}T08:44:10+07:00`,
  ]);

  await db.execute(logSql, [
    andiId, a2Id, today, 'masuk',
    `${today}T08:09:33+07:00`, '08:09:33', -6.93745, 107.61455, 22,
    244, 0, 0, sampleInAndi,
    1, 88, 0, 'LUAR_RADIUS', 'perlu_tinjauan',
    'Parkir di seberang posko karena area penuh', 'Android Chrome Mobile', `${today}T08:09:33+07:00`,
  ]);
}
