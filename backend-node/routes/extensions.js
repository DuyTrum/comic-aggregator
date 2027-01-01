const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const axios = require('axios');
const { pool } = require('../db');
const { requireAdmin } = require('../auth');
const { validateExtensionCode } = require('../sandbox');
const { isSafeExternalUrl } = require('../utils');

function mapExtension(row) {
  return {
    id: row.id,
    name: row.name,
    sourceUrl: row.source_url,
    jsCode: row.js_code,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function createExtensionsRouter({ extensionsDir }) {
  const router = express.Router();
  const resolvedExtDir = path.resolve(extensionsDir);

  router.get('/', async (_req, res) => {
    try {
      const result = await pool.query('SELECT * FROM extensions ORDER BY name ASC');
      return res.json(result.rows.map(mapExtension));
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  });

  router.post('/load', requireAdmin, async (req, res) => {
    const { url } = req.body || {};
    if (!url || !String(url).trim()) {
      return res.status(400).json({ error: 'URL is required' });
    }
    if (!isSafeExternalUrl(String(url))) {
      return res.status(400).json({ error: 'Invalid or disallowed URL' });
    }

    try {
      const response = await axios.get(String(url), { timeout: 15000, responseType: 'text' });
      const jsCode = typeof response.data === 'string' ? response.data : String(response.data);

      let metadata;
      try {
        metadata = validateExtensionCode(jsCode, 'temp.js');
      } catch (e) {
        return res.status(400).json({ error: 'Invalid extension script: ' + e.message });
      }

      const rawName = metadata.name;
      const version = metadata.version || '1.0.0';
      if (!rawName || !rawName.trim() || rawName.toLowerCase() === 'unknown') {
        return res.status(400).json({ error: "Invalid metadata: 'name' is required in exports" });
      }

      const cleanName = rawName.replace(/[^a-zA-Z0-9_-]/g, '');
      const filename = `${cleanName.toLowerCase()}.js`;

      try {
        if (!fs.existsSync(resolvedExtDir)) fs.mkdirSync(resolvedExtDir, { recursive: true });
        fs.writeFileSync(path.join(resolvedExtDir, filename), jsCode, 'utf8');
      } catch {
        // Cloud serverless FS may be read-only; DB remains source of truth
      }

      const existing = await pool.query(
        'SELECT * FROM extensions WHERE source_url = $1 OR LOWER(name) = LOWER($2) LIMIT 1',
        [url, cleanName]
      );

      let saved;
      if (existing.rows.length > 0) {
        const upd = await pool.query(
          `UPDATE extensions SET name = $1, source_url = $2, js_code = $3, version = $4, updated_at = NOW()
           WHERE id = $5 RETURNING *`,
          [cleanName, url, jsCode, version, existing.rows[0].id]
        );
        saved = upd.rows[0];
      } else {
        const ins = await pool.query(
          `INSERT INTO extensions (id, name, source_url, js_code, version, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, NOW(), NOW()) RETURNING *`,
          [crypto.randomUUID(), cleanName, url, jsCode, version]
        );
        saved = ins.rows[0];
      }

      return res.json(mapExtension(saved));
    } catch (err) {
      return res.status(500).json({ error: 'Error loading extension: ' + err.message });
    }
  });

  router.put('/:id', requireAdmin, async (req, res) => {
    const { id } = req.params;
    const { jsCode } = req.body || {};

    if (!jsCode || !String(jsCode).trim()) {
      return res.status(400).json({ error: 'JavaScript code is required' });
    }

    try {
      const existing = await pool.query('SELECT * FROM extensions WHERE id = $1 LIMIT 1', [id]);
      if (existing.rows.length === 0) {
        return res.status(404).end();
      }
      const ext = existing.rows[0];

      try {
        validateExtensionCode(jsCode, `${ext.name.toLowerCase()}.js`);
      } catch (e) {
        return res.status(400).json({ error: 'Invalid script code: ' + e.message });
      }

      try {
        if (!fs.existsSync(resolvedExtDir)) fs.mkdirSync(resolvedExtDir, { recursive: true });
        fs.writeFileSync(path.join(resolvedExtDir, `${ext.name.toLowerCase()}.js`), jsCode, 'utf8');
      } catch {
        // Ignore read-only FS in serverless
      }

      const upd = await pool.query(
        'UPDATE extensions SET js_code = $1, updated_at = NOW() WHERE id = $2 RETURNING *',
        [jsCode, id]
      );
      return res.json(mapExtension(upd.rows[0]));
    } catch (err) {
      return res.status(500).json({ error: 'Failed to update extension code: ' + err.message });
    }
  });

  router.delete('/:id', requireAdmin, async (req, res) => {
    const { id } = req.params;
    try {
      const existing = await pool.query('SELECT * FROM extensions WHERE id = $1 LIMIT 1', [id]);
      if (existing.rows.length === 0) {
        return res.status(404).end();
      }
      const ext = existing.rows[0];

      try {
        const filePath = path.join(resolvedExtDir, `${ext.name.toLowerCase()}.js`);
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      } catch {
        // Ignore FS errors
      }

      await pool.query('DELETE FROM extensions WHERE id = $1', [id]);
      return res.json({ message: 'Extension deleted successfully' });
    } catch (err) {
      return res.status(500).json({ error: 'Failed to delete extension: ' + err.message });
    }
  });

  return router;
}

module.exports = createExtensionsRouter;
