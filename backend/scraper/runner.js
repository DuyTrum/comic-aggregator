const fs = require('fs');
const path = require('path');
const vm = require('vm');
const axios = require('axios');
const cheerio = require('cheerio');

// Command line usage: node runner.js <extension_file_path> <method> <params_json_or_base64>
const extensionPath = process.argv[2];
const method = process.argv[3];
const paramsRaw = process.argv[4] || '';

let paramsJson = '{}';
if (paramsRaw) {
    if (paramsRaw.startsWith('{') || paramsRaw.startsWith('[')) {
        paramsJson = paramsRaw;
    } else {
        try {
            paramsJson = Buffer.from(paramsRaw, 'base64').toString('utf8');
        } catch (e) {
            paramsJson = paramsRaw;
        }
    }
}

function safeExit(stdoutMsg, stderrMsg, code) {
    if (stdoutMsg) {
        process.stdout.write(stdoutMsg + '\n', 'utf8', () => {
            if (stderrMsg) {
                process.stderr.write(stderrMsg + '\n', 'utf8', () => {
                    process.exit(code);
                });
            } else {
                process.exit(code);
            }
        });
    } else if (stderrMsg) {
        process.stderr.write(stderrMsg + '\n', 'utf8', () => {
            process.exit(code);
        });
    } else {
        process.exit(code);
    }
}

if (!extensionPath || !method) {
    safeExit(null, JSON.stringify({ error: "Missing required arguments: <extension_path> <method>" }), 1);
} else {
    try {
        const fullPath = path.resolve(extensionPath);
        if (!fs.existsSync(fullPath)) {
            safeExit(null, JSON.stringify({ error: `Extension file not found at: ${fullPath}` }), 1);
        } else {
            const code = fs.readFileSync(fullPath, 'utf8');
            const params = JSON.parse(paramsJson);

            const moduleObj = { exports: {} };

            // Context / Sandbox for VM execution
            const sandbox = {
                console: {
                    log: (...args) => {}, // Suppress console logs to keep stdout clean for JSON data
                    error: (...args) => console.error('[Sandbox Error]', ...args),
                    warn: (...args) => console.warn('[Sandbox Warning]', ...args)
                },
                axios: axios,
                cheerio: cheerio,
                module: moduleObj,
                exports: moduleObj.exports,
                require: (name) => {
                    if (name === 'axios') return axios;
                    if (name === 'cheerio') return cheerio;
                    throw new Error(`Module '${name}' is not allowed in this extension sandbox`);
                }
            };

            // Run code in isolated context
            const context = vm.createContext(sandbox);
            vm.runInContext(code, context, { filename: extensionPath });

            // Extract the extension object
            let extension = sandbox.module.exports;
            if (!extension || Object.keys(extension).length === 0) {
                extension = sandbox.exports;
            }

            if (method === 'getMetadata') {
                safeExit(JSON.stringify({ name: extension.name || 'Unknown', version: extension.version || '1.0.0' }), null, 0);
            } else if (!extension || typeof extension[method] !== 'function') {
                safeExit(null, JSON.stringify({ error: `Method '${method}' is not implemented in extension '${extensionPath}'` }), 1);
            } else {
                // Call method and print response to stdout as JSON
                extension[method](params)
                    .then(result => {
                        safeExit(JSON.stringify(result), null, 0);
                    })
                    .catch(err => {
                        safeExit(null, JSON.stringify({ error: err.message, stack: err.stack }), 1);
                    });
            }
        }
    } catch (err) {
        safeExit(null, JSON.stringify({ error: err.message, stack: err.stack }), 1);
    }
}
