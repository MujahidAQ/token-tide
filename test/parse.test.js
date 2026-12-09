'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { findJsonl, parseFile, dedupe, toRecord, minimalLine, logRoots } = require('../lib/parse');

const LOGS = path.join(__dirname, 'fixtures', 'logs');
const SESS_A = path.join(LOGS, '-Users-me-Documents-shop-app', 'sess-a.jsonl');

test('finds nested subagent files', async () => {
  const files = (await findJsonl(LOGS)).map((f) => path.relative(LOGS, f).split(path.sep).join('/')).sort();
  assert.deepEqual(files, [
    '-Users-me-Documents-blog/sess-b.jsonl',
    '-Users-me-Documents-shop-app/sess-a.jsonl',
    '-Users-me-Documents-shop-app/sess-a/subagents/agent-x1.jsonl',
  ]);
});

test('skips lines without usage, bad timestamps, bad JSON and <synthetic>', async () => {
  const recs = await parseFile(SESS_A);
  // 3 copies of msg_1, msg_2, and the id-less line u8
  assert.equal(recs.length, 5);
  assert.ok(recs.every((r) => r.model !== '<synthetic>'));
  assert.ok(!recs.some((r) => r.input === 999), 'bad timestamp line must be skipped');
});

test('duplicates are counted once', async () => {
  const recs = dedupe((await parseFile(SESS_A)).map((r) => ({ ...r, origin: 'local' })));
  assert.equal(recs.length, 3);
  const one = recs.find((r) => r.key === 'msg_1|req_1');
  assert.deepEqual([one.input, one.output, one.cacheWrite, one.cacheRead], [10, 20, 300, 4000]);
});

test('missing or invalid usage fields count as 0', async () => {
  const recs = await parseFile(SESS_A);
  const m2 = recs.find((r) => r.key === 'msg_2|req_2');
  assert.deepEqual([m2.input, m2.output, m2.cacheWrite, m2.cacheRead], [0, 7, 0, 0]);
  const u8 = recs.find((r) => r.key === 'uuid:u8');
  assert.deepEqual([u8.input, u8.output, u8.cacheWrite, u8.cacheRead], [1, 2, 0, 0]);
});

test('records keep only allowed fields (no message text)', async () => {
  const recs = await parseFile(SESS_A);
  for (const r of recs) {
    assert.deepEqual(Object.keys(r).sort(), ['cacheRead', 'cacheWrite', 'cwd', 'input', 'key', 'model', 'output', 'sessionId', 'sub', 'ts']);
    assert.ok(!JSON.stringify(r).includes('hello'));
  }
});

test('key falls back to uuid when message.id and requestId are missing', () => {
  const r = toRecord({ timestamp: '2026-01-01T00:00:00Z', uuid: 'abc', message: { model: 'm', usage: {} } }, 'x');
  assert.equal(r.key, 'uuid:abc');
});

test('isSidechain marks subagent records and survives minimalLine', () => {
  const o = { timestamp: '2026-01-01T00:00:00Z', uuid: 'a', isSidechain: true, message: { model: 'm', usage: { output_tokens: 1 } } };
  assert.equal(toRecord(o, 'x').sub, true);
  assert.equal(toRecord({ ...o, isSidechain: false }, 'x').sub, false);
  assert.equal(minimalLine(o).isSidechain, true);
});

test('cloud copy wins on duplicate', () => {
  const a = { key: 'k', origin: 'local' }, b = { key: 'k', origin: 'cloud' };
  assert.equal(dedupe([a, b])[0].origin, 'cloud');
  assert.equal(dedupe([b, a])[0].origin, 'cloud');
});

test('minimalLine strips message content', () => {
  const m = minimalLine({ timestamp: 't', sessionId: 's', cwd: '/x', requestId: 'r', uuid: 'u', type: 'assistant',
    message: { id: 'i', model: 'm', content: [{ text: 'secret' }], usage: { input_tokens: 1, output_tokens: 2, service_tier: 'x' } } });
  assert.ok(!JSON.stringify(m).includes('secret'));
  assert.deepEqual(m, { timestamp: 't', message: { usage: { input_tokens: 1, output_tokens: 2 }, id: 'i', model: 'm' }, sessionId: 's', cwd: '/x', requestId: 'r', uuid: 'u' });
});

test('log roots include CLAUDE_CONFIG_DIR', () => {
  const roots = logRoots({ CLAUDE_CONFIG_DIR: '/cfg' }, '/home/me');
  assert.ok(roots.includes(path.resolve('/home/me/.claude/projects')));
  assert.ok(roots.includes(path.resolve('/home/me/.config/claude/projects')));
  assert.ok(roots.includes(path.resolve('/cfg/projects')));
});

test('log roots expand ~ and accept a projects folder directly', () => {
  const list = ['~/.claude-company', '/other/claude', '/direct/projects', ''].join(path.delimiter);
  const roots = logRoots({ CLAUDE_CONFIG_DIR: list }, '/home/me');
  assert.ok(roots.includes(path.resolve('/home/me/.claude/projects')), 'defaults are kept');
  assert.ok(roots.includes(path.resolve('/home/me/.claude-company/projects')), '~ is expanded');
  assert.ok(roots.includes(path.resolve('/other/claude/projects')));
  assert.ok(roots.includes(path.resolve('/direct/projects')), 'a projects folder is used as is');
  assert.equal(roots.length, 5);
});

test('log roots drop duplicates across variables', () => {
  const roots = logRoots({ CLAUDE_CONFIG_DIR: '/home/me/.claude' }, '/home/me', ['~/.claude']);
  assert.equal(roots.length, 2);
});

test('log roots include Claude folders saved in Settings', () => {
  const roots = logRoots({}, '/home/me', ['~/.claude-work', '/x/claude', ' ']);
  assert.ok(roots.includes(path.resolve('/home/me/.claude-work/projects')));
  assert.ok(roots.includes(path.resolve('/x/claude/projects')));
  assert.equal(roots.length, 4);
});

test('finds ~/.claude-<name> account folders that have logs', async () => {
  const fs = require('fs');
  const os = require('os');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-accts-'));
  try {
    fs.mkdirSync(path.join(home, '.claude-company', 'projects'), { recursive: true });
    fs.mkdirSync(path.join(home, '.claude.personal', 'projects'), { recursive: true });
    fs.mkdirSync(path.join(home, '.claude-empty')); // no projects folder
    fs.mkdirSync(path.join(home, '.claude', 'projects'), { recursive: true }); // default, listed elsewhere
    fs.mkdirSync(path.join(home, '.claudex', 'projects'), { recursive: true }); // not a Claude account name
    fs.writeFileSync(path.join(home, '.claude.json'), '{}');
    const { findClaudeDirs } = require('../lib/parse');
    assert.deepEqual(await findClaudeDirs(home), [
      path.join(home, '.claude-company', 'projects'),
      path.join(home, '.claude.personal', 'projects'),
    ]);
    assert.deepEqual(await findClaudeDirs(path.join(home, 'missing')), []);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
