const express = require('express');
const fs = require('fs');
const path = require('path');
const { pool } = require('../db');
const { requireAdmin } = require('../auth');

function createAdminRouter({ cacheDir }) {
  const router = express.Router();
  const resolvedCacheDir = path.resolve(cacheDir);

  router.use(requireAdmin);

  function walkFiles(dir) {
    if (!fs.existsSync(dir)) return [];
    const results = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        results.push(...walkFiles(full));
      } else if (entry.isFile()) {
        results.push(full);
      }
    }
    return results;
  }

  router.get('/cache/stats', (_req, res) => {
    try {
      const files = walkFiles(resolvedCacheDir);
      let totalBytes = 0;
      for (const file of files) {
        try {
          totalBytes += fs.statSync(file).size;
        } catch {
          // ignore
        }
      }
      const sizeMb = Math.round((totalBytes / (1024 * 1024)) * 100) / 100;
      return res.json({ fileCount: files.length, sizeMb });
    } catch (err) {
      return res.status(500).json({ error: 'Lỗi khi đọc thống kê cache: ' + err.message });
    }
  });

  router.post('/cache/clear', (_req, res) => {
    try {
      const files = walkFiles(resolvedCacheDir);
      let totalBytes = 0;
      for (const file of files) {
        try {
          totalBytes += fs.statSync(file).size;
          fs.unlinkSync(file);
        } catch {
          // ignore
        }
      }
      const sizeClearedMb = Math.round((totalBytes / (1024 * 1024)) * 100) / 100;
      return res.json({
        message: 'Đã xóa toàn bộ cache hình ảnh thành công!',
        filesDeleted: files.length,
        sizeClearedMb,
      });
    } catch (err) {
      return res.status(500).json({ error: 'Lỗi khi xóa cache: ' + err.message });
    }
  });

  router.get('/users', async (_req, res) => {
    try {
      // Explicitly omit password_hash for security
      const result = await pool.query(
        'SELECT id, username, email, role, created_at FROM users ORDER BY created_at DESC'
      );
      return res.json(
        result.rows.map((u) => ({
          id: u.id,
          username: u.username,
          email: u.email,
          role: u.role || 'USER',
          createdAt: u.created_at,
        }))
      );
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  router.put('/users/:id/role', async (req, res) => {
    const { id } = req.params;
    const { role } = req.body || {};
    if (role !== 'USER' && role !== 'ADMIN') {
      return res.status(400).json({ error: 'Invalid role: must be USER or ADMIN' });
    }

    try {
      const existing = await pool.query('SELECT id, username, email, role, created_at FROM users WHERE id = $1 LIMIT 1', [id]);
      if (existing.rows.length === 0) return res.status(404).end();
      const user = existing.rows[0];

      if (user.username === 'admin' && role === 'USER') {
        return res.status(400).json({ error: 'Cannot demote the primary seeded admin user!' });
      }

      const upd = await pool.query(
        'UPDATE users SET role = $1 WHERE id = $2 RETURNING id, username, email, role, created_at',
        [role, id]
      );
      const u = upd.rows[0];
      return res.json({
        id: u.id,
        username: u.username,
        email: u.email,
        role: u.role,
        createdAt: u.created_at,
      });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  router.delete('/users/:id', async (req, res) => {
    const { id } = req.params;
    try {
      const existing = await pool.query('SELECT id, username FROM users WHERE id = $1 LIMIT 1', [id]);
      if (existing.rows.length === 0) return res.status(404).end();
      if (existing.rows[0].username === 'admin') {
        return res.status(400).json({ error: 'Cannot delete the primary seeded admin user!' });
      }

      await pool.query('DELETE FROM users WHERE id = $1', [id]);
      return res.json({ message: 'User deleted successfully' });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  return router;
}

module.exports = createAdminRouter;
