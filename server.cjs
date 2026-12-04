/**
 * Startup file for hosts that load the app with require() (hPanel / LiteSpeed / Passenger).
 *
 * 1. Works from any working directory (chdir to the app folder).
 * 2. Loads the ES-module app with import() and calls start().
 * 3. If configuration or the database is wrong, it does not crash into a blank
 *    "503": it serves a short page that says what to fix (names only, never values),
 *    writes the details to storage/logs/startup-error.log, and keeps retrying the
 *    database every 30 seconds.
 */
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

process.chdir(__dirname);
// server.js checks this so it doesn't start a second time when it is the entry file.
globalThis.__appBootManaged = true;

const RETRY_MS = 30_000;
const port = (() => {
  const p = String(process.env.PORT || '3000').trim();
  return /^\d+$/.test(p) ? Number(p) : p;
})();

let fallback = null;
let problem = null;

function hintFor(err) {
  const msg = String((err && err.message) || err);
  const code = err && err.code;
  if (/Missing required production settings|Invalid environment configuration/.test(msg))
    return 'Add the missing environment variables in hPanel (Node.js app → Environment variables) or in the .env file in the app folder, then restart the app.';
  if (code === 'ER_ACCESS_DENIED_ERROR')
    return 'The database rejected the username or password: check DB_USER and DB_PASSWORD (hPanel → Databases → MySQL).';
  if (code === 'ER_BAD_DB_ERROR') return 'The database named in DB_NAME does not exist.';
  if (['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'EHOSTUNREACH'].includes(code))
    return 'Cannot reach the database server: check DB_HOST and DB_PORT (on Hostinger usually localhost and 3306).';
  if (code === 'EADDRINUSE') return 'The port is already in use: restart the app.';
  if (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND')
    return 'A package is missing: run the dependency install (npm install) and redeploy.';
  return 'See storage/logs/startup-error.log (and the host’s stderr.log) for details.';
}

/** Error text that is safe to show: config messages list variable names, never values. */
function safeMessage(err) {
  const msg = String((err && err.message) || err);
  if (/Missing required production settings|Invalid environment configuration/.test(msg))
    return msg;
  return (err && err.code) || msg.split('\n')[0].slice(0, 200);
}

function record(err) {
  problem = { message: safeMessage(err), hint: hintFor(err), at: new Date().toISOString() };
  const line = `[${problem.at}] startup failed: ${(err && err.stack) || err}\n`;
  process.stderr.write(line);
  try {
    fs.mkdirSync(path.join(__dirname, 'storage/logs'), { recursive: true });
    fs.appendFileSync(path.join(__dirname, 'storage/logs/startup-error.log'), line);
  } catch {
    /* read-only disk: stderr has it */
  }
}

const escapeHtml = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );

function showFallback() {
  if (fallback) return;
  fallback = http.createServer((req, res) => {
    const body = {
      status: 'starting',
      error: problem && problem.message,
      hint: problem && problem.hint,
    };
    if ((req.url || '').startsWith('/api/')) {
      res.writeHead(503, { 'content-type': 'application/json', 'retry-after': '30' });
      return res.end(JSON.stringify(body));
    }
    res.writeHead(503, {
      'content-type': 'text/html; charset=utf-8',
      'retry-after': '30',
      'cache-control': 'no-store',
    });
    res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><meta http-equiv="refresh" content="30">
<title>Starting up</title><style>
body{font:16px/1.5 system-ui,sans-serif;max-width:40rem;margin:4rem auto;padding:0 1rem;color:#1f2937;background:#fff}
pre{white-space:pre-wrap;background:#f3f4f6;padding:1rem;border-radius:.5rem}
@media (prefers-color-scheme:dark){body{background:#111827;color:#e5e7eb}pre{background:#1f2937}}
</style></head><body><h1>The app is not running yet</h1>
<p>${escapeHtml(problem ? problem.hint : 'Starting…')}</p>
${problem ? `<pre>${escapeHtml(problem.message)}</pre>` : ''}
<p>This page retries automatically every 30 seconds.</p></body></html>`);
  });
  fallback.on('error', (e) => process.stderr.write(`fallback page: ${e.message}\n`));
  fallback.listen(port);
}

function closeFallback() {
  if (!fallback) return Promise.resolve();
  const s = fallback;
  fallback = null;
  return new Promise((resolve) => {
    s.close(() => resolve());
    if (s.closeAllConnections) s.closeAllConnections();
  });
}

let mod = null;
async function boot() {
  try {
    if (!mod) mod = await import(pathToFileURL(path.join(__dirname, 'server.js')).href);
    await mod.start({ beforeListen: closeFallback });
    problem = null;
  } catch (err) {
    record(err);
    showFallback();
    // Configuration errors need a restart after the fix; database errors may clear on their own.
    if (mod) setTimeout(boot, RETRY_MS);
  }
}

boot();
