import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deviceTier, RenditionPlanner } from './adapt.ts';

test('device tier from hints', () => {
  assert.equal(deviceTier({ cores: 8, memoryGb: 8, effectiveType: '4g' }), 'roomy');
  assert.equal(deviceTier({}), 'roomy'); // Safari reports little; assume room until measured
  assert.equal(deviceTier({ saveData: true, cores: 8 }), 'constrained');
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
