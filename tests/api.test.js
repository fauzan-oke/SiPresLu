import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createApp } from '../src/server.js';
import { calculateDistanceMeters, evaluatePeriodStatus, getJakartaDateTime, parseCsv } from '../src/utils.js';

const SAMPLE_PNG_BASE64 =
  'data:image/png;base64,' +
  'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjmAAAAAElFTkSuQmCC' +
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

/**
 * Lightweight async SQLite adapter matching our MySQL db interface (`queryAll`, `queryOne`, `execute`, `close`)
 * so integration tests run deterministically even when no external MySQL server is attached.
 */
function createSqliteTestAdapter(dbPath) {
  const sqlite = new DatabaseSync(dbPath);
  sqlite.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS employees (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nip TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      position TEXT NOT NULL,
      unit TEXT NOT NULL,
      phone TEXT DEFAULT '',
      role TEXT NOT NULL DEFAULT 'petugas',
      pin_hash TEXT NOT NULL,
      ref_photo TEXT DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      location_name TEXT NOT NULL,
      address TEXT DEFAULT '',
      description TEXT DEFAULT '',
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      radius_meters INTEGER NOT NULL DEFAULT 100,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      check_in_start TEXT NOT NULL DEFAULT '07:00',
      check_in_ontime TEXT NOT NULL DEFAULT '08:30',
      check_in_end TEXT NOT NULL DEFAULT '11:00',
      check_out_start TEXT NOT NULL DEFAULT '15:00',
      check_out_end TEXT NOT NULL DEFAULT '21:00',
      strict_geofence INTEGER NOT NULL DEFAULT 1,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS assignment_employees (
      assignment_id INTEGER NOT NULL,
      employee_id INTEGER NOT NULL,
      PRIMARY KEY (assignment_id, employee_id),
      FOREIGN KEY (assignment_id) REFERENCES assignments(id) ON DELETE CASCADE,
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS attendance_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      assignment_id INTEGER NOT NULL,
      attendance_date TEXT NOT NULL,
      type TEXT NOT NULL,
      recorded_at TEXT NOT NULL,
      recorded_time TEXT NOT NULL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      accuracy_meters REAL DEFAULT 0,
      distance_meters INTEGER NOT NULL,
      within_radius INTEGER NOT NULL,
      is_simulated INTEGER NOT NULL DEFAULT 0,
      photo_file TEXT NOT NULL,
      face_detected INTEGER NOT NULL DEFAULT 1,
      face_score INTEGER NOT NULL DEFAULT 85,
      late_minutes INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL,
      verification_status TEXT NOT NULL DEFAULT 'terverifikasi',
      notes TEXT DEFAULT '',
      device_info TEXT DEFAULT '',
      verified_by INTEGER DEFAULT NULL,
      verified_note TEXT DEFAULT '',
      created_at TEXT NOT NULL,
      UNIQUE (employee_id, assignment_id, attendance_date, type),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE,
      FOREIGN KEY (assignment_id) REFERENCES assignments(id) ON DELETE CASCADE
    );
  `);

  const normalizeSql = (sql) => sql.replace(/\bINSERT\s+IGNORE\s+INTO\b/gi, 'INSERT OR IGNORE INTO');

  return {
    async queryAll(sql, params = []) {
      return sqlite.prepare(normalizeSql(sql)).all(...params);
    },
    async queryOne(sql, params = []) {
      return sqlite.prepare(normalizeSql(sql)).get(...params) || null;
    },
    async execute(sql, params = []) {
      const res = sqlite.prepare(normalizeSql(sql)).run(...params);
      return {
        insertId: Number(res.lastInsertRowid || 0),
        affectedRows: Number(res.changes || 0),
      };
    },
    async close() {
      sqlite.close();
    },
  };
}

test('Haversine distance calculates accurate meters', () => {
  const dSame = calculateDistanceMeters(-6.902481, 107.61881, -6.902481, 107.61881);
  assert.equal(dSame, 0);

  const dNear = calculateDistanceMeters(-6.902481, 107.61881, -6.90338, 107.61881);
  assert.ok(dNear >= 95 && dNear <= 105, `Expected ~100m, got ${dNear}`);
});

test('evaluatePeriodStatus validates date range and time windows', () => {
  const { dateStr } = getJakartaDateTime(new Date('2026-12-09T08:45:00+07:00'));
  assert.equal(dateStr, '2026-12-09');

  const assignment = {
    is_active: 1,
    start_date: '2026-12-01',
    end_date: '2026-12-20',
    check_in_start: '07:00',
    check_in_ontime: '08:30',
    check_in_end: '10:00',
    check_out_start: '16:00',
    check_out_end: '20:00',
  };

  const lateCheck = evaluatePeriodStatus(assignment, new Date('2026-12-09T08:45:00+07:00'));
  assert.equal(lateCheck.inDateRange, true);
  assert.equal(lateCheck.canCheckIn, true);
  assert.equal(lateCheck.canCheckOut, false);
  assert.equal(lateCheck.lateMinutes, 15);

  const outOfRange = evaluatePeriodStatus(assignment, new Date('2026-12-25T08:00:00+07:00'));
  assert.equal(outOfRange.inDateRange, false);
  assert.equal(outOfRange.phase, 'SELESAI');
});

test('Full API flow: login, geofence check, face photo upload, admin period CRUD, and CSV export', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'presensi-test-'));
  const appOptions = process.env.TEST_MYSQL_HOST
    ? {
        dataDir: tmpDir,
        mysql: {
          host: process.env.TEST_MYSQL_HOST,
          port: process.env.TEST_MYSQL_PORT || 3306,
          user: process.env.TEST_MYSQL_USER || 'root',
          password: process.env.TEST_MYSQL_PASSWORD || '',
          database: process.env.TEST_MYSQL_NAME || 'presensi_luar_kantor_test',
        },
      }
    : {
        dataDir: tmpDir,
        dbAdapter: createSqliteTestAdapter(path.join(tmpDir, 'test.db')),
      };

  const { server } = await createApp(appOptions);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 0. Health check
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);

    // 1. Login as Petugas (Budi)
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nip: '19920415002', pin: '123456' }),
    });
    assert.equal(loginRes.status, 200);
    const loginData = await loginRes.json();
    assert.ok(loginData.token);
    assert.equal(loginData.user.role, 'petugas');
    const staffToken = loginData.token;

    // 2. Login as Admin
    const adminRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nip: '19880101001', pin: '123456' }),
    });
    assert.equal(adminRes.status, 200);
    const adminData = await adminRes.json();
    const adminToken = adminData.token;

    // 3. Admin creates an assignment open 00:00-23:59 today with strict geofence 100m
    const { dateStr: today } = getJakartaDateTime();
    const createAssignRes = await fetch(`${baseUrl}/api/admin/assignments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        code: 'TEST-PNT-01',
        title: 'Penataan Uji Otomatis',
        location_name: 'Posko Uji Lapangan',
        address: 'Jl. Pengujian No. 1',
        latitude: -6.9000,
        longitude: 107.6000,
        radius_meters: 100,
        start_date: today,
        end_date: today,
        check_in_start: '00:00',
        check_in_ontime: '23:59',
        check_in_end: '23:59',
        check_out_start: '00:00',
        check_out_end: '23:59',
        strict_geofence: true,
        is_active: true,
        employee_ids: [loginData.user.id],
      }),
    });
    assert.equal(createAssignRes.status, 201);
    const createdAssign = await createAssignRes.json();

    // 4. Petugas attempts check-in OUTSIDE radius -> rejected (400)
    const outsideRes = await fetch(`${baseUrl}/api/attendance/check`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffToken}`,
      },
      body: JSON.stringify({
        assignment_id: createdAssign.id,
        type: 'masuk',
        latitude: -6.9050,
        longitude: 107.6000,
        photo_base64: SAMPLE_PNG_BASE64,
        face_score: 90,
      }),
    });
    assert.equal(outsideRes.status, 400);

    // 5. Petugas checks in INSIDE radius -> succeeds (201)
    const insideRes = await fetch(`${baseUrl}/api/attendance/check`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffToken}`,
      },
      body: JSON.stringify({
        assignment_id: createdAssign.id,
        type: 'masuk',
        latitude: -6.9001,
        longitude: 107.6001,
        photo_base64: SAMPLE_PNG_BASE64,
        face_score: 95,
        notes: 'Hadir tepat di lokasi uji',
      }),
    });
    assert.equal(insideRes.status, 201);
    const checkInData = await insideRes.json();
    assert.equal(checkInData.log.within_radius, true);
    assert.ok(checkInData.log.photo_url.startsWith('/uploads/'));

    // 6. Duplicate check-in on same day -> rejected (409)
    const dupRes = await fetch(`${baseUrl}/api/attendance/check`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${staffToken}`,
      },
      body: JSON.stringify({
        assignment_id: createdAssign.id,
        type: 'masuk',
        latitude: -6.9001,
        longitude: 107.6001,
        photo_base64: SAMPLE_PNG_BASE64,
      }),
    });
    assert.equal(dupRes.status, 409);

    // 7. Admin exports CSV report -> contains TEST-PNT-01
    const csvRes = await fetch(`${baseUrl}/api/admin/export`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes('TEST-PNT-01'));

    // 8. Admin downloads employee CSV template & imports employees via CSV
    const tplRes = await fetch(`${baseUrl}/api/admin/employees/template`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(tplRes.status, 200);
    const tplText = await tplRes.text();
    assert.ok(tplText.includes('nip,name,position,unit'));

    const importCsv = [
      'nip;nama;jabatan;unit;no_hp;peran;pin;aktif',
      '19980101010;Rina Marlina;Petugas Penataan;Tim Zona C;0812000111;petugas;654321;1',
      '19920415002;Budi Duplikat;Petugas;Tim A;;petugas;;1',
      ';Tanpa NIP;Petugas;Tim A;;;;1',
    ].join('\n');

    const impRes = await fetch(`${baseUrl}/api/admin/employees/import`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ csv_text: importCsv, mode: 'skip' }),
    });
    assert.equal(impRes.status, 200);
    const impData = await impRes.json();
    assert.equal(impData.inserted, 1);
    assert.equal(impData.skipped, 1);
    assert.equal(impData.failed, 1);

    // Imported employee can log in with imported PIN
    const rinaLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nip: '19980101010', pin: '654321' }),
    });
    assert.equal(rinaLogin.status, 200);
    const rinaData = await rinaLogin.json();

    // Admin can delete imported employee, but cannot delete self
    const selfDel = await fetch(`${baseUrl}/api/admin/employees/${adminData.user.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(selfDel.status, 400);

    const delRina = await fetch(`${baseUrl}/api/admin/employees/${rinaData.user.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(delRina.status, 200);
  } finally {
    await server.closeDb();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parseCsv handles comma, semicolon, quotes, and UTF-8 BOM', () => {
  const { headers, rows } = parseCsv('\uFEFFnip;name;position;unit\r\n"001";"Siti, S.Kom";"Analis";"Tim ""A"""\r\n');
  assert.deepEqual(headers, ['nip', 'name', 'position', 'unit']);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], ['001', 'Siti, S.Kom', 'Analis', 'Tim "A"']);
});

test('Login security: uniform error messages, security headers, and brute-force lockout', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'presensi-sec-'));
  const { server } = await createApp({
    dataDir: tmpDir,
    dbAdapter: createSqliteTestAdapter(path.join(tmpDir, 'sec.db')),
    rateLimitOptions: { maxAttempts: 3, windowMs: 60_000, lockMs: 30_000 },
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // Unknown NIP vs wrong PIN should produce identical uniform error text
    const badNipRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nip: '999999999', pin: '000000' }),
    });
    assert.equal(badNipRes.status, 401);
    assert.equal(badNipRes.headers.get('x-content-options') || badNipRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(badNipRes.headers.get('x-frame-options'), 'DENY');
    const badNipBody = await badNipRes.json();

    const wrongPin1 = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nip: '19920415002', pin: '000000' }),
    });
    assert.equal(wrongPin1.status, 401);
    const wrongPin1Body = await wrongPin1.json();
    assert.equal(wrongPin1Body.error, badNipBody.error);

    const wrongPin2 = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nip: '19920415002', pin: '111111' }),
    });
    assert.equal(wrongPin2.status, 401);

    // 3rd failed attempt triggers temporary 429 lockout
    const wrongPin3 = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nip: '19920415002', pin: '222222' }),
    });
    assert.equal(wrongPin3.status, 429);
    assert.ok(wrongPin3.headers.get('retry-after'));

    // Even valid PIN is blocked during lockout window
    const validDuringLock = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nip: '19920415002', pin: '123456' }),
    });
    assert.equal(validDuringLock.status, 429);
  } finally {
    await server.closeDb();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
