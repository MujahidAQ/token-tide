'use strict';
// Saves settings and long-term history in ~/.token-tide (atomic writes).

const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

function dataDir(env = process.env, home = os.homedir()) {
  return env.TOKEN_TIDE_HOME ? path.resolve(env.TOKEN_TIDE_HOME) : path.join(home, '.token-tide');
}

/**
 * Rename, retrying briefly: on Windows, antivirus or search indexing can hold the target open
 * for a moment and make the rename fail with EPERM, EACCES or EBUSY.
 */
async function renameRetry(from, to, tries = 6) {
  for (let i = 1; ; i++) {
    try { return await fsp.rename(from, to); } catch (err) {
      if (i >= tries || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) throw err;
      await new Promise((r) => setTimeout(r, 50 * i));
    }
  }
}

/** Write a temp file next to the target, then rename it into place. */
async function writeAtomic(file, data) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    await fsp.writeFile(tmp, data);
    await renameRetry(tmp, file);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

async function readJson(file, fallback) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return fallback; }
}

const DEFAULT_SETTINGS = { roots: null, claudeDirs: [], cloudSessions: {} };

function cleanSettings(s) {
  const out = { roots: null, claudeDirs: [], cloudSessions: {} };
  if (s && Array.isArray(s.roots)) {
    // Each root: { path, mode: 'parent' | 'project' }. Plain strings (older settings) mean 'parent'.
    const seen = new Set();
    const roots = [];
    for (const r of s.roots) {
      const item = typeof r === 'string' ? { path: r } : r;
      const p = item && typeof item.path === 'string' ? item.path.trim() : '';
      if (!p || seen.has(p)) continue;
      seen.add(p);
      roots.push({ path: p, mode: item.mode === 'project' ? 'project' : 'parent' });
    }
    out.roots = roots.length ? roots : null;
  }
  // Extra Claude Code config folders to read logs from, e.g. one per Claude account.
  if (s && Array.isArray(s.claudeDirs)) {
    for (const d of s.claudeDirs) {
      const p = typeof d === 'string' ? d.trim() : '';
      if (p && !out.claudeDirs.includes(p)) out.claudeDirs.push(p);
    }
  }
  if (s && s.cloudSessions && typeof s.cloudSessions === 'object') {
    for (const [k, v] of Object.entries(s.cloudSessions)) if (v === true) out.cloudSessions[k] = true;
  }
  return out;
}

class Store {
  constructor(dir = dataDir()) {
    this.dir = dir;
    this.settingsFile = path.join(dir, 'settings.json');
    this.historyFile = path.join(dir, 'history.json');
    this.cloudDir = path.join(dir, 'cloud');
    this._lastHistory = null;
  }

  async init() {
    await fsp.mkdir(this.cloudDir, { recursive: true });
  }

  async loadSettings() {
    return cleanSettings(await readJson(this.settingsFile, DEFAULT_SETTINGS));
  }

  async saveSettings(s) {
    const clean = cleanSettings(s);
    await writeAtomic(this.settingsFile, JSON.stringify(clean, null, 2) + '\n');
    return clean;
  }

  /** History buckets: totals per session + day + hour + model + project + source. */
  async loadHistory() {
    const h = await readJson(this.historyFile, null);
    return h && Array.isArray(h.buckets) ? h.buckets : [];
  }

  async saveHistory(buckets) {
    const body = JSON.stringify({ version: 1, buckets });
    if (body === this._lastHistory) return false;
    await writeAtomic(this.historyFile, body);
    this._lastHistory = body;
    return true;
  }
}

module.exports = { renameRetry, Store, writeAtomic, dataDir, cleanSettings };
