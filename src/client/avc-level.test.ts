import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixAvcLevel } from './av/publish-canvas.ts';

// avcC as Chrome on macOS output it for 160x120 (level_idc 1), with a short SPS and PPS.
const bad = new Uint8Array([0x01, 0x42, 0x00, 0x01, 0xff, 0xe1, 0x00, 0x05, 0x27, 0x42, 0x00, 0x01, 0x89, 0x01, 0x00, 0x02, 0x28, 0xce]);

test('an undefined H.264 level is replaced with the configured one', () => {
  const fixed = fixAvcLevel({ codec: 'avc1.420001', description: bad }, 'avc1.42001f');
  assert.equal(fixed.codec, 'avc1.42001f');
  const d = fixed.description as Uint8Array;
  assert.equal(d[3], 0x1f); // avcC level
  assert.equal(d[11], 0x1f); // SPS level_idc
  assert.equal(bad[3], 0x01, 'the original is left alone');
});

test('a valid level is left as it is', () => {
  const ok = bad.slice(); ok[3] = 0x0d; ok[11] = 0x0d;
  const config = { codec: 'avc1.42000d', description: ok };
  assert.equal(fixAvcLevel(config, 'avc1.42001f'), config);
});
