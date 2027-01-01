const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const axios = require('axios');
const { runExtension } = require('../sandbox');
const { detectImageContentType, getRefererForUrl, isSafeExternalUrl } = require('../utils');

function createProxyRouter({ extensionsDir, cacheDir, cacheTtlDays }) {
  const router = express.Router();
  const resolvedCacheDir = path.resolve(cacheDir);
  const ttlMs = (cacheTtlDays || 7) * 24 * 60 * 60 * 1000;

  router.get('/image', async (req, res) => {
    const url = req.query.url;
    if (!url || !isSafeExternalUrl(String(url))) {
      return res.status(400).json({ error: 'Invalid or disallowed image URL' });
    }

    try {
      const hash = crypto.createHash('sha256').update(String(url)).digest('hex');
      const filePath = path.join(resolvedCacheDir, hash);

      // Check local disk cache (skip gracefully if filesystem is read-only in serverless)
      let imageBuffer = null;
      let contentType = 'image/jpeg';

      try {
        if (fs.existsSync(filePath)) {
          const stat = fs.statSync(filePath);
          if (Date.now() - stat.mtimeMs < ttlMs) {
            imageBuffer = fs.readFileSync(filePath);
            contentType = detectImageContentType(imageBuffer);
          }
        }
      } catch {
        // Ignore cache read error on ephemeral/read-only FS
      }

      if (!imageBuffer) {
        const referer = getRefererForUrl(String(url));
        const response = await axios.get(String(url), {
          responseType: 'arraybuffer',
          timeout: 15000,
          maxContentLength: 20 * 1024 * 1024, // 20MB safety cap
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            Referer: referer,
            Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
          },
          validateStatus: () => true,
        });

        if (response.status !== 200) {
          return res.status(response.status).end();
        }

        imageBuffer = Buffer.from(response.data);
        contentType =
          (response.headers['content-type'] || '').split(';')[0].trim() ||
          detectImageContentType(imageBuffer);

        try {
          if (!fs.existsSync(resolvedCacheDir)) {
            fs.mkdirSync(resolvedCacheDir, { recursive: true });
          }
          fs.writeFileSync(filePath, imageBuffer);
        } catch {
          // Ignore cache write failure in read-only cloud environments
        }
      }

      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', `public, max-age=${(cacheTtlDays || 7) * 24 * 60 * 60}`);
      return res.send(imageBuffer);
    } catch (err) {
      return res.status(500).end();
    }
  });

  router.post('/browse', async (req, res) => {
    const body = req.body || {};
    const source = (body.source || '').trim() || 'MangaDex';
    const query = body.query || '';

    try {
      const params = {};
      if (query) params.query = query;
      if (body.status) params.status = body.status;
      if (body.genres) params.genres = body.genres;
      if (body.sortBy) params.sortBy = body.sortBy;

      const hasFilters = Boolean(body.status || (body.genres && body.genres.length > 0) || body.sortBy);
      const method = query.trim() || hasFilters ? 'search' : 'getLatest';
      const result = await runExtension(extensionsDir, source, method, method === 'search' ? params : {});
      return res.json(result);
    } catch (err) {
      console.error(`[Proxy/Browse] (${source}):`, err.message);
      return res.status(500).json({ error: 'Failed to browse: ' + err.message });
    }
  });

  router.post('/detail', async (req, res) => {
    const body = req.body || {};
    const source = (body.source || '').trim() || 'MangaDex';
    const comicId = body.comicId;

    try {
      const result = await runExtension(extensionsDir, source, 'getDetail', { comicId });
      return res.json(result);
    } catch (err) {
      console.error(`[Proxy/Detail] (${source}/${comicId}):`, err.message);
      return res.status(500).json({ error: 'Failed to load detail: ' + err.message });
    }
  });

  router.post('/chapters', async (req, res) => {
    const body = req.body || {};
    const source = (body.source || '').trim() || 'MangaDex';
    const comicId = body.comicId;

    try {
      const detail = await runExtension(extensionsDir, source, 'getDetail', { comicId });
      return res.json((detail && detail.chapters) || []);
    } catch (err) {
      console.error(`[Proxy/Chapters] (${source}/${comicId}):`, err.message);
      return res.status(500).json({ error: 'Failed to load chapters: ' + err.message });
    }
  });

  router.post('/pages', async (req, res) => {
    const body = req.body || {};
    const source = (body.source || '').trim() || 'MangaDex';
    const comicId = body.comicId;
    const chapterId = body.chapterId;

    try {
      const pages = await runExtension(extensionsDir, source, 'getPages', { comicId, chapterId });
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
