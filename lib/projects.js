'use strict';
// Maps working directories to projects.
// A root is either a folder that contains projects (mode 'parent': each top-level folder
// inside is a project) or a single project folder (mode 'project'). Plain strings mean 'parent'.

const fsp = require('fs/promises');
const fs = require('fs');
const path = require('path');
const os = require('os');

const OUTSIDE = { id: '__outside__', name: 'Other folders' };
const UNKNOWN = { id: '__unknown__', name: 'Unknown' };

const caseInsensitive = (platform = process.platform) => platform === 'darwin' || platform === 'win32';

/** Normalize separators, collapse repeats, drop a trailing slash. */
function norm(p) {
  let s = String(p || '').replace(/\\/g, '/').replace(/\/{2,}/g, '/');
  if (s.length > 1 && s.endsWith('/') && !/^[A-Za-z]:\/$/.test(s)) s = s.slice(0, -1);
  return s;
}
const cmpKey = (p, ci) => (ci ? norm(p).toLowerCase() : norm(p));
const lastSegment = (p) => norm(p).split('/').filter(Boolean).pop() || '';
const encodeDir = (p) => String(p).replace(/[^a-zA-Z0-9]/g, '-');

/** Normalize a root setting to { path, mode }. */
function toRoot(r) {
  if (typeof r === 'string') return { path: r, mode: 'parent' };
  return { path: String((r && r.path) || ''), mode: r && r.mode === 'project' ? 'project' : 'parent' };
}

function expandHome(p, home = os.homedir()) {
  if (p === '~') return home;
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(home, p.slice(2));
  return p;
}

// Folders directly inside home where people commonly keep projects.
const PROJECT_DIRS = ['Projects', 'projects', 'Developer', 'dev', 'code', 'Code', 'src', 'repos', 'git', 'workspace', path.join('source', 'repos')];

/** The Documents folder set in ~/.config/user-dirs.dirs (it is translated on many Linux desktops). */
function xdgDocuments(home, read) {
  let text;
  try { text = read(path.join(home, '.config', 'user-dirs.dirs')); } catch { return null; }
  const m = /^XDG_DOCUMENTS_DIR="([^"]+)"/m.exec(text);
  if (!m) return null;
  return m[1].startsWith('$HOME') ? path.join(home, m[1].slice(5)) : path.normalize(m[1]);
}

/**
 * Default roots, used until the user picks folders: ~/Documents (or its OneDrive or translated
 * Linux equivalent) plus common project folders in home that exist, like ~/Projects or ~/code.
 */
function defaultRoots({
  home = os.homedir(), platform = process.platform, exists = fs.existsSync, env = process.env,
  read = (f) => fs.readFileSync(f, 'utf8'),
} = {}) {
  const ci = caseInsensitive(platform);
  const roots = [];
  const seen = new Set();
  // Real paths de-duplicate ~/Projects and ~/projects on case-insensitive disks.
  const real = (p) => { try { return fs.realpathSync.native(p); } catch { return p; } };
  const add = (p, always = false) => {
    if (!p || (!always && !exists(p))) return;
    const key = cmpKey(real(p), ci);
    if (seen.has(key)) return;
    seen.add(key);
    roots.push(p);
  };
  add(path.join(home, 'Documents'), true);
  if (platform === 'win32') {
    for (const od of [env.OneDrive, env.OneDriveConsumer, env.OneDriveCommercial, path.join(home, 'OneDrive')]) {
      if (od) add(path.join(od, 'Documents'));
    }
  }
  if (platform === 'linux') add(xdgDocuments(home, read));
  for (const d of PROJECT_DIRS) add(path.join(home, d));
  return roots;
}

/**
 * Projects from the roots: a 'project' root is one project; a 'parent' root contributes every
 * top-level, non-hidden folder inside it (skipping folders that are roots themselves).
 */
async function listProjects(rootSettings, { platform = process.platform } = {}) {
  const ci = caseInsensitive(platform);
  const roots = rootSettings.map(toRoot);
  const rootKeys = new Set(roots.map((r) => cmpKey(r.path, ci)));
  const out = [];
  const seen = new Set();
  for (const r of roots) {
    if (r.mode !== 'project') continue;
    const id = cmpKey(r.path, ci);
    if (seen.has(id)) continue;
    try { if (!(await fsp.stat(r.path)).isDirectory()) continue; } catch { continue; }
    seen.add(id);
    const full = norm(r.path);
    out.push({ id, name: lastSegment(full) || full, root: norm(path.dirname(r.path)), path: full, single: true });
  }
  for (const { path: root, mode } of roots) {
    if (mode !== 'parent') continue;
    let entries;
    try { entries = await fsp.readdir(root, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue;
      let isDir = e.isDirectory();
      if (!isDir && e.isSymbolicLink()) {
        try { isDir = (await fsp.stat(path.join(root, e.name))).isDirectory(); } catch { isDir = false; }
      }
      if (!isDir) continue;
      const full = norm(root) + '/' + e.name;
      const id = cmpKey(full, ci);
      if (rootKeys.has(id) || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, name: e.name, root: norm(root), path: full });
    }
  }
  return out;
}

/**
 * Build a resolver: ({cwd, encDir, cloud}) -> {id, name, folder?}
 *  - longest matching root wins: a 'project' root is the project itself,
 *    a 'parent' root gives the first folder below it
 *  - cloud records outside the roots match a project by last cwd segment
 *  - no cwd: match the encoded ~/.claude/projects folder name
 */
function makeResolver({ roots, projects = [], platform = process.platform }) {
  const ci = caseInsensitive(platform);
  const rootList = roots
    .map(toRoot)
    .map((r) => ({ raw: norm(r.path), key: cmpKey(r.path, ci), mode: r.mode }))
    .sort((a, b) => b.key.length - a.key.length);
  const byId = new Map(projects.map((p) => [p.id, p]));
  const byName = new Map();
  for (const p of projects) {
    const k = ci ? p.name.toLowerCase() : p.name;
    if (!byName.has(k)) byName.set(k, p);
  }
  const encoded = projects
    .map((p) => ({ p, enc: encodeDir(p.path).toLowerCase() }))
    .sort((a, b) => b.enc.length - a.enc.length);

  function underRoot(cwd) {
    const key = cmpKey(cwd, ci);
    const raw = norm(cwd);
    for (const r of rootList) {
      if (r.mode === 'project') {
        if (key === r.key || key.startsWith(r.key + '/')) {
          const known = byId.get(r.key);
          return { id: r.key, name: known ? known.name : lastSegment(r.raw) || r.raw };
        }
        continue;
      }
      if (key.startsWith(r.key + '/')) {
        const name = raw.slice(r.raw.length + 1).split('/')[0];
        if (!name) continue;
        const id = cmpKey(r.raw + '/' + name, ci);
        const known = byId.get(id);
        return { id, name: known ? known.name : name };
      }
    }
    return null;
  }

  return function resolve({ cwd, encDir, cloud } = {}) {
    if (cwd) {
      const hit = underRoot(cwd);
      if (hit) return hit;
      const folder = lastSegment(cwd);
      if (cloud && folder) {
        const p = byName.get(ci ? folder.toLowerCase() : folder);
        if (p) return { id: p.id, name: p.name };
      }
      return { ...OUTSIDE, folder };
    }
    if (encDir) {
      const e = String(encDir).toLowerCase();
      for (const { p, enc } of encoded) {
        if (e === enc || e.startsWith(enc + '-')) return { id: p.id, name: p.name };
      }
    }
    return { ...UNKNOWN };
  };
}

module.exports = {
  OUTSIDE, UNKNOWN, norm, cmpKey, caseInsensitive, expandHome, defaultRoots, toRoot,
  listProjects, makeResolver, encodeDir, lastSegment,
};
