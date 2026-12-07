'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { makeResolver, listProjects, norm, defaultRoots } = require('../lib/projects');

const macProjects = [
  { id: '/users/me/documents/shop-app', name: 'shop-app', root: '/Users/me/Documents', path: '/Users/me/Documents/shop-app' },
  { id: '/users/me/documents/blog', name: 'blog', root: '/Users/me/Documents', path: '/Users/me/Documents/blog' },
];
const mac = makeResolver({ roots: ['/Users/me/Documents'], projects: macProjects, platform: 'darwin' });

test('first folder below the root is the project', () => {
  assert.deepEqual(mac({ cwd: '/Users/me/Documents/shop-app/backend' }), { id: '/users/me/documents/shop-app', name: 'shop-app' });
  assert.deepEqual(mac({ cwd: '/Users/me/Documents/shop-app' }), { id: '/users/me/documents/shop-app', name: 'shop-app' });
});

test('case-insensitive on macOS', () => {
  assert.equal(mac({ cwd: '/users/ME/documents/Shop-App/src' }).name, 'shop-app');
});

test('case-sensitive on Linux', () => {
  const lin = makeResolver({ roots: ['/home/me/Documents'], projects: [], platform: 'linux' });
  assert.equal(lin({ cwd: '/home/me/documents/x' }).id, '__outside__');
  assert.equal(lin({ cwd: '/home/me/Documents/x/y' }).name, 'x');
});

test('work outside every root keeps the real folder as subtitle', () => {
  assert.deepEqual(mac({ cwd: '/Users/me/scratch/tool' }), { id: '__outside__', name: 'Other folders', folder: 'tool' });
  // a sibling folder whose name only starts with the root is not inside it
  assert.equal(mac({ cwd: '/Users/me/Documents2/x' }).id, '__outside__');
});

test('Windows-style paths', () => {
  const projects = [{ id: 'c:/users/me/documents/shop-app', name: 'shop-app', root: 'C:/Users/me/Documents', path: 'C:/Users/me/Documents/shop-app' }];
  const win = makeResolver({ roots: ['C:\\Users\\me\\Documents', 'C:\\Users\\me\\OneDrive\\Documents'], projects, platform: 'win32' });
  assert.equal(win({ cwd: 'C:\\Users\\me\\Documents\\shop-app\\api' }).name, 'shop-app');
  assert.equal(win({ cwd: 'c:\\users\\ME\\documents\\SHOP-APP' }).name, 'shop-app');
  assert.equal(win({ cwd: 'C:\\Users\\me\\OneDrive\\Documents\\notes\\x' }).name, 'notes');
  assert.equal(win({ cwd: 'D:\\work\\thing' }).folder, 'thing');
  assert.equal(norm('C:\\a\\\\b\\'), 'C:/a/b');
});

test('longest matching root wins', () => {
  const r = makeResolver({ roots: ['/Users/me/Documents', '/Users/me/Documents/Projects'], projects: [], platform: 'darwin' });
  assert.equal(r({ cwd: '/Users/me/Documents/Projects/app/src' }).name, 'app');
  assert.equal(r({ cwd: '/Users/me/Documents/notes' }).name, 'notes');
});

test('no cwd: match the encoded log folder name, else Unknown', () => {
  assert.equal(mac({ encDir: '-Users-me-Documents-blog' }).name, 'blog');
  assert.equal(mac({ encDir: '-Users-me-Documents-shop-app-backend' }).name, 'shop-app');
  assert.equal(mac({ encDir: '-Users-me-elsewhere' }).id, '__unknown__');
  assert.equal(mac({}).id, '__unknown__');
});

test('cloud cwd outside Documents maps by last folder name', () => {
  assert.equal(mac({ cwd: '/home/user/shop-app', cloud: true }).name, 'shop-app');
  assert.equal(mac({ cwd: '/home/user/shop-app', cloud: false }).id, '__outside__');
  assert.equal(mac({ cwd: '/home/user/unknown-repo', cloud: true }).id, '__outside__');
});

test('lists every top-level folder, skipping hidden folders and files', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-root-'));
  for (const d of ['alpha', 'beta', '.hidden', 'Projects']) fs.mkdirSync(path.join(root, d));
  fs.writeFileSync(path.join(root, 'file.txt'), 'x');
  const sub = path.join(root, 'Projects');
  fs.mkdirSync(path.join(sub, 'gamma'));
  try {
    const one = (await listProjects([root])).map((p) => p.name).sort();
    assert.deepEqual(one, ['Projects', 'alpha', 'beta']);
    // When a folder is itself a root, list its children instead of it.
    const two = (await listProjects([root, sub])).map((p) => p.name).sort();
    assert.deepEqual(two, ['alpha', 'beta', 'gamma']);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a single-project root is one project, wherever it lives', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tt-single-'));
  const app = path.join(base, 'clients', 'acme-site');
  fs.mkdirSync(path.join(app, 'src'), { recursive: true });
  fs.mkdirSync(path.join(base, 'docs', 'blog'), { recursive: true });
  try {
    const roots = [{ path: app, mode: 'project' }, { path: path.join(base, 'docs'), mode: 'parent' }, { path: path.join(base, 'gone'), mode: 'project' }];
    const projects = await listProjects(roots, { platform: 'linux' });
    assert.deepEqual(projects.map((p) => p.name).sort(), ['acme-site', 'blog'], 'missing single-project folder is skipped');
    const r = makeResolver({ roots, projects, platform: 'linux' });
    assert.equal(r({ cwd: app }).name, 'acme-site');
    assert.equal(r({ cwd: path.join(app, 'src') }).name, 'acme-site', 'sub-folders belong to the project');
    assert.equal(r({ cwd: path.join(base, 'docs', 'blog', 'x') }).name, 'blog');
    assert.equal(r({ cwd: path.join(base, 'clients', 'other') }).id, '__outside__');
    assert.equal(r({ encDir: app.replace(/[^a-zA-Z0-9]/g, '-') + '-src' }).name, 'acme-site');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('a project root inside a parent root wins for its own folder', () => {
  const roots = [{ path: '/w', mode: 'parent' }, { path: '/w/mono/apps/web', mode: 'project' }];
  const r = makeResolver({ roots, projects: [], platform: 'linux' });
  assert.equal(r({ cwd: '/w/mono/apps/web/src' }).name, 'web');
  assert.equal(r({ cwd: '/w/mono/apps/api' }).name, 'mono');
});

test('defaultRoots: Documents, OneDrive or translated Documents, and common project folders', () => {
  const has = (set) => (p) => set.has(p);
  const home = path.join(path.sep, 'h');
  const j = (...p) => path.join(home, ...p);
  // macOS/Linux: only folders that exist are added, Documents always comes first.
  assert.deepEqual(defaultRoots({ home, platform: 'linux', exists: has(new Set([j('code'), j('Projects')])), read: () => { throw new Error('none'); } }),
    [j('Documents'), j('Projects'), j('code')]);
  // Linux desktops may translate Documents; user-dirs.dirs says where it is.
  const dirs = 'XDG_DESKTOP_DIR="$HOME/Schreibtisch"\nXDG_DOCUMENTS_DIR="$HOME/Dokumente"\n';
  assert.deepEqual(defaultRoots({ home, platform: 'linux', exists: has(new Set([j('Dokumente')])), read: () => dirs }),
    [j('Documents'), j('Dokumente')]);
  // Windows: OneDrive Documents from the OneDrive variable, Visual Studio's source\repos.
  const od = path.join(path.sep, 'od');
  assert.deepEqual(defaultRoots({ home, platform: 'win32', env: { OneDrive: od }, exists: has(new Set([path.join(od, 'Documents'), j('source', 'repos')])) }),
    [j('Documents'), path.join(od, 'Documents'), j('source', 'repos')]);
});
