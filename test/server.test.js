'use strict';
// End to end: starts the real server against a made-up home folder on this OS.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');

const SERVER = path.join(__dirname, '..', 'server.js');

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

async function start(env, args = []) {
  const port = await freePort();
  const child = spawn(process.execPath, [SERVER, '--no-open', ...args], {
    env: { ...process.env, TOKEN_TIDE_PORT: String(port), CLAUDE_CONFIG_DIR: '', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const base = `http://127.0.0.1:${port}`;
  // Ready once the first scan has been logged.
  for (let i = 0; i < 100 && !/Scanned|demo mode/.test(out); i++) await new Promise((r) => setTimeout(r, 100));
  assert.match(out, /running at/, out);
  const api = async (p, body) => {
    const res = await fetch(base + p, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Token-Tide': '1' }, body: JSON.stringify(body),
    });
    return { status: res.status, json: res.headers.get('content-type').includes('json') ? await res.json() : await res.text() };
  };
  const stop = () => new Promise((r) => { child.once('exit', r); child.kill(); });
  return { api, stop, output: () => out };
}

test('server: reads logs from the home folder, browses folders, saves settings', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-e2e-'));
  const proj = path.join(home, 'Documents', 'shop app');
  fs.mkdirSync(path.join(proj, '.git'), { recursive: true });
  fs.mkdirSync(path.join(home, 'Documents', 'blog'));
  const logDir = path.join(home, '.claude', 'projects', proj.replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(logDir, { recursive: true });
  const usage = { input_tokens: 5, output_tokens: 7, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  fs.writeFileSync(path.join(logDir, 's1.jsonl'), JSON.stringify({
    type: 'assistant', sessionId: 's1', cwd: proj, timestamp: new Date().toISOString(), requestId: 'r1', uuid: 'u1',
    message: { id: 'm1', model: 'claude-sonnet-5-5', usage },
  }) + '\n');
  // os.homedir() reads HOME on macOS/Linux and USERPROFILE on Windows.
  const srv = await start({ HOME: home, USERPROFILE: home, TOKEN_TIDE_HOME: path.join(home, '.token-tide') });
  try {
    assert.equal((await srv.api('/')).status, 200);
    const data = (await srv.api('/api/data')).json;
    assert.equal(data.rows.length, 1, srv.output());
    assert.ok(data.projects.some((p) => p.name === 'shop app'), JSON.stringify(data.projects));

    const listed = await srv.api('/api/browse', { path: path.join(home, 'Documents') });
    assert.equal(listed.status, 200);
    assert.deepEqual(listed.json.folders.map((f) => f.name), ['blog', 'shop app']);
    assert.equal(listed.json.sep, path.sep);
    assert.equal((await srv.api('/api/browse', { path: proj })).json.looksLikeProject, true);
    assert.equal((await srv.api('/api/browse', { path: path.join(home, 'missing') })).status, 404);
    assert.equal((await srv.api('/api/browse', { path: '~' })).json.path, path.resolve(home));

    const saved = await srv.api('/api/settings', { roots: [{ path: proj, mode: 'project' }] });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.json.roots, [{ path: proj, mode: 'project' }]);
    const after = (await srv.api('/api/data')).json;
    assert.deepEqual(after.projects.map((p) => p.name), ['shop app']);
    assert.ok(fs.existsSync(path.join(home, '.token-tide', 'settings.json')));

    // A second Claude account in a folder Token Tide doesn't find on its own.
    const other = path.join(home, 'work-claude');
    fs.mkdirSync(path.join(other, 'projects', 'p'), { recursive: true });
    fs.writeFileSync(path.join(other, 'projects', 'p', 's2.jsonl'), JSON.stringify({
      type: 'assistant', sessionId: 's2', cwd: proj, timestamp: new Date().toISOString(), requestId: 'r2', uuid: 'u2',
      message: { id: 'm2', model: 'claude-sonnet-5-5', usage },
    }) + '\n');
    const withDir = await srv.api('/api/settings', { claudeDirs: [other] });
    assert.deepEqual(withDir.json.claudeDirs, [other]);
    assert.deepEqual(withDir.json.roots, [{ path: proj, mode: 'project' }], 'roots kept when not sent');
    assert.ok(withDir.json.logDirs.some((d) => d.path === path.join(other, 'projects') && d.files === 1), JSON.stringify(withDir.json.logDirs));
    assert.equal((await srv.api('/api/data')).json.rows.length, 2);
    // Hidden folders show in the picker only when asked for.
    const hidden = await srv.api('/api/browse', { path: home, showHidden: true });
    assert.ok(hidden.json.folders.some((f) => f.name === '.claude'));
    assert.ok(!(await srv.api('/api/browse', { path: home })).json.folders.some((f) => f.name === '.claude'));
  } finally {
    await srv.stop();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('server: says where it looked when no logs exist', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-e2e-'));
  const srv = await start({ HOME: home, USERPROFILE: home, TOKEN_TIDE_HOME: path.join(home, '.token-tide') });
  try {
    for (let i = 0; i < 50 && !/No Claude Code logs found/.test(srv.output()); i++) await new Promise((r) => setTimeout(r, 100));
    assert.match(srv.output(), /No Claude Code logs found/);
  } finally {
    await srv.stop();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('server: demo mode serves made-up data and refuses changes', async () => {
  const srv = await start({}, ['--demo']);
  try {
    assert.ok((await srv.api('/api/data')).json.rows.length > 100);
    assert.equal((await srv.api('/api/settings', { roots: [] })).status, 403);
    assert.equal((await srv.api('/api/browse', { path: '' })).status, 403);
  } finally { await srv.stop(); }
});
