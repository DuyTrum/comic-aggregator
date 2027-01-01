const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const rawConnectionString = process.env.DATABASE_URL || '';
const isSslRequired =
  rawConnectionString &&
  (rawConnectionString.includes('sslmode=require') ||
    rawConnectionString.includes('neon.tech') ||
    process.env.PGSSLMODE === 'require');

// Strip sslmode query param so pg uses our explicit ssl config without deprecation warning
const connectionString = rawConnectionString
  .replace(/([?&])sslmode=[^&]+&?/i, '$1')
  .replace(/([?&])channel_binding=[^&]+&?/i, '$1')
  .replace(/[?&]$/, '');

const pool = new Pool({
  connectionString,
  ssl: isSslRequired ? { rejectUnauthorized: false } : false,
  max: 5, // Keep memory footprint minimal
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 15000,
});

pool.on('error', (err) => {
  console.error('[DB] Unexpected idle client error:', err.message);
});

async function ensureSchema() {
  // Single round-trip multi-statement DDL for minimal startup latency to Neon Cloud
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id VARCHAR(255) PRIMARY KEY,
      username VARCHAR(255) UNIQUE NOT NULL,
      email VARCHAR(255) UNIQUE NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      role VARCHAR(255) DEFAULT 'USER',
      created_at TIMESTAMP DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS extensions (
      id VARCHAR(255) PRIMARY KEY,
      name VARCHAR(255) UNIQUE NOT NULL,
      source_url VARCHAR(255),
      js_code TEXT,
      version VARCHAR(255),
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS user_library (
      id VARCHAR(255) PRIMARY KEY,
      user_id VARCHAR(255),
      comic_id_on_source VARCHAR(255),
      source_name VARCHAR(255),
      comic_title VARCHAR(255),
      cover_url VARCHAR(2048),
      latest_chapter_id VARCHAR(1024),
      latest_chapter_title VARCHAR(1024),
      last_checked_at TIMESTAMP,
      unread_count INTEGER DEFAULT 0,
      bookmarked_at TIMESTAMP DEFAULT NOW(),
      CONSTRAINT user_comic_idx UNIQUE (user_id, comic_id_on_source, source_name)
    );
    CREATE TABLE IF NOT EXISTS reading_history (
      id VARCHAR(255) PRIMARY KEY,
      user_id VARCHAR(255),
      comic_id VARCHAR(255),
      comic_title VARCHAR(255),
      comic_cover VARCHAR(2048),
      source VARCHAR(255),
      chapter_id VARCHAR(255),
      chapter_title VARCHAR(255),
      scroll_position INTEGER,
      tags VARCHAR(1024),
      updated_at TIMESTAMP DEFAULT NOW(),
      CONSTRAINT user_history_idx UNIQUE (user_id, comic_id, source)
    );
    CREATE TABLE IF NOT EXISTS downloaded_chapters (
      id VARCHAR(255) PRIMARY KEY,
      comic_id VARCHAR(255),
      comic_title VARCHAR(255),
      comic_cover VARCHAR(2048),
      source VARCHAR(255),
      chapter_id VARCHAR(255),
      chapter_title VARCHAR(255),
      status VARCHAR(255),
      downloaded_pages INTEGER,
      total_pages INTEGER,
      downloaded_at TIMESTAMP,
      CONSTRAINT comic_chapter_idx UNIQUE (comic_id, chapter_id)
    );
  `);
}

async function seedAdminUser() {
  const existing = await pool.query('SELECT id FROM users WHERE username = $1', ['admin']);
  if (existing.rows.length === 0) {
    const hash = await bcrypt.hash('admin123', 10);
    await pool.query(
      `INSERT INTO users (id, username, email, password_hash, role, created_at)
       VALUES ($1, $2, $3, $4, $5, NOW())`,
      [crypto.randomUUID(), 'admin', 'admin@comicaggregator.com', hash, 'ADMIN']
    );
    console.log('[Seeder] Admin user seeded (admin / admin123)');
  }
}

async function seedExtensions(extensionsDir) {
  const resolvedDir = path.resolve(extensionsDir);
  if (!fs.existsSync(resolvedDir)) return;

  const diskJsFiles = fs.readdirSync(resolvedDir).filter((f) => f.endsWith('.js'));
  if (diskJsFiles.length === 0) return;

  const builtins = [
    { name: 'MangaDex', filename: 'mangadex.js', version: '1.0.0' },
    { name: 'TruyenQQ', filename: 'truyenqq.js', version: '1.0.0' },
    { name: 'NetTruyen', filename: 'nettruyen.js', version: '1.0.0' },
    { name: 'NhatTruyen', filename: 'nhattruyen.js', version: '1.0.0' },
    { name: 'DocTruyen3Q', filename: 'doctruyen3q.js', version: '1.0.0' },
    { name: 'FoxTruyen', filename: 'foxtruyen.js', version: '1.1.0' },
    { name: 'MangaPill', filename: 'mangapill.js', version: '1.0.0' },
  ];

  // Single SELECT to inspect all current extensions in DB
  const dbExts = await pool.query('SELECT id, name, js_code, source_url FROM extensions');
  const byLowerName = new Map(dbExts.rows.map((r) => [r.name.toLowerCase(), r]));
  const tasks = [];

  for (const ext of dbExts.rows) {
    const filePath = path.join(resolvedDir, `${ext.name.toLowerCase()}.js`);
    if (ext.source_url && ext.source_url.startsWith('local://') && !fs.existsSync(filePath)) {
      tasks.push(pool.query('DELETE FROM extensions WHERE id = $1', [ext.id]));
    }
  }

  for (const item of builtins) {
    const filePath = path.join(resolvedDir, item.filename);
    if (!fs.existsSync(filePath)) continue;

    const jsCode = fs.readFileSync(filePath, 'utf8');
    const existing = byLowerName.get(item.name.toLowerCase());

    if (!existing) {
      tasks.push(
        pool.query(
          `INSERT INTO extensions (id, name, source_url, js_code, version, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, NOW(), NOW())`,
          [crypto.randomUUID(), item.name, `local://${item.filename}`, jsCode, item.version]
        )
      );
    } else if (existing.js_code !== jsCode) {
      tasks.push(
        pool.query(
          `UPDATE extensions SET js_code = $1, version = $2, updated_at = NOW() WHERE id = $3`,
          [jsCode, item.version, existing.id]
        )
      );
    }
  }

  if (tasks.length > 0) {
    await Promise.all(tasks);
  }
}

async function initDatabase(extensionsDir) {
  await ensureSchema();
  await Promise.all([
    seedAdminUser(),
    extensionsDir ? seedExtensions(extensionsDir) : Promise.resolve(),
  ]);
}

module.exports = {
  pool,
  initDatabase,
};
