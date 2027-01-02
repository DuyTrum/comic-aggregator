const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const axios = require('axios');
const { runExtension, keepAliveHttpAgent, keepAliveHttpsAgent } = require('../sandbox');
const { detectImageContentType, getRefererForUrl, isSafeExternalUrl } = require('../utils');

const imageHttpClient = axios.create({
  httpAgent: keepAliveHttpAgent,
  httpsAgent: keepAliveHttpsAgent,
  responseType: 'arraybuffer',
  timeout: 15000,
  maxContentLength: 20 * 1024 * 1024, // 20MB safety cap
  validateStatus: () => true,
});

// Bounded in-memory LRU cache for proxied images (~35MB cap, safe for Render 512MB RAM)
const MAX_MEM_IMAGE_BYTES = 35 * 1024 * 1024;
const MAX_MEM_IMAGE_ENTRIES = 220;
const imageMemCache = new Map(); // url -> { buffer, contentType, size }
let imageMemBytes = 0;

function getMemImage(url) {
  const hit = imageMemCache.get(url);
  if (!hit) return null;
  // Promote to MRU
  imageMemCache.delete(url);
  imageMemCache.set(url, hit);
  return hit;
}

function setMemImage(url, buffer, contentType) {
  const size = buffer.length;
  if (size > 4 * 1024 * 1024) return; // Don't pin huge >4MB images in RAM

  const existing = imageMemCache.get(url);
  if (existing) {
    imageMemBytes -= existing.size;
    imageMemCache.delete(url);
  }

  while (
    imageMemCache.size >= MAX_MEM_IMAGE_ENTRIES ||
    (imageMemBytes + size > MAX_MEM_IMAGE_BYTES && imageMemCache.size > 0)
  ) {
    const oldestKey = imageMemCache.keys().next().value;
    const oldest = imageMemCache.get(oldestKey);
    imageMemCache.delete(oldestKey);
    if (oldest) imageMemBytes -= oldest.size;
  }

  imageMemCache.set(url, { buffer, contentType, size });
  imageMemBytes += size;
}

// Bounded TTL cache for scraper responses (browse, detail, pages)
function createTtlCache(maxEntries) {
  const store = new Map();
  return {
    get(key) {
      const entry = store.get(key);
      if (!entry) return undefined;
      if (Date.now() > entry.expiresAt) {
        store.delete(key);
        return undefined;
      }
      store.delete(key);
      store.set(key, entry);
      return entry.value;
    },
    set(key, value, ttlMs) {
      if (store.has(key)) store.delete(key);
      if (store.size >= maxEntries) {
        store.delete(store.keys().next().value);
      }
      store.set(key, { value, expiresAt: Date.now() + ttlMs });
    },
  };
}

function createProxyRouter({ extensionsDir, cacheDir, cacheTtlDays }) {
  const router = express.Router();
  const resolvedCacheDir = path.resolve(cacheDir);
  const ttlMs = (cacheTtlDays || 7) * 24 * 60 * 60 * 1000;

  const inFlightImages = new Map(); // url -> Promise<{ status, buffer?, contentType? }>
  const inFlightApi = new Map(); // key -> Promise<any>
  const browseCache = createTtlCache(80);
  const rankingsCache = createTtlCache(60);
  const detailCache = createTtlCache(200);
  const pagesCache = createTtlCache(300);
  const blockedSources = new Map(); // sourceLower -> { name, blockedAt, reason }
  const BLOCKED_TTL_MS = 10 * 60 * 1000;

  function markSourceBlocked(sourceName, reason) {
    if (!sourceName) return;
    blockedSources.set(sourceName.toLowerCase(), {
      name: sourceName,
      blockedAt: Date.now(),
      reason: reason || 'HTTP 403',
    });
  }

  function clearSourceBlocked(sourceName) {
    if (!sourceName) return;
    blockedSources.delete(sourceName.toLowerCase());
  }

  function getActiveBlockedSources() {
    const now = Date.now();
    const list = [];
    for (const [key, entry] of blockedSources.entries()) {
      if (now - entry.blockedAt > BLOCKED_TTL_MS) {
        blockedSources.delete(key);
      } else {
        list.push(entry.name);
      }
    }
    return list;
  }

  function is403Error(err) {
    if (!err) return false;
    const status = err.response && err.response.status;
    if (status === 403) return true;
    return /\b403\b|forbidden|cloudflare/i.test(String(err.message || ''));
  }

  async function coalesceApi(key, cache, ttl, fn) {
    const cached = cache.get(key);
    if (cached !== undefined) return cached;

    const inflight = inFlightApi.get(key);
    if (inflight) return inflight;

    const promise = (async () => {
      try {
        const value = await fn();
        if (value !== undefined && value !== null) {
          cache.set(key, value, ttl);
        }
        return value;
      } finally {
        inFlightApi.delete(key);
      }
    })();

    inFlightApi.set(key, promise);
    return promise;
  }

  async function fetchImageUpstream(urlStr, filePath) {
    const referer = getRefererForUrl(urlStr);
    const headers = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      Referer: referer,
      Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
    };

    let lastStatus = 502;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const response = await imageHttpClient.get(urlStr, { headers });
        lastStatus = response.status;

        if (response.status === 200 && response.data && response.data.byteLength > 0) {
          const imageBuffer = Buffer.from(response.data);
          const contentType =
            (response.headers['content-type'] || '').split(';')[0].trim() ||
            detectImageContentType(imageBuffer);

          setMemImage(urlStr, imageBuffer, contentType);

          // Persist to disk cache asynchronously so HTTP response returns immediately
          setImmediate(() => {
            try {
              if (!fs.existsSync(resolvedCacheDir)) {
                fs.mkdirSync(resolvedCacheDir, { recursive: true });
              }
              fs.writeFile(filePath, imageBuffer, () => {});
            } catch {
              // Ignore cache write failure in read-only cloud environments
            }
          });

          return { status: 200, buffer: imageBuffer, contentType };
        }

        // Don't retry permanent client errors (except 429)
        if (response.status >= 400 && response.status < 500 && response.status !== 429) {
          return { status: response.status };
        }
      } catch {
        lastStatus = 502;
      }

      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, attempt * 300));
      }
    }

    return { status: lastStatus };
  }

  router.get('/image', async (req, res) => {
    const rawUrl = req.query.url;
    const urlStr = String(rawUrl || '');
    if (!urlStr || !isSafeExternalUrl(urlStr)) {
      return res.status(400).json({ error: 'Invalid or disallowed image URL' });
    }

    const maxAgeSec = (cacheTtlDays || 7) * 24 * 60 * 60;

    try {
      // 1. Fast path: in-memory LRU cache (~0.5ms)
      const memHit = getMemImage(urlStr);
      if (memHit) {
        res.setHeader('Content-Type', memHit.contentType);
        res.setHeader('Cache-Control', `public, max-age=${maxAgeSec}, immutable`);
        return res.send(memHit.buffer);
      }

      // 2. Disk cache check
      const hash = crypto.createHash('sha256').update(urlStr).digest('hex');
      const filePath = path.join(resolvedCacheDir, hash);

      try {
        if (fs.existsSync(filePath)) {
          const stat = fs.statSync(filePath);
          if (Date.now() - stat.mtimeMs < ttlMs && stat.size > 0) {
            const imageBuffer = await fs.promises.readFile(filePath);
            const contentType = detectImageContentType(imageBuffer);
            setMemImage(urlStr, imageBuffer, contentType);
            res.setHeader('Content-Type', contentType);
            res.setHeader('Cache-Control', `public, max-age=${maxAgeSec}, immutable`);
            return res.send(imageBuffer);
          }
        }
      } catch {
        // Ignore cache read error on ephemeral/read-only FS
      }

      // 3. Coalesced upstream fetch with retries
      let pending = inFlightImages.get(urlStr);
      if (!pending) {
        pending = fetchImageUpstream(urlStr, filePath).finally(() => {
          inFlightImages.delete(urlStr);
        });
        inFlightImages.set(urlStr, pending);
      }

      const result = await pending;
      if (result.status !== 200 || !result.buffer) {
        return res.status(result.status || 502).end();
      }

      res.setHeader('Content-Type', result.contentType);
      res.setHeader('Cache-Control', `public, max-age=${maxAgeSec}, immutable`);
      return res.send(result.buffer);
    } catch {
      return res.status(500).end();
    }
  });

  router.get('/sources-status', (_req, res) => {
    const isCloudHost = Boolean(
      process.env.RENDER || process.env.VERCEL || process.env.RAILWAY_ENVIRONMENT
    );
    return res.json({
      isCloudHost,
      blockedSources: getActiveBlockedSources(),
      recommendedCloudSources: ['TruyenQQ', 'MangaPill'],
    });
  });

  router.post('/rankings', async (req, res) => {
    const body = req.body || {};
    const requestedSource = (body.source || '').trim() || 'TruyenQQ';
    const rawType = String(body.type || 'week').toLowerCase().trim();
    const validTypes = new Set(['hot', 'day', 'week', 'month', 'views', 'favorite']);
    const type = validTypes.has(rawType) ? rawType : 'week';
    const allowFallback = body.allowFallback !== false;

    const runRankForSource = async (src) => {
      const cacheKey = `rankings:${src.toLowerCase()}:${type}`;
      return coalesceApi(cacheKey, rankingsCache, 5 * 60 * 1000, async () => {
        try {
          const list = await runExtension(extensionsDir, src, 'getRankings', { type });
          clearSourceBlocked(src);
          return Array.isArray(list) ? list : [];
        } catch (err) {
          if (/not implemented/i.test(String(err.message || ''))) {
            const latest = await runExtension(extensionsDir, src, 'getLatest', {});
            clearSourceBlocked(src);
            return (latest || []).map((c, idx) => ({ ...c, rank: idx + 1 }));
          }
          throw err;
        }
      });
    };

    try {
      const items = await runRankForSource(requestedSource);
      return res.json({
        items,
        type,
        requestedSource,
        actualSource: requestedSource,
        fallbackUsed: false,
      });
    } catch (err) {
      const blocked403 = is403Error(err);
      if (blocked403) markSourceBlocked(requestedSource, err.message);
      console.error(`[Proxy/Rankings] (${requestedSource}/${type}):`, err.message);

      if (allowFallback && requestedSource.toLowerCase() !== 'truyenqq') {
        try {
          const fallbackItems = await runRankForSource('TruyenQQ');
          return res.json({
            items: fallbackItems,
            type,
            requestedSource,
            actualSource: 'TruyenQQ',
            fallbackUsed: true,
            fallbackReason: blocked403 ? 'SOURCE_BLOCKED_403' : 'SOURCE_ERROR',
          });
        } catch (fallbackErr) {
          console.error('[Proxy/Rankings] Fallback TruyenQQ failed:', fallbackErr.message);
        }
      }

      return res.status(500).json({
        error: 'Failed to load rankings: ' + err.message,
        code: blocked403 ? 'SOURCE_BLOCKED_403' : 'RANKINGS_ERROR',
        blockedSource: blocked403 ? requestedSource : undefined,
        fallbackSources: ['TruyenQQ', 'MangaPill'],
      });
    }
  });

  router.post('/browse', async (req, res) => {
    const body = req.body || {};
    const source = (body.source || '').trim() || 'TruyenQQ';
    const query = (body.query || '').trim();

    try {
      const params = {};
      if (query) params.query = query;
      if (body.status) params.status = body.status;
      if (body.genres && body.genres.length > 0) params.genres = body.genres;
      if (body.sortBy && body.sortBy !== 'latest') params.sortBy = body.sortBy;

      const hasFilters = Boolean(
        body.status || (body.genres && body.genres.length > 0) || (body.sortBy && body.sortBy !== 'latest')
      );
      const method = query || hasFilters ? 'search' : 'getLatest';
      const cacheKey = `browse:${source.toLowerCase()}:${method}:${JSON.stringify(params)}`;

      const result = await coalesceApi(cacheKey, browseCache, 2 * 60 * 1000, () =>
        runExtension(extensionsDir, source, method, method === 'search' ? params : {})
      );
      clearSourceBlocked(source);
      return res.json(result);
    } catch (err) {
      const blocked403 = is403Error(err);
      if (blocked403) markSourceBlocked(source, err.message);
      console.error(`[Proxy/Browse] (${source}):`, err.message);
      return res.status(500).json({
        error: 'Failed to browse: ' + err.message,
        code: blocked403 ? 'SOURCE_BLOCKED_403' : 'BROWSE_ERROR',
        blockedSource: blocked403 ? source : undefined,
        fallbackSources: ['TruyenQQ', 'MangaPill'],
      });
    }
  });

  router.post('/detail', async (req, res) => {
    const body = req.body || {};
    const source = (body.source || '').trim() || 'TruyenQQ';
    const comicId = body.comicId;

    try {
      const cacheKey = `detail:${source.toLowerCase()}:${comicId}`;
      const result = await coalesceApi(cacheKey, detailCache, 5 * 60 * 1000, () =>
        runExtension(extensionsDir, source, 'getDetail', { comicId })
      );
      return res.json(result);
    } catch (err) {
      console.error(`[Proxy/Detail] (${source}/${comicId}):`, err.message);
      return res.status(500).json({ error: 'Failed to load detail: ' + err.message });
    }
  });

  router.post('/chapters', async (req, res) => {
    const body = req.body || {};
    const source = (body.source || '').trim() || 'TruyenQQ';
    const comicId = body.comicId;

    try {
      const cacheKey = `detail:${source.toLowerCase()}:${comicId}`;
      const detail = await coalesceApi(cacheKey, detailCache, 5 * 60 * 1000, () =>
        runExtension(extensionsDir, source, 'getDetail', { comicId })
      );
      return res.json((detail && detail.chapters) || []);
    } catch (err) {
      console.error(`[Proxy/Chapters] (${source}/${comicId}):`, err.message);
      return res.status(500).json({ error: 'Failed to load chapters: ' + err.message });
    }
  });

  router.post('/pages', async (req, res) => {
    const body = req.body || {};
    const source = (body.source || '').trim() || 'TruyenQQ';
    const comicId = body.comicId;
    const chapterId = body.chapterId;

    try {
      const cacheKey = `pages:${source.toLowerCase()}:${chapterId}`;
      const pages = await coalesceApi(cacheKey, pagesCache, 15 * 60 * 1000, () =>
        runExtension(extensionsDir, source, 'getPages', { comicId, chapterId })
      );
      return res.json(pages || []);
    } catch (err) {
      console.error(`[Proxy/Pages] (${source}/${chapterId}):`, err.message);
      return res.status(500).json({ error: 'Failed to load pages: ' + err.message });
    }
  });

  router.get('/registry/:filename', (req, res) => {
    try {
      const safeName = path.basename(req.params.filename);
      const filePath = path.resolve(extensionsDir, 'registry', safeName);
      if (!fs.existsSync(filePath)) {
        return res.status(404).end();
      }
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.send(fs.readFileSync(filePath, 'utf8'));
    } catch {
      return res.status(500).end();
    }
  });

  return router;
}

module.exports = createProxyRouter;
