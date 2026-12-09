#!/usr/bin/env node
'use strict';
// Token Tide: local dashboard for Claude Code token usage.
// Serves http://127.0.0.1:4747 on localhost only.

const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const readline = require('readline');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { Store, renameRetry } = require('./lib/store');
const { Scanner } = require('./lib/scan');
const { minimalLine } = require('./lib/parse');
const { defaultRoots } = require('./lib/projects');
const { browse } = require('./lib/browse');
const { DemoScanner, DEMO_ROOT } = require('./lib/demo');
const os = require('os');

const HOST = '127.0.0.1';
const PORT = Number(process.env.TOKEN_TIDE_PORT) || 4747;
const SCAN_MS = 60_000;
const PUBLIC = path.join(__dirname, 'public');
const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
};
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
].join('; ');

// Demo mode serves made-up data and never touches ~/.claude or ~/.token-tide.
const DEMO = process.argv.includes('--demo') || process.env.TOKEN_TIDE_DEMO === '1';
const store = new Store(DEMO ? fs.mkdtempSync(path.join(os.tmpdir(), 'token-tide-demo-')) : undefined);
const scanner = DEMO ? new DemoScanner() : new Scanner({ store });

function send(res, status, body, type = 'application/json; charset=utf-8') {
  const data = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': CSP,
    'Referrer-Policy': 'no-referrer',
  });
  res.end(data);
}

async function readJsonBody(req, limit = 1_000_000) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('Body too large'), { status: 413 });
    chunks.push(c);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch {
    throw Object.assign(new Error('Invalid JSON'), { status: 400 });
  }
}

/** Stream an uploaded .jsonl, keep only the allowed fields, save atomically into cloud/. */
async function saveCloudUpload(req, rawName) {
  let name = path.basename(String(rawName || 'upload.jsonl')).replace(/[^A-Za-z0-9._-]/g, '_');
  if (!name.endsWith('.jsonl')) name += '.jsonl';
  await fsp.mkdir(store.cloudDir, { recursive: true });
  const target = path.join(store.cloudDir, name);
  const tmp = `${target}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const out = fs.createWriteStream(tmp);
  let kept = 0, skipped = 0;
  try {
    const rl = readline.createInterface({ input: req, crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line.trim()) continue;
      let o;
      try { o = JSON.parse(line); } catch { skipped++; continue; }
      const m = minimalLine(o);
      if (!m) { skipped++; continue; }
      kept++;
      if (!out.write(JSON.stringify(m) + '\n')) await new Promise((r) => out.once('drain', r));
    }
    await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
    if (kept === 0) { await fsp.rm(tmp, { force: true }); return { name, kept, skipped }; }
    await renameRetry(tmp, target);
    return { name, kept, skipped };
  } catch (err) {
    out.destroy();
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

/** Working folders Claude Code ran in, most recent first (for the folder picker). */
async function recentFolders(limit = 8) {
  const last = new Map();
  for (const b of scanner.buckets) if (b.cwd && b.last > (last.get(b.cwd) || 0)) last.set(b.cwd, b.last);
  const out = [];
  for (const [p] of [...last.entries()].sort((a, b) => b[1] - a[1])) {
    if (out.length >= limit) break;
    // Label with the parent too, so sub-folders like "src" stay recognisable.
    const label = [path.basename(path.dirname(p)), path.basename(p)].filter(Boolean).join('/') || p;
    try { if ((await fsp.stat(p)).isDirectory()) out.push({ label, path: p }); } catch { /* gone */ }
  }
  return out;
}

async function settingsView() {
  if (DEMO) return { roots: [{ path: DEMO_ROOT, mode: 'parent' }], claudeDirs: [], logDirs: [], cloudSessions: {}, defaultRoots: ['/Users/demo/Documents'], dataDir: '(demo)' };
  const s = await store.loadSettings();
  // Every log folder the last scan read, with its file count.
  const logDirs = (scanner.payload || (await scanner.scan())).scan.pathsChecked || [];
  return { ...s, logDirs, defaultRoots: defaultRoots(), dataDir: store.dir };
}

async function handle(req, res) {
  // Only answer requests addressed to this machine (blocks DNS rebinding).
  const host = String(req.headers.host || '').toLowerCase();
  if (host !== `127.0.0.1:${PORT}` && host !== `localhost:${PORT}`) return send(res, 403, { error: 'Forbidden host' });
  const url = new URL(req.url, `http://${host}`);
  const p = url.pathname;

  if (req.method === 'GET' && STATIC[p]) {
    const [file, type] = STATIC[p];
    return send(res, 200, await fsp.readFile(path.join(PUBLIC, file)), type);
  }
  const font = req.method === 'GET' && /^\/fonts\/([a-z0-9-]+\.woff2)$/.exec(p);
  if (font) {
    try { return send(res, 200, await fsp.readFile(path.join(PUBLIC, 'fonts', font[1])), 'font/woff2'); }
    catch { return send(res, 404, 'Not found', 'text/plain; charset=utf-8'); }
  }
  if (req.method === 'GET' && p === '/favicon.svg') {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="13" r="7" fill="#FFC94D"/><path d="M2 24c4-3 8-3 12 0s8 3 12 0 4-1 4-1v9H2z" fill="#4FA9C2"/></svg>';
    return send(res, 200, svg, 'image/svg+xml');
  }

  if (p.startsWith('/api/')) {
    if (req.method === 'POST' && req.headers['x-token-tide'] !== '1') return send(res, 403, { error: 'Missing header' });
    if (DEMO && req.method === 'POST' && p !== '/api/refresh') return send(res, 403, { error: 'Not available in demo mode' });
    if (req.method === 'GET' && p === '/api/data') return send(res, 200, scanner.payload || (await scanner.scan()));
    if (req.method === 'POST' && p === '/api/refresh') return send(res, 200, await scanner.scan());
    if (req.method === 'GET' && p === '/api/settings') return send(res, 200, await settingsView());
    if (req.method === 'POST' && p === '/api/settings') {
      const body = await readJsonBody(req);
      const cur = await store.loadSettings();
      const next = { ...cur };
      // Each setting changes only when the body names it.
      if ('roots' in body) next.roots = Array.isArray(body.roots) ? body.roots : null;
      if ('claudeDirs' in body) next.claudeDirs = Array.isArray(body.claudeDirs) ? body.claudeDirs : [];
      await store.saveSettings(next);
      await scanner.scan();
      return send(res, 200, await settingsView());
    }
    if (req.method === 'POST' && p === '/api/browse') {
      const body = await readJsonBody(req);
      const result = await browse(typeof body.path === 'string' ? body.path : '', { showHidden: body.showHidden === true });
      return send(res, 200, { ...result, recent: await recentFolders() });
    }
    if (req.method === 'POST' && p === '/api/session') {
      const body = await readJsonBody(req);
      if (typeof body.sessionId !== 'string' || !body.sessionId) return send(res, 400, { error: 'sessionId required' });
      const cur = await store.loadSettings();
      if (body.cloud) cur.cloudSessions[body.sessionId] = true; else delete cur.cloudSessions[body.sessionId];
      await store.saveSettings(cur);
      return send(res, 200, await scanner.scan());
    }
    if (req.method === 'POST' && p === '/api/cloud') {
      const result = await saveCloudUpload(req, url.searchParams.get('name'));
      await scanner.scan();
      return send(res, 200, result);
    }
    return send(res, 404, { error: 'Not found' });
  }
  return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
}

function openBrowser(url) {
  // WSL: open the Windows browser (WSL forwards 127.0.0.1 to Windows by default).
  const wsl = process.platform === 'linux' && (process.env.WSL_DISTRO_NAME || /microsoft/i.test(os.release()));
  const cmd = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : wsl ? ['cmd.exe', ['/c', 'start', url]]
    : ['xdg-open', [url]];
  const hint = () => console.log(`Open ${url} in your browser.`);
  // cmd.exe warns when started from a Linux folder, so run it from the Windows drive.
  const cwd = wsl && fs.existsSync('/mnt/c') ? '/mnt/c' : undefined;
  try {
    const child = spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true, windowsHide: true, cwd });
    // A missing opener (e.g. no xdg-open on a server) reports here, not as a throw.
    child.on('error', hint);
    child.unref();
  } catch { hint(); }
}

async function main() {
  await store.init();
  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (!res.headersSent) send(res, err.status || 500, { error: err.status ? err.message : 'Server error' });
      if (!err.status) console.error('Error:', err.message);
    });
  });
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') console.error(`Port ${PORT} is busy. Is Token Tide already running? Open http://${HOST}:${PORT}`);
    else console.error(err.message);
    process.exit(1);
  });
  server.listen(PORT, HOST, async () => {
    const url = `http://${HOST}:${PORT}`;
    console.log(`Token Tide is running at ${url}${DEMO ? ' (demo mode: made-up data)' : ''}`);
    const t = Date.now();
    try {
      const p = await scanner.scan();
      if (!DEMO) console.log(`Scanned ${p.scan.files} log files in ${Date.now() - t} ms (${p.scan.failedFiles} unreadable).`);
      if (!DEMO && !p.scan.files) {
        console.log(`No Claude Code logs found. Looked in:\n  ${scanner.logDirs.join('\n  ')}`);
        console.log('If your logs are elsewhere (for example inside WSL), add it under Settings → Claude folders. See the README.');
      }
    } catch (err) { console.error('First scan failed:', err.message); }
    if (!process.argv.includes('--no-open') && !process.env.TOKEN_TIDE_NO_OPEN) openBrowser(url);
  });
  setInterval(() => scanner.scan().catch((e) => console.error('Scan failed:', e.message)), SCAN_MS);
}

if (require.main === module) main();
module.exports = { handle, saveCloudUpload };
