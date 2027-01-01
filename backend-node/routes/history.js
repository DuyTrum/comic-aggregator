const express = require('express');
const crypto = require('crypto');
const { pool } = require('../db');
const { requireAuth } = require('../auth');
const { parseChapterNumber, stripSourcePrefix } = require('../utils');

const router = express.Router();

function mapHistory(row) {
  return {
    id: row.id,
    userId: row.user_id,
    comicId: row.comic_id,
    comicTitle: row.comic_title,
    comicCover: row.comic_cover,
    source: row.source,
    chapterId: row.chapter_id,
    chapterTitle: row.chapter_title,
    scrollPosition: row.scroll_position,
    tags: row.tags,
    updatedAt: row.updated_at,
  };
}

router.get('/', requireAuth, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM reading_history WHERE user_id = $1 ORDER BY updated_at DESC',
      [req.user.id]
    );
    return res.json(result.rows.map(mapHistory));
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.post('/', requireAuth, async (req, res) => {
  try {
    const payload = req.body || {};
    const comicId = payload.comicId;
    const source = payload.source;
    const comicTitle = payload.comicTitle || '';
    const comicCover = payload.comicCover || '';
    const chapterId = payload.chapterId != null ? payload.chapterId : payload.lastChapterId;
    const chapterTitle = payload.chapterTitle != null ? payload.chapterTitle : payload.lastChapterTitle;
    const tags = payload.tags || '';

    let scrollPosition = null;
    const rawScroll = payload.scrollPosition != null ? payload.scrollPosition : payload.currentPage;
    if (typeof rawScroll === 'number' && !Number.isNaN(rawScroll)) {
      scrollPosition = Math.round(rawScroll);
    }

    const existing = await pool.query(
      'SELECT * FROM reading_history WHERE user_id = $1 AND comic_id = $2 AND source = $3 LIMIT 1',
      [req.user.id, comicId, source]
    );

    if (existing.rows.length > 0) {
      const row = existing.rows[0];
      await pool.query(
        `UPDATE reading_history
         SET chapter_id = $1,
             chapter_title = $2,
             scroll_position = $3,
             comic_title = $4,
             comic_cover = $5,
             tags = $6,
             updated_at = NOW()
         WHERE id = $7`,
        [
          chapterId,
          chapterTitle,
          scrollPosition,
          comicTitle || row.comic_title,
          comicCover || row.comic_cover,
          tags || row.tags,
          row.id,
        ]
      );
    } else {
      await pool.query(
        `INSERT INTO reading_history
         (id, user_id, comic_id, comic_title, comic_cover, source, chapter_id, chapter_title, scroll_position, tags, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())`,
        [
          crypto.randomUUID(),
          req.user.id,
          comicId,
          comicTitle,
          comicCover,
          source,
          chapterId,
          chapterTitle,
          scrollPosition,
          tags,
        ]
      );
    }

    // Sync unreadCount in user_library (match either raw or prefixed comicId)
    const strippedId = stripSourcePrefix(comicId);
    const prefixedId = `${source}::${strippedId}`;
    const libRes = await pool.query(
      `SELECT id, latest_chapter_title FROM user_library
       WHERE user_id = $1 AND source_name = $2 AND (comic_id_on_source = $3 OR comic_id_on_source = $4)
       LIMIT 1`,
      [req.user.id, source, comicId, prefixedId]
    );

    if (libRes.rows.length > 0) {
      const libItem = libRes.rows[0];
      if (!libItem.latest_chapter_title || parseChapterNumber(chapterTitle) >= parseChapterNumber(libItem.latest_chapter_title)) {
        await pool.query('UPDATE user_library SET unread_count = 0 WHERE id = $1', [libItem.id]);
      }
    }

    return res.json({ message: 'History updated successfully' });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const del = await pool.query(
      'DELETE FROM reading_history WHERE user_id = $1 AND (id = $2 OR comic_id = $2)',
      [req.user.id, id]
    );
    if (del.rowCount > 0) {
      return res.json({ message: 'History item deleted successfully' });
    }
    return res.status(404).end();
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

router.delete('/', requireAuth, async (req, res) => {
  try {
    await pool.query('DELETE FROM reading_history WHERE user_id = $1', [req.user.id]);
    return res.json({ message: 'All history cleared successfully' });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

module.exports = router;
