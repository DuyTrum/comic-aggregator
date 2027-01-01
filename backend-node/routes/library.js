const express = require('express');
const crypto = require('crypto');
const { pool } = require('../db');
const { requireAuth } = require('../auth');
const { runExtension } = require('../sandbox');
const { parseChapterNumber, stripSourcePrefix } = require('../utils');

function createLibraryRouter({ extensionsDir }) {
  const router = express.Router();

  async function buildLibraryDtos(userId) {
    const [libRes, histRes] = await Promise.all([
      pool.query('SELECT * FROM user_library WHERE user_id = $1 ORDER BY bookmarked_at DESC', [userId]),
      pool.query('SELECT * FROM reading_history WHERE user_id = $1 ORDER BY updated_at DESC', [userId]),
    ]);

    const historyMap = new Map();
    for (const h of histRes.rows) {
      const normKey = `${h.source}::${stripSourcePrefix(h.comic_id)}`;
      if (!historyMap.has(normKey)) {
        historyMap.set(normKey, h);
      }
    }

    return libRes.rows.map((item) => {
      const normKey = `${item.source_name}::${stripSourcePrefix(item.comic_id_on_source)}`;
      const history = historyMap.get(normKey);
      const lastReadChapterId = history ? history.chapter_id : null;
      const lastReadChapterTitle = history ? history.chapter_title : null;

      let hasNewChapter = false;
      if (item.latest_chapter_title && lastReadChapterTitle) {
        hasNewChapter = parseChapterNumber(item.latest_chapter_title) > parseChapterNumber(lastReadChapterTitle);
      } else if (item.latest_chapter_title && !lastReadChapterTitle) {
        hasNewChapter = true;
      }

      return {
        id: item.id,
        comicIdOnSource: item.comic_id_on_source,
        sourceName: item.source_name,
        comicTitle: item.comic_title,
        coverUrl: item.cover_url,
        latestChapterId: item.latest_chapter_id,
        latestChapterTitle: item.latest_chapter_title,
        lastCheckedAt: item.last_checked_at,
        unreadCount: item.unread_count != null ? item.unread_count : 0,
        bookmarkedAt: item.bookmarked_at,
        lastReadChapterId,
        lastReadChapterTitle,
        hasNewChapter,
      };
    });
  }

  router.get('/', requireAuth, async (req, res) => {
    try {
      const dtos = await buildLibraryDtos(req.user.id);
      return res.json(dtos);
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  router.post('/', requireAuth, async (req, res) => {
    try {
      const { comicIdOnSource, sourceName, comicTitle, coverUrl } = req.body || {};
      const existing = await pool.query(
        `SELECT id FROM user_library
         WHERE user_id = $1 AND comic_id_on_source = $2 AND source_name = $3 LIMIT 1`,
        [req.user.id, comicIdOnSource, sourceName]
      );

      if (existing.rows.length > 0) {
        await pool.query('DELETE FROM user_library WHERE id = $1', [existing.rows[0].id]);
        return res.json({ message: 'Removed from library', bookmarked: false });
      }

      await pool.query(
        `INSERT INTO user_library (id, user_id, comic_id_on_source, source_name, comic_title, cover_url, unread_count, bookmarked_at)
         VALUES ($1, $2, $3, $4, $5, $6, 0, NOW())`,
        [crypto.randomUUID(), req.user.id, comicIdOnSource, sourceName, comicTitle, coverUrl]
      );
      return res.json({ message: 'Added to library', bookmarked: true });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  router.post('/check-updates', requireAuth, async (req, res) => {
    try {
      const [libRes, histRes] = await Promise.all([
        pool.query('SELECT * FROM user_library WHERE user_id = $1', [req.user.id]),
        pool.query('SELECT * FROM reading_history WHERE user_id = $1 ORDER BY updated_at DESC', [req.user.id]),
      ]);

      const library = libRes.rows;
      if (library.length === 0) return res.json([]);

      const historyMap = new Map();
      for (const h of histRes.rows) {
        const normKey = `${h.source}::${stripSourcePrefix(h.comic_id)}`;
        if (!historyMap.has(normKey)) historyMap.set(normKey, h);
      }

      // Query scrapers in parallel (batch concurrency = 5 to keep RAM & CPU low)
      const batchSize = 5;
      for (let i = 0; i < library.length; i += batchSize) {
        const chunk = library.slice(i, i + batchSize);
        await Promise.all(
          chunk.map(async (item) => {
            try {
              const realComicId = stripSourcePrefix(item.comic_id_on_source);
              const detail = await runExtension(extensionsDir, item.source_name, 'getDetail', {
                comicId: realComicId,
              });
              const chapters = Array.isArray(detail && detail.chapters) ? [...detail.chapters] : [];

              if (chapters.length > 0) {
                chapters.sort((a, b) => parseChapterNumber(b.title) - parseChapterNumber(a.title));
                const latest = chapters[0];
                const normKey = `${item.source_name}::${realComicId}`;
                const history = historyMap.get(normKey);

                let unreadCount = chapters.length;
                if (history) {
                  const readNum = parseChapterNumber(history.chapter_title);
                  unreadCount = chapters.filter((ch) => parseChapterNumber(ch.title) > readNum).length;
                }

                await pool.query(
                  `UPDATE user_library
                   SET latest_chapter_id = $1, latest_chapter_title = $2, unread_count = $3, last_checked_at = NOW()
                   WHERE id = $4`,
                  [latest.id, latest.title, unreadCount, item.id]
                );
              } else {
                await pool.query(
                  `UPDATE user_library SET unread_count = 0, last_checked_at = NOW() WHERE id = $1`,
                  [item.id]
                );
              }
            } catch (err) {
              console.error(`[Library/CheckUpdates] Failed for ${item.comic_title}:`, err.message);
            }
          })
        );
      }

      const dtos = await buildLibraryDtos(req.user.id);
      return res.json(dtos);
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  return router;
}

module.exports = createLibraryRouter;
