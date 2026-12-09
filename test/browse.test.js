'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { browse, shortcuts } = require('../lib/browse');
const { cleanSettings } = require('../lib/store');

test('browse lists folders only, hides dot-folders, flags project folders', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-browse-'));
  for (const d of ['Projects/app', 'Projects/beta', 'Projects/.cache', 'Documents']) fs.mkdirSync(path.join(home, d), { recursive: true });
  fs.writeFileSync(path.join(home, 'Projects', 'notes.txt'), 'x');
  fs.writeFileSync(path.join(home, 'Projects', 'app', 'package.json'), '{}');
  try {
    fs.mkdirSync(path.join(home, '.git'));
    const top = await browse('', { home });
    assert.equal(top.looksLikeProject, false, 'home is never a single project');
    assert.equal(top.path, path.resolve(home));
    assert.deepEqual(top.folders.map((f) => f.name), ['Documents', 'Projects']);
    const proj = await browse('~/Projects', { home });
    assert.deepEqual(proj.folders.map((f) => f.name), ['app', 'beta']);
    assert.equal(proj.looksLikeProject, false);
    assert.equal(proj.parent, path.resolve(home));
    assert.equal((await browse(path.join(home, 'Projects', 'app'), { home })).looksLikeProject, true);
    await assert.rejects(browse(path.join(home, 'nope'), { home }), (e) => e.status === 404);
    await assert.rejects(browse(path.join(home, 'Projects', 'notes.txt'), { home }), (e) => e.status === 404);
    const labels = shortcuts({ home, platform: 'linux' }).map((s) => s.label);
    assert.deepEqual(labels, ['Home', 'Documents', 'Projects']);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('settings: roots accept old strings and new {path, mode} entries', () => {
  const s = cleanSettings({ roots: ['/a', { path: ' /b ', mode: 'project' }, { path: '/a', mode: 'project' }, { path: '' }, { path: '/c', mode: 'weird' }] });
  assert.deepEqual(s.roots, [{ path: '/a', mode: 'parent' }, { path: '/b', mode: 'project' }, { path: '/c', mode: 'parent' }]);
  assert.equal(cleanSettings({ roots: [] }).roots, null);
});

test('settings: Claude folders are trimmed strings without duplicates', () => {
  assert.deepEqual(cleanSettings({ claudeDirs: [' ~/.claude-a ', '~/.claude-a', '', 5, '/b'] }).claudeDirs, ['~/.claude-a', '/b']);
  assert.deepEqual(cleanSettings({}).claudeDirs, []);
});

test('browse explains a folder it has no permission to read', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-browse-'));
  const locked = path.join(home, 'locked');
  fs.mkdirSync(locked);
  fs.chmodSync(locked, 0o000);
  try {
    await assert.rejects(browse(locked, { home }), (e) => e.status === 403 && /permission/i.test(e.message));
  } finally { fs.chmodSync(locked, 0o755); fs.rmSync(home, { recursive: true, force: true }); }
});
