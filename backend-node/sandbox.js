const fs = require('fs');
const path = require('path');
const vm = require('vm');
const axios = require('axios');
const cheerio = require('cheerio');
const { pool } = require('./db');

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
    axios,
    cheerio,
    URL,
    URLSearchParams,
    Buffer,
    setTimeout,
    clearTimeout,
    module: moduleObj,
    exports: moduleObj.exports,
    require: (name) => {
      if (name === 'axios') return axios;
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
 * Load extension code from disk first, falling back to PostgreSQL DB (useful in serverless/cloud).
 */
async function getExtensionCode(extensionsDir, extensionName) {
  const cleanName = String(extensionName || 'MangaDex').replace(/[^a-zA-Z0-9_-]/g, '');
  const filePath = path.resolve(extensionsDir, `${cleanName.toLowerCase()}.js`);

  if (fs.existsSync(filePath)) {
    return {
      code: fs.readFileSync(filePath, 'utf8'),
      filename: filePath,
    };
  }

  // Fallback to DB (e.g. cloud deployment with ephemeral filesystem)
  const result = await pool.query(
    'SELECT name, js_code FROM extensions WHERE LOWER(name) = LOWER($1) LIMIT 1',
    [cleanName]
  );
  if (result.rows.length > 0 && result.rows[0].js_code) {
    return {
      code: result.rows[0].js_code,
      filename: `${cleanName.toLowerCase()}.js`,
    };
  }

  throw new Error(`Extension '${extensionName}' not found on disk or in database`);
}

/**
 * Execute an extension method (getLatest, search, getDetail, getPages).
 */
async function runExtension(extensionsDir, extensionName, method, params = {}) {
  const { code, filename } = await getExtensionCode(extensionsDir, extensionName);
  const ext = loadExtensionFromCode(code, filename);

  if (method === 'getMetadata') {
    return {
      name: (ext && ext.name) || 'Unknown',
      version: (ext && ext.version) || '1.0.0',
    };
  }

  if (!ext || typeof ext[method] !== 'function') {
    throw new Error(`Method '${method}' is not implemented in extension '${extensionName}'`);
  }

  return await ext[method](params);
}

module.exports = {
  loadExtensionFromCode,
  validateExtensionCode,
  runExtension,
};
