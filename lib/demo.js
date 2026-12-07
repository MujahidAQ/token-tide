'use strict';
// Demo mode: made-up usage for screenshots and trying the dashboard without real logs.
// Deterministic for a given day, so screenshots are repeatable. Never reads or writes real data.

const { buildPayload } = require('./scan');
const { OUTSIDE } = require('./projects');

const ROOT = '/Users/demo/Projects';
const PROJECTS = [
  ['shop-app', 5], ['data-pipeline', 4], ['mobile-app', 3], ['recipe-blog', 2], ['docs-site', 1], ['thesis-notes', 1],
];
const pad = (x) => String(x).padStart(2, '0');
const dayStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Small seeded PRNG (mulberry32). */
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function demoBuckets({ now = new Date(), days = 75 } = {}) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const rand = rng(Number(dayStr(today).replace(/-/g, '')));
  const between = (a, b) => a + rand() * (b - a);
  const weightSum = PROJECTS.reduce((a, [, w]) => a + w, 0);
  const pickProject = () => { let x = rand() * weightSum; for (const [name, w] of PROJECTS) { x -= w; if (x <= 0) return name; } return PROJECTS[0][0]; };
  const buckets = [];
  let sid = 0;
  for (let back = days - 1; back >= 0; back--) {
    const date = new Date(today); date.setDate(today.getDate() - back);
    const day = dayStr(date);
    const weekend = date.getDay() === 0 || date.getDay() === 6;
    if (back > 0 && rand() > (weekend ? 0.35 : 0.88)) continue;
    const spike = back === 12 || back === 33 ? 4 : 1;
    const sessions = 1 + Math.floor(rand() * 3) + (spike > 1 ? 2 : 0);
    for (let k = 0; k < sessions; k++) {
      sid++;
      const s = `demo-${String(sid).padStart(4, '0')}`;
      const outside = rand() < 0.08;
      const name = outside ? 'regex-tests' : pickProject();
      const cwd = outside ? `/Users/demo/scratch/${name}` : `${ROOT}/${name}${rand() < 0.3 ? '/src' : ''}`;
      const r = rand();
      const model = r < 0.55 ? 'claude-opus-5-5' : r < 0.9 ? 'claude-sonnet-5-5' : 'claude-haiku-5-5';
      const origin = rand() < 0.1 ? 'cloud' : 'local';
      let hour = Math.floor(weekend ? between(10, 16) : between(8, 20));
      const hours = 1 + Math.floor(rand() * 3);
      let ctx = between(30e3, 70e3);
      for (let h = 0; h < hours && hour < 24; h++, hour++) {
        if (back === 0 && hour > now.getHours()) break;
        const replies = Math.round(between(5, 40) * (spike > 1 ? 1.6 : 1));
        ctx = Math.min(ctx * between(1.1, 1.6), 190e3);
        const at = (min) => new Date(date.getFullYear(), date.getMonth(), date.getDate(), hour, min).getTime();
        const base = {
          s, day, hour, cwd, enc: '', origin, source: origin,
          project: outside ? OUTSIDE.id : `${ROOT}/${name}`.toLowerCase(), projectName: outside ? OUTSIDE.name : name,
          folder: outside ? name : undefined, first: at(Math.floor(between(0, 20))), last: at(Math.floor(between(40, 59))),
        };
        const tokens = (n, scale) => ({
          input: Math.round(n * between(20, 200)), output: Math.round(n * between(300, 2500) * scale),
          cacheWrite: Math.round(n * ctx * between(0.03, 0.08) * scale), cacheRead: Math.round(n * ctx * between(0.85, 0.95) * spike * scale),
        });
        buckets.push({ ...base, model, sub: 0, responses: replies, ...tokens(replies, 1) });
        if (rand() < 0.3) {
          const n = Math.max(1, Math.round(replies * between(0.1, 0.4)));
          buckets.push({ ...base, model: 'claude-haiku-5-5', sub: 1, responses: n, ...tokens(n, 0.4) });
        }
      }
    }
  }
  return buckets;
}

/** Stands in for Scanner in demo mode. */
class DemoScanner {
  constructor() { this.buckets = []; this.payload = null; }
  async scan() {
    this.buckets = demoBuckets();
    const projects = PROJECTS.map(([name]) => ({ id: `${ROOT}/${name}`.toLowerCase(), name, root: ROOT, path: `${ROOT}/${name}` }));
    const settings = { roots: [{ path: ROOT, mode: 'parent' }], cloudSessions: {} };
    this.payload = buildPayload({
      buckets: this.buckets, projects, settings,
      rootInfo: [{ path: ROOT, mode: 'parent', exists: true }],
      pathsChecked: [],
      scan: { files: 0, failedFiles: 0, responses: this.buckets.reduce((a, b) => a + b.responses, 0), cloudDir: '', demo: true },
    });
    return this.payload;
  }
}

module.exports = { DemoScanner, demoBuckets, DEMO_ROOT: ROOT };
