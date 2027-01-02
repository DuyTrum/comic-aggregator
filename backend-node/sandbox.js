const fs = require('fs');
const path = require('path');
const vm = require('vm');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const axios = require('axios');
const cheerio = require('cheerio');
const { pool } = require('./db');

const keepAliveHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 64, keepAliveMsecs: 30000 });
const keepAliveHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 64, keepAliveMsecs: 30000 });

// Shared keep-alive axios instance exposed to extensions for faster TCP/TLS reuse
const pooledAxios = axios.create({
  httpAgent: keepAliveHttpAgent,
  httpsAgent: keepAliveHttpsAgent,
  timeout: 15000,
});
pooledAxios.create = (cfg = {}) =>
  axios.create({
    httpAgent: keepAliveHttpAgent,
    httpsAgent: keepAliveHttpsAgent,
    timeout: 15000,
    ...cfg,
  });

const compiledCache = new Map();
const MAX_COMPILED_CACHE = 32;

function isTransientError(err) {
  if (!err) return false;
  const code = err.code || '';
  if (['ECONNRESET', 'ETIMEDOUT', 'ECONNABORTED', 'EAI_AGAIN', 'EPIPE', 'ENOTFOUND'].includes(code)) {
    return true;
  }
  const status = err.response && err.response.status;
  if (status === 429 || (status >= 500 && status <= 599)) return true;
  const msg = String(err.message || '');
  return /timeout|socket hang up|ECONNRESET|502|503|504/i.test(msg);
}

/**
 * Compile and run an extension JS source string inside a lightweight Node.js VM context.
 * Runs in-process (no child process spawn overhead -> <1ms startup, very low RAM).
 */
function loadExtensionFromCode(code, filename = 'extension.js') {
  const moduleObj = { exports: {} };

  const sandbox = {
    console: {
      log: () => {},
      error: (...args) => console.error(`[Sandbox:${filename}]`, ...args),
      warn: (...args) => console.warn(`[Sandbox:${filename}]`, ...args),
    },
    axios: pooledAxios,
    cheerio,
    URL,
    URLSearchParams,
    Buffer,
    setTimeout,
    clearTimeout,
    module: moduleObj,
    exports: moduleObj.exports,
    require: (name) => {
      if (name === 'axios') return pooledAxios;
      if (name === 'cheerio') return cheerio;
      throw new Error(`Module '${name}' is not allowed in this extension sandbox`);
    },
  };

  const context = vm.createContext(sandbox);
  vm.runInContext(code, context, { filename, timeout: 5000 });

  let ext = sandbox.module.exports;
  if (!ext || Object.keys(ext).length === 0) {
    ext = sandbox.exports;
  }
  return ext;
}

/**
 * Validate JS extension code and extract its { name, version } metadata.
 */
function validateExtensionCode(code, filename = 'temp.js') {
  const ext = loadExtensionFromCode(code, filename);
  return {
    name: (ext && ext.name) || 'Unknown',
    version: (ext && ext.version) || '1.0.0',
  };
}

/**
 * Load and cache compiled extension from disk first, falling back to PostgreSQL DB.
 */
async function getCompiledExtension(extensionsDir, extensionName) {
  const cleanName = String(extensionName || 'TruyenQQ').replace(/[^a-zA-Z0-9_-]/g, '');
  const filePath = path.resolve(extensionsDir, `${cleanName.toLowerCase()}.js`);

  if (fs.existsSync(filePath)) {
    const stat = fs.statSync(filePath);
    const cacheKey = `file:${filePath}`;
    const cached = compiledCache.get(cacheKey);
    if (cached && cached.mtimeMs === stat.mtimeMs) {
      return cached.ext;
    }

    const code = fs.readFileSync(filePath, 'utf8');
    const ext = loadExtensionFromCode(code, filePath);
    if (compiledCache.size >= MAX_COMPILED_CACHE) {
      compiledCache.delete(compiledCache.keys().next().value);
    }
    compiledCache.set(cacheKey, { mtimeMs: stat.mtimeMs, ext });
    return ext;
  }

  // Fallback to DB (e.g. cloud deployment with ephemeral filesystem)
  const result = await pool.query(
    'SELECT name, js_code FROM extensions WHERE LOWER(name) = LOWER($1) LIMIT 1',
    [cleanName]
  );
  if (result.rows.length > 0 && result.rows[0].js_code) {
    const code = result.rows[0].js_code;
    const hash = crypto.createHash('md5').update(code).digest('hex');
    const cacheKey = `db:${cleanName.toLowerCase()}`;
    const cached = compiledCache.get(cacheKey);
    if (cached && cached.hash === hash) {
      return cached.ext;
    }

    const ext = loadExtensionFromCode(code, `${cleanName.toLowerCase()}.js`);
    if (compiledCache.size >= MAX_COMPILED_CACHE) {
      compiledCache.delete(compiledCache.keys().next().value);
    }
    compiledCache.set(cacheKey, { hash, ext });
    return ext;
  }

  throw new Error(`Extension '${extensionName}' not found on disk or in database`);
}

/**
 * Execute an extension method (getLatest, search, getDetail, getPages) with automatic transient retry.
 */
async function runExtension(extensionsDir, extensionName, method, params = {}) {
  const ext = await getCompiledExtension(extensionsDir, extensionName);

  if (method === 'getMetadata') {
    return {
      name: (ext && ext.name) || 'Unknown',
      version: (ext && ext.version) || '1.0.0',
    };
  }

  if (!ext || typeof ext[method] !== 'function') {
    throw new Error(`Method '${method}' is not implemented in extension '${extensionName}'`);
  }

  let lastErr;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      return await ext[method](params);
    } catch (err) {
      lastErr = err;
      if (attempt < 2 && isTransientError(err)) {
        await new Promise((r) => setTimeout(r, 350));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

module.exports = {
  loadExtensionFromCode,
  validateExtensionCode,
  runExtension,
  keepAliveHttpAgent,
  keepAliveHttpsAgent,
};
