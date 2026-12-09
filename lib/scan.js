'use strict';
// Scans logs (with a size+mtime cache), merges with saved history and builds
// the compact payload the dashboard reads.

const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const { logRoots, findClaudeDirs, findJsonl, parseFile, dedupe } = require('./parse');
const { defaultRoots, expandHome, listProjects, makeResolver, toRoot, OUTSIDE, UNKNOWN } = require('./projects');

const pad = (x) => String(x).padStart(2, '0');
function localDayHour(ts) {
  const d = new Date(ts);
  return { day: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, hour: d.getHours() };
}

async function isDir(p) {
  try { return (await fsp.stat(p)).isDirectory(); } catch { return false; }
}

async function pool(items, size, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) { const idx = i++; await fn(items[idx], idx); }
  });
  await Promise.all(workers);
}

class Scanner {
  /**
   * logDirs: a fixed list of log folders (tests). Leave it out to work the list out on each
   * scan: the defaults, ~/.claude-* account folders, Settings' Claude folders and env variables.
   */
  constructor({ store, logDirs, home = os.homedir(), platform = process.platform, env = process.env } = {}) {
    this.store = store;
    this.fixedLogDirs = logDirs || null;
    this.logDirs = logDirs || logRoots(env, home);
    this.env = env;
    this.home = home;
    this.platform = platform;
    this.cache = new Map(); // file -> { size, mtimeMs, records }
    this.history = null;
    this.payload = null;
    this.buckets = [];
    this._running = null;
  }

  /** Run a scan; concurrent callers share the same run. */
  scan() {
    if (!this._running) {
      this._running = this._scan().finally(() => { this._running = null; });
    }
    return this._running;
  }

  async _scan() {
    const { store, platform } = this;
    if (this.history === null) this.history = await store.loadHistory();
    const settings = await store.loadSettings();
    const rootSetting = settings.roots || defaultRoots({ home: this.home, platform });
    const roots = rootSetting.map(toRoot).map((r) => ({ path: path.resolve(expandHome(r.path, this.home)), mode: r.mode }));
    const rootInfo = [];
    for (const r of roots) rootInfo.push({ ...r, exists: await isDir(r.path) });
    const existingRoots = roots.filter((r, i) => rootInfo[i].exists);
    const projects = await listProjects(existingRoots, { platform });
    const resolve = makeResolver({ roots, projects, platform });

    // 1. Find files.
    if (!this.fixedLogDirs) {
      const configured = logRoots(this.env, this.home, settings.claudeDirs);
      this.logDirs = [...new Set([...configured, ...(await findClaudeDirs(this.home)).map((d) => path.resolve(d))])];
    }
    const sources = [];
    const pathsChecked = [];
    for (const dir of this.logDirs) {
      const exists = await isDir(dir);
      const files = exists ? await findJsonl(dir) : [];
      pathsChecked.push({ path: dir, exists, files: files.length });
      for (const f of files) sources.push({ file: f, origin: 'local', base: dir });
    }
    if (await isDir(store.cloudDir)) {
      for (const f of await findJsonl(store.cloudDir)) sources.push({ file: f, origin: 'cloud', base: store.cloudDir });
    }

    // 2. Parse changed files only.
    let failed = 0;
    const seen = new Set();
    await pool(sources, 8, async (src) => {
      seen.add(src.file);
      let st;
      try { st = await fsp.stat(src.file); } catch { failed++; return; }
      const c = this.cache.get(src.file);
      if (c && c.size === st.size && c.mtimeMs === st.mtimeMs) return;
      try {
        const records = await parseFile(src.file);
        const encDir = src.origin === 'local' ? path.relative(src.base, src.file).split(path.sep)[0] : '';
        const fileSession = path.basename(src.file, '.jsonl');
        // Subagent logs live under <session>/subagents/; older logs may lack isSidechain.
        const subFile = path.relative(src.base, src.file).split(path.sep).includes('subagents');
        for (const r of records) { r.origin = src.origin; r.encDir = encDir; r.fileSession = fileSession; if (subFile) r.sub = true; }
        this.cache.set(src.file, { size: st.size, mtimeMs: st.mtimeMs, records });
      } catch {
        failed++;
        this.cache.delete(src.file);
      }
    });
    for (const k of [...this.cache.keys()]) if (!seen.has(k)) this.cache.delete(k);

    const all = [];
    for (const c of this.cache.values()) for (const r of c.records) all.push(r);
    const records = dedupe(all);

    // 3. Bucket live records by session + local day + hour + model + cwd + origin + subagent.
    const live = new Map();
    for (const r of records) {
      const s = r.sessionId || 'file:' + r.fileSession;
      const { day, hour } = localDayHour(r.ts);
      const cwd = r.cwd || '';
      const enc = cwd ? '' : r.encDir || '';
      const sub = r.sub ? 1 : 0;
      const key = [s, day, hour, r.model, cwd, enc, r.origin, sub].join('\u0000');
      let b = live.get(key);
      if (!b) {
        b = { s, day, hour, model: r.model, cwd, enc, origin: r.origin, sub, input: 0, output: 0, cacheWrite: 0, cacheRead: 0, responses: 0, first: r.ts, last: 0 };
        live.set(key, b);
      }
      b.input += r.input; b.output += r.output; b.cacheWrite += r.cacheWrite; b.cacheRead += r.cacheRead;
      b.responses += 1;
      if (r.ts > b.last) b.last = r.ts;
      if (r.ts < b.first) b.first = r.ts;
    }

    // 4. Live sessions are recalculated; sessions whose logs are gone come from history.
    const liveSessions = new Set();
    for (const b of live.values()) liveSessions.add(b.s);
    const merged = [...live.values()];
    for (const h of this.history) if (h && h.s && !liveSessions.has(h.s)) merged.push({ ...h });

    // 5. Apply current settings: source tag and project mapping.
    for (const b of merged) {
      b.source = b.origin === 'cloud' || settings.cloudSessions[b.s] ? 'cloud' : 'local';
      if (b.cwd || b.enc || !b.project) {
        const p = resolve({ cwd: b.cwd, encDir: b.enc, cloud: b.source === 'cloud' });
        b.project = p.id; b.projectName = p.name;
        if (p.folder) b.folder = p.folder; else delete b.folder;
      }
    }
    merged.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.hour - b.hour || (a.s < b.s ? -1 : a.s > b.s ? 1 : 0) || (a.model < b.model ? -1 : a.model > b.model ? 1 : 0)));
    this.history = merged;
    this.buckets = merged;
    await store.saveHistory(merged);

    this.payload = buildPayload({
      buckets: merged, projects, settings, rootInfo, pathsChecked,
      scan: { files: sources.length, failedFiles: failed, responses: records.length, cloudDir: store.cloudDir },
    });
    return this.payload;
  }
}

/** Compact, dictionary-encoded payload for the browser. */
function buildPayload({ buckets, projects, settings, rootInfo, pathsChecked, scan }) {
  const dict = () => { const list = []; const idx = new Map(); return { list, get(v) { if (!idx.has(v)) { idx.set(v, list.length); list.push(v); } return idx.get(v); } }; };
  const sessions = dict(), models = dict(), days = dict(), folders = dict(), projIdx = new Map();
  const projOut = [];
  for (const p of projects) { projIdx.set(p.id, projOut.length); projOut.push({ id: p.id, name: p.name, root: p.root, folder: true }); }
  const sessionOrigin = {};
  const rows = [];
  for (const b of buckets) {
    if (!projIdx.has(b.project)) {
      projIdx.set(b.project, projOut.length);
      const special = b.project === OUTSIDE.id || b.project === UNKNOWN.id;
      projOut.push({ id: b.project, name: b.projectName || b.project, folder: false, special });
    }
    const si = sessions.get(b.s);
    if (b.origin === 'cloud') sessionOrigin[si] = 'cloud';
    rows.push([
      si, days.get(b.day), b.hour, models.get(b.model), projIdx.get(b.project),
      b.source === 'cloud' ? 1 : 0, b.input, b.output, b.cacheWrite, b.cacheRead,
      b.responses, b.last, b.folder ? folders.get(b.folder) : -1,
      b.first || b.last, b.sub ? 1 : 0, // buckets saved by older versions lack these
    ]);
  }
  return {
    generatedAt: Date.now(),
    scan: { ...scan, pathsChecked, noLogs: scan.files === 0 },
    roots: rootInfo,
    rootsSetting: settings.roots,
    claudeDirs: settings.claudeDirs,
    cloudSessions: settings.cloudSessions,
    projects: projOut,
    sessions: sessions.list,
    sessionOrigin,
    models: models.list,
    days: days.list,
    folders: folders.list,
    columns: ['session', 'day', 'hour', 'model', 'project', 'cloud', 'input', 'output', 'cacheWrite', 'cacheRead', 'responses', 'last', 'folder', 'first', 'sub'],
    rows,
  };
}

module.exports = { Scanner, localDayHour, buildPayload };
