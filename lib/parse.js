'use strict';
// Reads Claude Code JSONL logs into minimal usage records.
// Only these fields are ever kept: timestamp, sessionId, cwd, requestId, uuid,
// message.id, message.model, isSidechain and the four usage counts. Message text is never kept.

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const readline = require('readline');

/** Folders that hold Claude Code logs. */
function logRoots(env = process.env, home = os.homedir()) {
  const roots = [
    path.join(home, '.claude', 'projects'),
    path.join(home, '.config', 'claude', 'projects'),
  ];
  if (env.CLAUDE_CONFIG_DIR) {
    for (const d of String(env.CLAUDE_CONFIG_DIR).split(path.delimiter)) {
      if (d.trim()) roots.push(path.join(d.trim(), 'projects'));
    }
  }
  return [...new Set(roots.map((r) => path.resolve(r)))];
}

/** Recursively list *.jsonl files (includes nested subagents/ folders). */
async function findJsonl(dir) {
  const out = [];
  async function walk(d) {
    let entries;
    try { entries = await fsp.readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(p);
    }
  }
  await walk(dir);
  return out;
}

const n = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/**
 * Turn one parsed log object into a usage record, or null if it doesn't count.
 * `fallbackKey` is used when message.id, requestId and uuid are all missing.
 */
function toRecord(o, fallbackKey) {
  if (!o || typeof o !== 'object') return null;
  const msg = o.message;
  if (!msg || typeof msg !== 'object' || !msg.usage || typeof msg.usage !== 'object') return null;
  const ts = Date.parse(o.timestamp);
  if (!Number.isFinite(ts)) return null;
  const model = typeof msg.model === 'string' && msg.model ? msg.model : 'unknown';
  if (model === '<synthetic>') return null;
  const u = msg.usage;
  const mid = typeof msg.id === 'string' ? msg.id : '';
  const rid = typeof o.requestId === 'string' ? o.requestId : '';
  let key;
  if (mid || rid) key = mid + '|' + rid;
  else if (typeof o.uuid === 'string' && o.uuid) key = 'uuid:' + o.uuid;
  else key = 'line:' + fallbackKey;
  return {
    key,
    ts,
    sessionId: typeof o.sessionId === 'string' && o.sessionId ? o.sessionId : '',
    cwd: typeof o.cwd === 'string' ? o.cwd : '',
    model,
    input: n(u.input_tokens),
    output: n(u.output_tokens),
    cacheWrite: n(u.cache_creation_input_tokens),
    cacheRead: n(u.cache_read_input_tokens),
    sub: o.isSidechain === true,
  };
}

/** Parse a JSONL file into records (not de-duplicated). */
async function parseFile(file) {
  const records = [];
  const stream = fs.createReadStream(file, { encoding: 'utf8' });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let lineNo = 0;
  try {
    for await (const line of rl) {
      lineNo++;
      // Cheap pre-filter: only lines with a usage object can count.
      if (!line.includes('"usage"')) continue;
      let o;
      try { o = JSON.parse(line); } catch { continue; }
      const r = toRecord(o, file + ':' + lineNo);
      if (r) records.push(r);
    }
  } finally {
    rl.close();
    stream.destroy();
  }
  return records;
}

/**
 * Remove duplicate responses. Records carry `origin` ('local' | 'cloud');
 * when the same response appears in both, the cloud copy wins.
 */
function dedupe(records) {
  const map = new Map();
  for (const r of records) {
    const prev = map.get(r.key);
    if (!prev || (prev.origin !== 'cloud' && r.origin === 'cloud')) map.set(r.key, r);
  }
  return [...map.values()];
}

/** Strip a log object down to the allowed fields (used for cloud uploads). */
function minimalLine(o) {
  if (!o || typeof o !== 'object' || !o.message || !o.message.usage) return null;
  const u = o.message.usage;
  const keep = {};
  for (const k of ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens']) {
    if (typeof u[k] === 'number') keep[k] = u[k];
  }
  const out = { timestamp: o.timestamp, message: { usage: keep } };
  if (typeof o.message.id === 'string') out.message.id = o.message.id;
  if (typeof o.message.model === 'string') out.message.model = o.message.model;
  for (const k of ['sessionId', 'cwd', 'requestId', 'uuid']) if (typeof o[k] === 'string') out[k] = o[k];
  if (o.isSidechain === true) out.isSidechain = true;
  return out;
}

module.exports = { logRoots, findJsonl, toRecord, parseFile, dedupe, minimalLine };
