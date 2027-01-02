const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const axios = require('axios');
const { pool } = require('../db');
const { runExtension, keepAliveHttpAgent, keepAliveHttpsAgent } = require('../sandbox');
const {
  stripSourcePrefix,
  sanitizePath,
  detectImageContentType,
  getRefererForUrl,
} = require('../utils');

function mapDownload(row) {
  return {
    id: row.id,
    comicId: row.comic_id,
    comicTitle: row.comic_title,
    comicCover: row.comic_cover,
    source: row.source,
    chapterId: row.chapter_id,
    chapterTitle: row.chapter_title,
    status: row.status,
    downloadedPages: row.downloaded_pages,
    totalPages: row.total_pages,
    downloadedAt: row.downloaded_at,
  };
}

function createDownloadRouter({ extensionsDir, downloadDir }) {
  const router = express.Router();
  const resolvedDownloadDir = path.resolve(downloadDir);

  async function downloadImageWithRetry(url, retries = 3) {
    const referer = getRefererForUrl(url);
    for (let attempt = 1; attempt <= retries; attempt++) {
      try {
        const res = await axios.get(url, {
          httpAgent: keepAliveHttpAgent,
          httpsAgent: keepAliveHttpsAgent,
          responseType: 'arraybuffer',
          timeout: 15000,
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
            Referer: referer,
            Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
          },
          validateStatus: () => true,
        });
        if (res.status === 200) {
          return Buffer.from(res.data);
        }
      } catch (err) {
        console.warn(`[Download] Retry ${attempt} failed for ${url}: ${err.message}`);
      }
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, attempt * 300));
      }
    }
    return null;
  }

  async function startDownloadProcess(chapter) {
    try {
      await pool.query("UPDATE downloaded_chapters SET status = 'DOWNLOADING' WHERE id = $1", [chapter.id]);
      const realComicId = stripSourcePrefix(chapter.comic_id);
      const pageUrls = await runExtension(extensionsDir, chapter.source, 'getPages', {
        comicId: realComicId,
        chapterId: chapter.chapter_id,
      });

      if (!Array.isArray(pageUrls) || pageUrls.length === 0) {
        throw new Error('No pages found for chapter');
      }

      await pool.query('UPDATE downloaded_chapters SET total_pages = $1 WHERE id = $2', [
        pageUrls.length,
        chapter.id,
      ]);

      const chapterDir = path.join(
        resolvedDownloadDir,
        sanitizePath(chapter.source),
        sanitizePath(chapter.comic_id),
        sanitizePath(chapter.chapter_id)
      );
      fs.mkdirSync(chapterDir, { recursive: true });

      let downloadedCount = 0;
      let nextIdx = 0;
      const concurrency = Math.min(4, pageUrls.length);
      const workers = Array.from({ length: concurrency }, async () => {
        while (nextIdx < pageUrls.length) {
          const i = nextIdx++;
          const bytes = await downloadImageWithRetry(pageUrls[i], 3);
          if (!bytes) throw new Error(`Failed to download page ${i}`);
          await fs.promises.writeFile(path.join(chapterDir, `page_${i}`), bytes);
          downloadedCount++;
          if (downloadedCount % 3 === 0 || downloadedCount === pageUrls.length) {
            await pool.query('UPDATE downloaded_chapters SET downloaded_pages = $1 WHERE id = $2', [
              downloadedCount,
              chapter.id,
            ]);
          }
        }
      });
      await Promise.all(workers);

      await pool.query(
        "UPDATE downloaded_chapters SET status = 'COMPLETED', downloaded_at = NOW() WHERE id = $1",
        [chapter.id]
      );
    } catch (err) {
      console.error(`[Download] Failed chapter ${chapter.chapter_id}:`, err.message);
      await pool.query("UPDATE downloaded_chapters SET status = 'FAILED' WHERE id = $1", [chapter.id]);
    }
  }

  router.get('/list', async (_req, res) => {
    try {
      const result = await pool.query('SELECT * FROM downloaded_chapters ORDER BY downloaded_at DESC');
      return res.json(result.rows.map(mapDownload));
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  router.get('/status/:chapterId', async (req, res) => {
    try {
      const result = await pool.query(
        'SELECT * FROM downloaded_chapters WHERE chapter_id = $1 LIMIT 1',
        [req.params.chapterId]
      );
      if (result.rows.length === 0) {
        return res.json({ status: 'NOT_DOWNLOADED' });
      }
      return res.json(mapDownload(result.rows[0]));
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  router.get('/comic/:comicId', async (req, res) => {
    try {
      const result = await pool.query('SELECT * FROM downloaded_chapters WHERE comic_id = $1', [
        req.params.comicId,
      ]);
      return res.json(result.rows.map(mapDownload));
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  router.post('/chapter', async (req, res) => {
    try {
      const { comicId, comicTitle, comicCover, source, chapterId, chapterTitle } = req.body || {};
      if (!comicId || !chapterId || !source) {
        return res.status(400).json({ error: 'Missing required fields' });
      }

      const existing = await pool.query(
        'SELECT * FROM downloaded_chapters WHERE comic_id = $1 AND chapter_id = $2 LIMIT 1',
        [comicId, chapterId]
      );

      if (
        existing.rows.length > 0 &&
        (existing.rows[0].status === 'COMPLETED' || existing.rows[0].status === 'DOWNLOADING')
      ) {
        return res.json(mapDownload(existing.rows[0]));
      }

      let chapterRow;
      if (existing.rows.length > 0) {
        const upd = await pool.query(
          `UPDATE downloaded_chapters
           SET status = 'PENDING', downloaded_pages = 0, downloaded_at = NOW()
           WHERE id = $1 RETURNING *`,
          [existing.rows[0].id]
        );
        chapterRow = upd.rows[0];
      } else {
        const ins = await pool.query(
          `INSERT INTO downloaded_chapters
           (id, comic_id, comic_title, comic_cover, source, chapter_id, chapter_title, status, downloaded_pages, total_pages, downloaded_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'PENDING', 0, 0, NOW()) RETURNING *`,
          [crypto.randomUUID(), comicId, comicTitle, comicCover, source, chapterId, chapterTitle]
        );
        chapterRow = ins.rows[0];
      }

      // Fire background async download without blocking HTTP response
      setImmediate(() => startDownloadProcess(chapterRow));
      return res.json(mapDownload(chapterRow));
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  router.delete('/:chapterId', async (req, res) => {
    try {
      const result = await pool.query(
        'SELECT * FROM downloaded_chapters WHERE chapter_id = $1 LIMIT 1',
        [req.params.chapterId]
      );
      if (result.rows.length === 0) {
        return res.status(404).end();
      }
      const ch = result.rows[0];
      const chapterDir = path.join(
        resolvedDownloadDir,
        sanitizePath(ch.source),
        sanitizePath(ch.comic_id),
        sanitizePath(ch.chapter_id)
      );
      if (fs.existsSync(chapterDir)) {
        fs.rmSync(chapterDir, { recursive: true, force: true });
      }
      await pool.query('DELETE FROM downloaded_chapters WHERE id = $1', [ch.id]);
      return res.json({ message: 'Chapter deleted successfully' });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  router.get('/image/:chapterId/:pageIndex', async (req, res) => {
    try {
      const result = await pool.query(
        'SELECT * FROM downloaded_chapters WHERE chapter_id = $1 LIMIT 1',
        [req.params.chapterId]
      );
      if (result.rows.length === 0) {
        return res.status(404).end();
      }
      const ch = result.rows[0];
      const pageIndex = parseInt(req.params.pageIndex, 10);
      if (Number.isNaN(pageIndex) || pageIndex < 0) {
        return res.status(400).end();
      }

      const filePath = path.join(
        resolvedDownloadDir,
        sanitizePath(ch.source),
        sanitizePath(ch.comic_id),
        sanitizePath(ch.chapter_id),
        `page_${pageIndex}`
      );
      if (!fs.existsSync(filePath)) {
        return res.status(404).end();
      }

      const buf = fs.readFileSync(filePath);
      res.setHeader('Content-Type', detectImageContentType(buf));
      res.setHeader('Cache-Control', 'public, max-age=604800');
      return res.send(buf);
    } catch {
      return res.status(500).end();
    }
  });

  return router;
}

module.exports = createDownloadRouter;
