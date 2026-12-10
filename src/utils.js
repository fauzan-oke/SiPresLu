import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const TOKEN_SECRET = process.env.APP_SECRET || 'presensi-luar-kantor-dev-secret-2026';
const EARTH_RADIUS_METERS = 6371000;

/**
 * Hash a PIN or password using scrypt with random salt.
 */
export function hashSecret(plain) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(plain), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

/**
 * Verify a PIN or password against a stored scrypt hash.
 */
export function verifySecret(plain, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(String(plain), salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

/**
 * Sign a payload as an HMAC-SHA256 token.
 */
export function signToken(payload, ttlSeconds = 60 * 60 * 24 * 7) {
  const data = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const encoded = Buffer.from(JSON.stringify(data)).toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

/**
 * Verify and decode an HMAC-SHA256 token.
 */
export function verifyToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [encoded, sig] = token.split('.');
  const expectedSig = crypto.createHmac('sha256', TOKEN_SECRET).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!decoded.exp || decoded.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

/**
 * Calculate Haversine distance in meters between two GPS coordinates.
 */
export function calculateDistanceMeters(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(EARTH_RADIUS_METERS * c);
}

/**
 * Format a Date object in Asia/Jakarta (WIB) or local timezone as YYYY-MM-DD and HH:MM:SS.
 */
export function getJakartaDateTime(date = new Date()) {
  const formatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const formatted = formatter.format(date); // "YYYY-MM-DD HH:MM:SS"
  const [dateStr, timeStr] = formatted.split(' ');
  return {
    dateStr,
    timeStr,
    hhmm: timeStr.slice(0, 5),
    isoLike: `${dateStr}T${timeStr}+07:00`,
  };
}

/**
 * Convert HH:MM string to minutes since midnight.
 */
export function timeToMinutes(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
}

/**
 * Evaluate whether current date/time falls inside an assignment period and check-in/out windows.
 */
export function evaluatePeriodStatus(assignment, now = new Date()) {
  const { dateStr, hhmm, timeStr } = getJakartaDateTime(now);
  const inDateRange = dateStr >= assignment.start_date && dateStr <= assignment.end_date;

  if (!assignment.is_active) {
    return {
      dateStr,
      timeStr,
      inDateRange,
      phase: 'NONAKTIF',
      canCheckIn: false,
      canCheckOut: false,
      message: 'Penugasan sedang dinonaktifkan oleh admin.',
      lateMinutes: 0,
    };
  }

  if (dateStr < assignment.start_date) {
    return {
      dateStr,
      timeStr,
      inDateRange: false,
      phase: 'BELUM_MULAI',
      canCheckIn: false,
      canCheckOut: false,
      message: `Periode penataan dimulai pada ${assignment.start_date}.`,
      lateMinutes: 0,
    };
  }

  if (dateStr > assignment.end_date) {
    return {
      dateStr,
      timeStr,
      inDateRange: false,
      phase: 'SELESAI',
      canCheckIn: false,
      canCheckOut: false,
      message: `Periode penataan telah berakhir pada ${assignment.end_date}.`,
      lateMinutes: 0,
    };
  }

  const nowMin = timeToMinutes(hhmm);
  const inStart = timeToMinutes(assignment.check_in_start);
  const inEnd = timeToMinutes(assignment.check_in_end);
  const onTimeLimit = timeToMinutes(assignment.check_in_ontime || assignment.check_in_end);
  const outStart = timeToMinutes(assignment.check_out_start);
  const outEnd = timeToMinutes(assignment.check_out_end);

  const canCheckIn = nowMin >= inStart && nowMin <= inEnd;
  const canCheckOut = nowMin >= outStart && nowMin <= outEnd;
  const lateMinutes = canCheckIn && nowMin > onTimeLimit ? nowMin - onTimeLimit : 0;

  let phase = 'DI_LUAR_JAM';
  let message = `Jam presensi masuk ${assignment.check_in_start}–${assignment.check_in_end}, pulang ${assignment.check_out_start}–${assignment.check_out_end} WIB.`;

  if (canCheckIn && canCheckOut) {
    phase = 'MASUK_DAN_PULANG';
    message = 'Sesi presensi masuk & pulang sedang terbuka.';
  } else if (canCheckIn) {
    phase = 'MASUK';
    message = lateMinutes > 0
      ? `Sesi presensi masuk terbuka (terlambat ${lateMinutes} menit dari batas ${assignment.check_in_ontime}).`
      : `Sesi presensi masuk terbuka hingga ${assignment.check_in_end} WIB.`;
  } else if (canCheckOut) {
    phase = 'PULANG';
    message = `Sesi presensi pulang terbuka hingga ${assignment.check_out_end} WIB.`;
  } else if (nowMin < inStart) {
    phase = 'MENUNGGU_MASUK';
    message = `Presensi masuk dibuka pukul ${assignment.check_in_start} WIB.`;
  } else if (nowMin > inEnd && nowMin < outStart) {
    phase = 'JEDA_SIANG';
    message = `Presensi pulang dibuka pukul ${assignment.check_out_start} WIB.`;
  } else {
    phase = 'TUTUP_HARI_INI';
    message = `Presensi hari ini telah ditutup (batas pulang ${assignment.check_out_end} WIB).`;
  }

  return {
    dateStr,
    timeStr,
    inDateRange,
    phase,
    canCheckIn,
    canCheckOut,
    message,
    lateMinutes,
  };
}

/**
 * Save a base64-encoded image (JPEG/PNG/WebP/SVG) to uploadsDir and return the relative filename.
 */
export function saveBase64Image(dataUrl, uploadsDir, prefix = 'face') {
  if (!dataUrl || typeof dataUrl !== 'string') {
    throw new Error('Foto wajah wajib dilampirkan.');
  }

  const match = dataUrl.match(/^data:image\/(jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=]+)$/i);
  if (!match) {
    throw new Error('Format foto wajah tidak valid (gunakan JPEG, PNG, atau WebP).');
  }

  const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
  const buffer = Buffer.from(match[2], 'base64');

  if (buffer.length < 100) {
    throw new Error('Ukuran foto wajah terlalu kecil atau kosong.');
  }
  if (buffer.length > 5 * 1024 * 1024) {
    throw new Error('Ukuran foto maksimal 5 MB.');
  }

  fs.mkdirSync(uploadsDir, { recursive: true });
  const filename = `${prefix}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.${ext}`;
  const fullPath = path.join(uploadsDir, filename);
  fs.writeFileSync(fullPath, buffer);
  return filename;
}

/**
 * Convert rows into UTF-8 BOM CSV string.
 */
export function toCsv(headers, rows) {
  const escapeCell = (val) => {
    const str = val === null || val === undefined ? '' : String(val);
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const lines = [
    headers.map(escapeCell).join(','),
    ...rows.map((r) => r.map(escapeCell).join(',')),
  ];
  return '\uFEFF' + lines.join('\r\n');
}

export const DUMMY_SECRET_HASH = hashSecret('timing-attack-mitigation-secret');

/**
 * In-memory rate limiter for login brute-force protection.
 */
export function createLoginRateLimiter({
  maxAttempts = 5,
  windowMs = 15 * 60 * 1000,
  lockMs = 5 * 60 * 1000,
} = {}) {
  const attempts = new Map();

  function prune(now) {
    for (const [key, entry] of attempts.entries()) {
      if (entry.lockedUntil <= now && now - entry.firstAttemptAt > windowMs) {
        attempts.delete(key);
      }
    }
  }

  return {
    check(key, now = Date.now()) {
      prune(now);
      const entry = attempts.get(key);
      if (!entry) return { allowed: true, remainingAttempts: maxAttempts, retryAfterSeconds: 0 };
      if (entry.lockedUntil > now) {
        return {
          allowed: false,
          remainingAttempts: 0,
          retryAfterSeconds: Math.ceil((entry.lockedUntil - now) / 1000),
        };
      }
      if (now - entry.firstAttemptAt > windowMs) {
        attempts.delete(key);
        return { allowed: true, remainingAttempts: maxAttempts, retryAfterSeconds: 0 };
      }
      return {
        allowed: true,
        remainingAttempts: Math.max(0, maxAttempts - entry.count),
        retryAfterSeconds: 0,
      };
    },
    recordFailure(key, now = Date.now()) {
      const entry = attempts.get(key);
      if (!entry || now - entry.firstAttemptAt > windowMs) {
        const next = { count: 1, firstAttemptAt: now, lockedUntil: 0 };
        if (maxAttempts <= 1) next.lockedUntil = now + lockMs;
        attempts.set(key, next);
        return {
          locked: next.lockedUntil > now,
          remainingAttempts: Math.max(0, maxAttempts - 1),
          retryAfterSeconds: next.lockedUntil > now ? Math.ceil(lockMs / 1000) : 0,
        };
      }
      entry.count += 1;
      if (entry.count >= maxAttempts) {
        entry.lockedUntil = now + lockMs;
        return {
          locked: true,
          remainingAttempts: 0,
          retryAfterSeconds: Math.ceil(lockMs / 1000),
        };
      }
      return {
        locked: false,
        remainingAttempts: maxAttempts - entry.count,
        retryAfterSeconds: 0,
      };
    },
    reset(key) {
      attempts.delete(key);
    },
  };
}

/**
 * Parse CSV text (auto-detecting ',' or ';' delimiter, supporting quotes and UTF-8 BOM).
 */
export function parseCsv(rawText) {
  const text = String(rawText || '').replace(/^\uFEFF/, '');
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  const commaCount = (firstLine.match(/,/g) || []).length;
  const semiCount = (firstLine.match(/;/g) || []).length;
  const delimiter = semiCount > commaCount ? ';' : ',';

  const rows = [];
  let currentRow = [];
  let currentCell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentCell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentCell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentCell.trim());
      currentCell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && next === '\n') i++;
      currentRow.push(currentCell.trim());
      if (currentRow.some((cell) => cell !== '')) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentCell = '';
    } else {
      currentCell += ch;
    }
  }

  if (currentCell !== '' || currentRow.length > 0) {
    currentRow.push(currentCell.trim());
    if (currentRow.some((cell) => cell !== '')) {
      rows.push(currentRow);
    }
  }

  if (rows.length === 0) {
    return { headers: [], rows: [] };
  }

  const headers = rows[0].map((h) => h.toLowerCase().replace(/\s+/g, '_'));
  return { headers, rows: rows.slice(1) };
}
