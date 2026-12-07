'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const { DemoScanner, demoBuckets } = require('../lib/demo');

test('demo data is made-up, repeatable and complete', async () => {
  const now = new Date(2026, 5, 15, 18, 30);
  const a = demoBuckets({ now }), b = demoBuckets({ now });
  assert.deepEqual(a, b, 'same day gives the same data');
  assert.ok(a.length > 50);
  assert.ok(a.some((x) => x.sub === 1) && a.some((x) => x.origin === 'cloud') && a.some((x) => x.project === '__outside__'));
  for (const x of a) {
    assert.ok(x.first <= x.last && x.responses > 0);
    if (x.day === '2026-06-15') assert.ok(x.hour <= 18, 'no future hours today');
  }
  const p = await new DemoScanner().scan();
  assert.equal(p.scan.demo, true);
  assert.equal(p.columns.length, p.rows[0].length);
  assert.ok(!JSON.stringify(p).includes(os.homedir()), 'no real paths');
});
