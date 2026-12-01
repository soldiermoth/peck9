import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deviceTier, judgeHealth, RenditionPlanner, TierController, tierRange } from './adapt.ts';

test('device tier from hints', () => {
  assert.equal(deviceTier({ cores: 8, memoryGb: 8, effectiveType: '4g' }), 'roomy');
  assert.equal(deviceTier({}), 'roomy'); // Safari reports little; assume room until measured
  assert.equal(deviceTier({ saveData: true, cores: 8 }), 'minimal');
  assert.equal(deviceTier({ effectiveType: '2g' }), 'minimal');
  assert.equal(deviceTier({ effectiveType: '3g' }), 'constrained');
  assert.equal(deviceTier({ cores: 2 }), 'constrained');
  assert.equal(deviceTier({ memoryGb: 2 }), 'constrained');
  assert.equal(deviceTier({ saveData: true, override: 'roomy' }), 'roomy');
  assert.equal(deviceTier({ cores: 16, override: 'constrained' }), 'constrained');
});

const obj = (m: Map<string, string>) => Object.fromEntries(m);

test('roomy devices watch everyone at hi, whoever is in the middle', () => {
  const p = new RenditionPlanner();
  p.setCenter('a');
  assert.deepEqual(obj(p.plan(['a', 'b', 'c'], 'roomy').renditions), { a: 'hi', b: 'hi', c: 'hi' });
  p.setCenter('b');
  assert.deepEqual(obj(p.plan(['a', 'b', 'c'], 'roomy').renditions), { a: 'hi', b: 'hi', c: 'hi' });
});

test('constrained devices: middle at hi, the rest at lo, everyone lo with nobody in the middle', () => {
  const p = new RenditionPlanner();
  assert.deepEqual(obj(p.plan(['a', 'b'], 'constrained').renditions), { a: 'lo', b: 'lo' });
  p.setCenter('a');
  assert.deepEqual(obj(p.plan(['a', 'b'], 'constrained').renditions), { a: 'hi', b: 'lo' });
});

test('a player leaving the middle keeps hi for the grace period', () => {
  let t = 1000;
  const p = new RenditionPlanner(5000, () => t);
  p.setCenter('a');
  p.setCenter('b');
  let plan = p.plan(['a', 'b', 'c'], 'constrained');
  assert.deepEqual(obj(plan.renditions), { a: 'hi', b: 'hi', c: 'lo' });
  assert.equal(plan.recheckAt, 6000);
  t = 5999;
  assert.equal(p.plan(['a', 'b', 'c'], 'constrained').renditions.get('a'), 'hi');
  t = 6000;
  plan = p.plan(['a', 'b', 'c'], 'constrained');
  assert.deepEqual(obj(plan.renditions), { a: 'lo', b: 'hi', c: 'lo' });
  assert.equal(plan.recheckAt, undefined);
});

test('coming back to the middle during the grace period cancels it', () => {
  let t = 0;
  const p = new RenditionPlanner(5000, () => t);
  p.setCenter('a');
  p.setCenter('b'); // a: grace until 5000
  t = 1000;
  p.setCenter('a'); // b: grace until 6000, a in the middle again
  t = 5500;
  assert.deepEqual(obj(p.plan(['a', 'b'], 'constrained').renditions), { a: 'hi', b: 'hi' });
  t = 6000;
  assert.deepEqual(obj(p.plan(['a', 'b'], 'constrained').renditions), { a: 'hi', b: 'lo' });
});

test('the range measurements may move the tier through', () => {
  assert.deepEqual(tierRange({ cores: 8 }), { start: 'roomy', floor: 'minimal', ceiling: 'roomy' });
  assert.deepEqual(tierRange({ saveData: true }), { start: 'minimal', floor: 'minimal', ceiling: 'minimal' });
  assert.deepEqual(tierRange({ cores: 2 }), { start: 'constrained', floor: 'minimal', ceiling: 'roomy' });
  assert.deepEqual(tierRange({ override: 'constrained' }), { start: 'constrained', floor: 'constrained', ceiling: 'constrained' });
});

test('minimal devices watch everyone at lo, the middle too', () => {
  const p = new RenditionPlanner();
  p.setCenter('a');
  assert.deepEqual(obj(p.plan(['a', 'b'], 'minimal').renditions), { a: 'lo', b: 'lo' });
});

test('judging a second of measurements', () => {
  const ok = { shown: 58, late: 1, gaps: 0, longTaskMs: 60, intervalMs: 1000 };
  assert.equal(judgeHealth(ok).bad, false);
  assert.equal(judgeHealth({ ...ok, late: 12 }).bad, true);
  assert.equal(judgeHealth({ shown: 3, late: 2, gaps: 0, longTaskMs: 0, intervalMs: 1000 }).bad, false); // too few to tell
  assert.equal(judgeHealth({ ...ok, gaps: 1 }).bad, true);
  assert.equal(judgeHealth({ ...ok, longTaskMs: 400 }).bad, true);
  assert.equal(judgeHealth({ ...ok, pressure: 'fair' }).bad, false);
  assert.equal(judgeHealth({ ...ok, pressure: 'critical' }).bad, true);
});

test('steps down after 2 s of trouble, settles, and steps down again if it goes on', () => {
  const c = new TierController('roomy');
  assert.equal(c.sample(true, 0), undefined);
  assert.equal(c.sample(true, 1000), undefined);
  assert.equal(c.sample(true, 2000), 'constrained');
  assert.equal(c.sample(true, 3000), undefined); // settling
  assert.equal(c.sample(true, 5000), undefined);
  assert.equal(c.sample(true, 6000), undefined);
  assert.equal(c.sample(true, 7000), 'minimal');
  assert.equal(c.sample(true, 20_000), undefined); // the floor
});

test('one good sample breaks a bad streak', () => {
  const c = new TierController('roomy');
  c.sample(true, 0); c.sample(true, 1000); c.sample(false, 1500);
  assert.equal(c.sample(true, 2000), undefined);
  assert.equal(c.sample(true, 3000), undefined);
  assert.equal(c.sample(true, 4000), 'constrained');
});

test('steps up after 10 s of headroom, and waits twice as long after a step up that failed', () => {
  const c = new TierController('constrained');
  let t = 0;
  const good = (until: number) => { let got; for (; t <= until; t += 1000) got = c.sample(false, t) ?? got; return got; };
  assert.equal(good(9000), undefined);
  assert.equal(good(10_000), 'roomy');
  // Trouble 4 s after stepping up (once it settled): back down, and the next step up waits 20 s.
  t = 13_000;
  c.sample(true, t); c.sample(true, t + 1000);
  assert.equal(c.sample(true, t + 2000), 'constrained');
  assert.equal(c.upAfterMs, 20_000);
  t = 18_000;
  assert.equal(good(18_000 + 19_000), undefined);
  assert.equal(good(18_000 + 20_000), 'roomy');
});

test('a pinned tier never moves', () => {
  const c = new TierController('constrained', { floor: 'constrained', ceiling: 'constrained' });
  for (let t = 0; t < 60_000; t += 1000) assert.equal(c.sample(t < 30_000, t), undefined);
});
