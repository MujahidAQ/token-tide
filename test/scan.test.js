'use strict';
// Fixed time zone so day boundaries are deterministic.
process.env.TZ = 'America/New_York';
// Some systems (Windows) ignore TZ set at runtime, so the day-boundary times are built in
// local time: the assertions then hold in any time zone.
const at = (h, m = 0, sec = 0, ms = 0, d = 15) => new Date(2026, 0, d, h, m, sec, ms).toISOString();

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store } = require('../lib/store');
const { Scanner, localDayHour } = require('../lib/scan');

function line({ sid, cwd, ts, id, req, model = 'claude-opus-5-5', i = 0, o = 0, cw = 0, cr = 0 }) {
  const l = { type: 'assistant', sessionId: sid, timestamp: ts, uuid: id + '-u', requestId: req, message: { id, model, content: [{ type: 'text', text: 'private' }], usage: { input_tokens: i, output_tokens: o, cache_creation_input_tokens: cw, cache_read_input_tokens: cr } } };
  if (cwd) l.cwd = cwd;
  return JSON.stringify(l) + '\n';
}

function setup() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-scan-'));
  const docs = path.join(base, 'Documents');
  for (const d of ['shop-app', 'blog', 'empty-one', '.hidden']) fs.mkdirSync(path.join(docs, d), { recursive: true });
  fs.writeFileSync(path.join(docs, 'readme.txt'), 'x');
  const logs = path.join(base, 'logs');
  const enc = docs.replace(/[^a-zA-Z0-9]/g, '-');
  const shopDir = path.join(logs, enc + '-shop-app');
  fs.mkdirSync(path.join(shopDir, 's1', 'subagents'), { recursive: true });
  const shop = path.join(docs, 'shop-app');
  fs.writeFileSync(path.join(shopDir, 's1.jsonl'),
    line({ sid: 's1', cwd: shop + '/backend', ts: at(23, 59, 59, 0, 14), id: 'm1', req: 'r1', i: 1, o: 2, cw: 3, cr: 4 }) +
    line({ sid: 's1', cwd: shop + '/backend', ts: at(23, 59, 59, 500, 14), id: 'm1', req: 'r1', i: 1, o: 2, cw: 3, cr: 4 }) +
    line({ sid: 's1', cwd: shop, ts: at(0), id: 'm2', req: 'r2', i: 10, o: 20, cw: 30, cr: 40 }) +
    line({ sid: 's1', cwd: shop, ts: at(1), id: 'syn', req: 'rs', model: '<synthetic>', i: 999 }));
  fs.writeFileSync(path.join(shopDir, 's1', 'subagents', 'agent-1.jsonl'),
    line({ sid: 's1', cwd: shop, ts: at(0, 30), id: 'm3', req: 'r3', model: 'claude-haiku-5-5', o: 100 }));
  // No cwd: project comes from the encoded folder name.
  const blogDir = path.join(logs, enc + '-blog');
  fs.mkdirSync(blogDir);
  fs.writeFileSync(path.join(blogDir, 's2.jsonl'), line({ sid: 's2', ts: '2026-01-16T15:00:00.000Z', id: 'm4', req: 'r4', o: 1000 }));
  // Outside every root.
  const outDir = path.join(logs, '-tmp-tool');
  fs.mkdirSync(outDir);
  fs.writeFileSync(path.join(outDir, 's3.jsonl'), line({ sid: 's3', cwd: '/tmp/tool', ts: '2026-01-16T15:00:00.000Z', id: 'm5', req: 'r5', o: 5 }));

  const store = new Store(path.join(base, 'data'));
  fs.mkdirSync(store.dir, { recursive: true });
  fs.writeFileSync(store.settingsFile, JSON.stringify({ roots: [docs], cloudSessions: {} }));
  return { base, docs, logs, shopDir, outDir, store, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}

function totals(payload, pred = () => true) {
  let t = 0;
  payload.rows.forEach((r) => { if (pred(r)) t += r[6] + r[7] + r[8] + r[9]; });
  return t;
}
const projOf = (p, r) => p.projects[r[4]].name;

test('scan: dedupe, synthetic, subagents, projects, day boundary', async () => {
  const env = setup();
  try {
    await env.store.init();
    const sc = new Scanner({ store: env.store, logDirs: [env.logs], home: env.base, platform: process.platform });
    const p = await sc.scan();
    assert.equal(p.scan.files, 4);
    assert.equal(p.scan.responses, 5); // m1 (deduped), m2, m3, m4, m5
    assert.equal(totals(p), 10 + 100 + 100 + 1000 + 5);
    const names = p.projects.map((x) => x.name);
    assert.ok(names.includes('empty-one'), 'zero-usage project is listed');
    assert.ok(!names.includes('.hidden') && !names.includes('readme.txt'));
    assert.equal(totals(p, (r) => projOf(p, r) === 'shop-app'), 210);
    assert.equal(totals(p, (r) => projOf(p, r) === 'blog'), 1000);
    const outside = p.rows.find((r) => projOf(p, r) === 'Other folders');
    assert.equal(p.folders[outside[12]], 'tool');
    // One second apart, on either side of local midnight.
    const byDay = {};
    p.rows.forEach((r) => { const k = p.days[r[1]] + ' ' + r[2]; byDay[k] = (byDay[k] || 0) + r[6] + r[7] + r[8] + r[9]; });
    assert.equal(byDay['2026-01-14 23'], 10);
    assert.equal(byDay['2026-01-15 0'], 200);
    assert.deepEqual(localDayHour(Date.parse(at(23, 59, 59, 0, 14))), { day: '2026-01-14', hour: 23 });
    // first/last timestamps and the subagent flag (from the subagents/ path)
    const col = (k) => p.columns.indexOf(k);
    const subRows = p.rows.filter((r) => r[col('sub')] === 1);
    assert.equal(subRows.length, 1);
    assert.equal(totals({ rows: subRows }), 100);
    const s1Day0 = p.rows.filter((r) => p.sessions[r[0]] === 's1' && r[2] === 0 && r[col('sub')] === 0);
    assert.equal(s1Day0.length, 1);
    assert.equal(s1Day0[0][col('first')], Date.parse(at(0)));
    for (const r of p.rows) assert.ok(r[col('first')] <= r[col('last')]);
    // history never stores message text
    assert.ok(!fs.readFileSync(env.store.historyFile, 'utf8').includes('private'));
  } finally { env.cleanup(); }
});

test('cloud logs: deduped against local logs, cloud wins, mapped by folder name', async () => {
  const env = setup();
  try {
    await env.store.init();
    fs.writeFileSync(path.join(env.store.cloudDir, 'web.jsonl'),
      line({ sid: 's1', cwd: '/home/user/shop-app', ts: at(0), id: 'm2', req: 'r2', i: 10, o: 20, cw: 30, cr: 40 }) +
      line({ sid: 'web1', cwd: '/home/user/shop-app', ts: '2026-01-17T15:00:00.000Z', id: 'w1', req: 'rw1', o: 7 }));
    const sc = new Scanner({ store: env.store, logDirs: [env.logs], home: env.base });
    const p = await sc.scan();
    assert.equal(p.scan.responses, 6);
    assert.equal(totals(p), 1215 + 7);
    assert.equal(totals(p, (r) => r[5] === 1), 100 + 7, 'cloud copy of m2 wins');
    const web = p.rows.find((r) => p.sessions[r[0]] === 'web1');
    assert.equal(projOf(p, web), 'shop-app');
  } finally { env.cleanup(); }
});

test('tagging a session as cloud', async () => {
  const env = setup();
  try {
    await env.store.init();
    const sc = new Scanner({ store: env.store, logDirs: [env.logs], home: env.base });
    const s = await env.store.loadSettings();
    s.cloudSessions.s2 = true;
    await env.store.saveSettings(s);
    const p = await sc.scan();
    assert.equal(totals(p, (r) => r[5] === 1), 1000);
  } finally { env.cleanup(); }
});

test('history keeps sessions after their log file is deleted', async () => {
  const env = setup();
  try {
    await env.store.init();
    const sc = new Scanner({ store: env.store, logDirs: [env.logs], home: env.base });
    const before = totals(await sc.scan());
    fs.rmSync(env.outDir, { recursive: true });
    fs.rmSync(path.join(env.shopDir), { recursive: true });
    const after = await sc.scan();
    assert.equal(after.scan.files, 1);
    assert.equal(totals(after), before);
    // A fresh process reads it back from history.json.
    const fresh = await new Scanner({ store: env.store, logDirs: [env.logs], home: env.base }).scan();
    assert.equal(totals(fresh), before);
    assert.equal(totals(fresh, (r) => fresh.projects[r[4]].name === 'shop-app'), 210);
    // Live sessions are still recalculated from logs.
    const blog = fs.readdirSync(env.logs)[0];
    fs.appendFileSync(path.join(env.logs, blog, 's2.jsonl'), line({ sid: 's2', ts: '2026-01-16T16:00:00.000Z', id: 'm6', req: 'r6', o: 1 }));
    const more = await sc.scan();
    assert.equal(totals(more), before + 1);
  } finally { env.cleanup(); }
});

test('settings and history are written atomically (no temp files left)', async () => {
  const env = setup();
  try {
    await env.store.init();
    await new Scanner({ store: env.store, logDirs: [env.logs], home: env.base }).scan();
    await env.store.saveSettings({ roots: [env.docs], cloudSessions: { x: true } });
    const left = fs.readdirSync(env.store.dir).filter((f) => f.endsWith('.tmp'));
    assert.deepEqual(left, []);
    assert.deepEqual((await env.store.loadSettings()).cloudSessions, { x: true });
  } finally { env.cleanup(); }
});

test('scan: reads ~/.claude-<name> accounts and Claude folders from Settings', async () => {
  const env = setup();
  try {
    await env.store.init();
    const home = path.join(env.base, 'home');
    const company = path.join(home, '.claude-company', 'projects', 'p');
    const saved = path.join(env.base, 'elsewhere', 'claude', 'projects', 'p');
    fs.mkdirSync(company, { recursive: true });
    fs.mkdirSync(saved, { recursive: true });
    fs.writeFileSync(path.join(company, 'c1.jsonl'), line({ sid: 'c1', cwd: '/tmp/x', ts: at(9), id: 'mc', req: 'rc', o: 7 }));
    fs.writeFileSync(path.join(saved, 'e1.jsonl'), line({ sid: 'e1', cwd: '/tmp/x', ts: at(9), id: 'me', req: 're', o: 11 }));
    await env.store.saveSettings({ ...(await env.store.loadSettings()), claudeDirs: [path.join(env.base, 'elsewhere', 'claude')] });

    const sc = new Scanner({ store: env.store, home, env: {} });
    const p = await sc.scan();
    assert.equal(totals(p), 7 + 11);
    const checked = Object.fromEntries(p.scan.pathsChecked.map((d) => [d.path, d.files]));
    assert.equal(checked[path.join(home, '.claude-company', 'projects')], 1);
    assert.equal(checked[path.join(env.base, 'elsewhere', 'claude', 'projects')], 1);
    assert.equal(checked[path.join(home, '.claude', 'projects')], 0, 'default folder is still checked');
    assert.deepEqual(p.claudeDirs, [path.join(env.base, 'elsewhere', 'claude')]);
  } finally { env.cleanup(); }
});
