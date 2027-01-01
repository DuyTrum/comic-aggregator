const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const express = require('express');
const cors = require('cors');
const { initDatabase, pool } = require('./db');

const authRouter = require('./routes/auth');
const createProxyRouter = require('./routes/proxy');
const createExtensionsRouter = require('./routes/extensions');
const createLibraryRouter = require('./routes/library');
const historyRouter = require('./routes/history');
const createDownloadRouter = require('./routes/download');
const createAdminRouter = require('./routes/admin');
const aiRouter = require('./routes/ai');

const PORT = parseInt(process.env.PORT || '8080', 10);
const HOST = process.env.HOST || '0.0.0.0';
const EXTENSIONS_DIR = path.resolve(__dirname, process.env.EXTENSIONS_DIR || '../backend/extensions');
const CACHE_DIR = path.resolve(__dirname, process.env.CACHE_DIR || '../backend/image_cache');
const CACHE_TTL_DAYS = parseInt(process.env.CACHE_TTL_DAYS || '7', 10);
const DOWNLOAD_DIR = path.resolve(__dirname, process.env.DOWNLOAD_DIR || '../backend/downloads');

const app = express();

// Allow localhost, 127.0.0.1, LAN IPs, Capacitor Android/iOS origins, Vercel, and configured custom origins
const extraAllowedOrigins = new Set(
  String(process.env.ALLOWED_ORIGINS || process.env.ALLOWED_ORIGIN || '')
    .split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter(Boolean)
);

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      const normalized = origin.replace(/\/$/, '');
      const allowed =
        /^https?:\/\/(localhost|127\.0\.0\.1|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+)(:\d+)?$/i.test(normalized) ||
        /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(normalized) ||
        /^https:\/\/[a-z0-9-]+\.loca\.lt$/i.test(normalized) ||
        /^https:\/\/[a-z0-9-]+\.onrender\.com$/i.test(normalized) ||
        /^(capacitor|ionic):\/\/localhost$/i.test(normalized) ||
        normalized === 'https://localhost' ||
        normalized === 'http://localhost' ||
        extraAllowedOrigins.has(normalized);
      if (allowed) return callback(null, true);
      return callback(null, false);
    },
    credentials: true,
    exposedHeaders: ['Authorization'],
  })
);

app.use(express.json({ limit: '15mb' }));

// Lazy DB initialization middleware (essential for Vercel/serverless cold starts)
let dbReadyPromise = null;
function ensureDbReady() {
  if (!dbReadyPromise) {
    dbReadyPromise = initDatabase(EXTENSIONS_DIR).catch((err) => {
      console.error('[Startup] DB init failed:', err.message);
      dbReadyPromise = null;
      throw err;
    });
  }
  return dbReadyPromise;
}

app.get('/api/health', async (_req, res) => {
  const memMb = Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;
  res.json({
    status: 'ok',
    engine: 'node-lightweight',
    memoryRssMb: memMb,
    uptimeSec: Math.round(process.uptime()),
  });
});

// Ensure DB initialized before hitting DB-backed API routes (proxy & AI endpoints work immediately without waiting for DB!)
app.use('/api', async (req, res, next) => {
  if (req.path === '/health' || req.path.startsWith('/proxy/') || req.path.startsWith('/ai/')) return next();
  try {
    await ensureDbReady();
    next();
  } catch (err) {
    res.status(503).json({ error: 'Database unavailable: ' + err.message });
  }
});

app.use('/api/auth', authRouter);
app.use('/api/proxy', createProxyRouter({ extensionsDir: EXTENSIONS_DIR, cacheDir: CACHE_DIR, cacheTtlDays: CACHE_TTL_DAYS }));
app.use('/api/extensions', createExtensionsRouter({ extensionsDir: EXTENSIONS_DIR }));
app.use('/api/library', createLibraryRouter({ extensionsDir: EXTENSIONS_DIR }));
app.use('/api/history', historyRouter);
app.use('/api/download', createDownloadRouter({ extensionsDir: EXTENSIONS_DIR, downloadDir: DOWNLOAD_DIR }));
app.use('/api/admin', createAdminRouter({ cacheDir: CACHE_DIR }));
app.use('/api/ai', aiRouter);

// Only listen when executed directly (not when imported as a serverless handler)
if (require.main === module) {
  const startTime = Date.now();
  const server = app.listen(PORT, HOST, () => {
    const memMb = Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;
    console.log(`[ComicAggregator Node] Ready on http://${HOST}:${PORT} in ${Date.now() - startTime}ms (RAM: ${memMb} MB)`);
    ensureDbReady().catch(() => {});
  });

  const shutdown = async () => {
    console.log('[ComicAggregator Node] Shutting down cleanly...');
    server.close(async () => {
      try {
        await pool.end();
      } catch {
        // ignore
      }
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = app;
