import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { initDatabase, seedIfEmpty } from './db.js';
import { createRouter } from './routes.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const envPath = path.join(ROOT_DIR, '.env');
if (typeof process.loadEnvFile === 'function' && fs.existsSync(envPath)) {
  process.loadEnvFile(envPath);
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function readJsonBody(req, maxBytes = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error('Payload melebihi batas maksimum 8 MB.');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        const err = new Error('Format JSON tidak valid.');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function serveStaticFile(res, baseDir, relPath) {
  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(baseDir, safePath);
  if (!fullPath.startsWith(baseDir) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    return false;
  }
  const ext = path.extname(fullPath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': contentType });
  fs.createReadStream(fullPath).pipe(res);
  return true;
}

export async function createApp(options = {}) {
  const dataDir = options.dataDir || process.env.DATA_DIR || path.join(ROOT_DIR, 'data');
  const publicDir = options.publicDir || path.join(ROOT_DIR, 'public');

  let db;
  let uploadsDir;
  if (options.dbAdapter) {
    db = options.dbAdapter;
    uploadsDir = path.join(dataDir, 'uploads');
    fs.mkdirSync(uploadsDir, { recursive: true });
    await seedIfEmpty(db, uploadsDir);
  } else {
    ({ db, uploadsDir } = await initDatabase(dataDir, options.mysql));
  }

  const handleApi = createRouter({
    db,
    uploadsDir,
    rateLimitOptions: options.rateLimitOptions,
  });

  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

    res.json = (status, payload) => {
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(payload));
    };

    try {
      const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const pathname = url.pathname;

      if (pathname.startsWith('/api/')) {
        await handleApi(req, res, url, () => readJsonBody(req));
        return;
      }

      if (pathname.startsWith('/uploads/')) {
        const fileRel = pathname.slice('/uploads/'.length);
        if (serveStaticFile(res, uploadsDir, fileRel)) return;
        res.writeHead(404);
        res.end('Not Found');
        return;
      }

      // Serve static public assets, fallback to index.html for SPA
      const reqRel = pathname === '/' ? 'index.html' : pathname.slice(1);
      if (serveStaticFile(res, publicDir, reqRel)) return;
      if (serveStaticFile(res, publicDir, 'index.html')) return;

      res.writeHead(404);
      res.end('Not Found');
    } catch (err) {
      console.error('[Server Error]', err);
      if (!res.headersSent) {
        const status = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
        const message = status < 500 ? err.message : 'Terjadi kesalahan internal server. Silakan coba lagi.';
        res.json(status, { error: message });
      }
    }
  });

  server.closeDb = async () => {
    if (typeof db.close === 'function') await db.close();
  };

  return { server, db, uploadsDir };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const port = Number(process.env.PORT || 3050);
  const host = process.env.HOST || '0.0.0.0';

  createApp()
    .then(({ server }) => {
      server.listen(port, host, () => {
        console.log('========================================================');
        console.log(' Aplikasi Presensi Luar Kantor (MySQL) aktif di:');
        console.log(` http://${host}:${port}`);
        console.log('========================================================');
      });

      const shutdown = async () => {
        console.log('\nMenutup server & koneksi MySQL...');
        await server.closeDb();
        server.close(() => process.exit(0));
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error('[Startup Error] Gagal terhubung ke MySQL:', err.message);
      process.exit(1);
    });
}
