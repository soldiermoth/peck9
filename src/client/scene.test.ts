import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layoutCarts, type StageMode } from './scene.ts';

const H: Record<StageMode, number> = { lobby: 300, teeoff: 300, watching: 350, yourturn: 220 };
const ASPECT = 140 / 160;

// Carts' visible box (roof to tires). The SVG's ground shadow/glow may overlap; the carts themselves may not.
function overlaps(a: { x: number; y: number; w: number }, b: { x: number; y: number; w: number }) {
  return Math.abs(a.x - b.x) < (a.w + b.w) / 2 && Math.abs(a.y - b.y) < (a.w + b.w) * ASPECT / 2;
}

for (const W of [358, 343]) { // 390px and 375px phones, minus page padding
  test(`carts never overlap and stay on the stage (${W}px)`, () => {
    for (const mode of Object.keys(H) as StageMode[]) {
      for (let n = 2; n <= 6; n++) {
        const centers = mode === 'watching' || mode === 'yourturn' ? [...Array(n).keys()] : [-1];
        for (const c of centers) {
          const spots = layoutCarts(n, W, H[mode], mode, c);
          for (let i = 0; i < n; i++) {
            const s = spots[i], h = s.w * ASPECT;
            assert.ok(s.x - s.w / 2 >= 0 && s.x + s.w / 2 <= W, `${mode} n=${n} c=${c}: cart ${i} off the side`);
            assert.ok(s.y - h / 2 >= 0 && s.y + h / 2 <= H[mode], `${mode} n=${n} c=${c}: cart ${i} off the top/bottom`);
            for (let j = i + 1; j < n; j++) assert.ok(!overlaps(s, spots[j]), `${mode} n=${n} c=${c}: carts ${i} and ${j} overlap`);
          }
          if (c >= 0) assert.ok(spots[c].w >= Math.max(...spots.filter((_, i) => i !== c).map((s) => s.w)), 'active cart is the largest');
        }
      }
    }
  });
}

test('the active cart is about 184px while watching with 4 players, about 104px on your turn', () => {
  const watch = layoutCarts(4, 358, 350, 'watching', 1);
  assert.ok(watch[1].w >= 140, `watching active w=${watch[1].w}`);
  const mine = layoutCarts(4, 358, 220, 'yourturn', 0);
  assert.ok(mine[0].w >= 90, `your-turn active w=${mine[0].w}`);
});
