import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addPlayer, applyMove, createGame, newDeck, publicView, RuleError, scoreGrid, startGame, waitingOn, type Game,
} from './rules.ts';

function seeded(seed = 42) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

test('deck has 108 cards with four Hole-in-Ones', () => {
  const d = newDeck();
  assert.equal(d.length, 108);
  assert.equal(d.filter((v) => v === -5).length, 4);
  assert.equal(d.filter((v) => v === 7).length, 8);
});

test('scoring: column pairs cancel, -5 pairs are -10, bonuses apply', () => {
  // columns: (3,3) (5,5) (1,2) (4,0)
  assert.equal(scoreGrid([3, 5, 1, 4, 3, 5, 2, 0]), 0 + 0 + 3 + 4);
  // two pairs of 6 -> 0 + 0 - 10 bonus, plus (1,2)+(4,0)
  assert.equal(scoreGrid([6, 6, 1, 4, 6, 6, 2, 0]), -10 + 7);
  // three pairs of 2 -> -15, plus (9,1)
  assert.equal(scoreGrid([2, 2, 2, 9, 2, 2, 2, 1]), -15 + 10);
  // four pairs of 0 -> -20
  assert.equal(scoreGrid([0, 0, 0, 0, 0, 0, 0, 0]), -20);
  // one Hole-in-One pair -> -10; unpaired -5 counts -5
  assert.equal(scoreGrid([-5, -5, 1, 1, -5, 3, 2, 1]), -10 + (-5 + 3) + (1 + 2) + 0);
  // bonus off
  assert.equal(scoreGrid([6, 6, 1, 4, 6, 6, 2, 0], { pairBonus: false, passOnLastCard: true, holes: 9 }), 7);
});

function started(n = 3): Game {
  let g = createGame('g1', { id: 'a', name: 'Ann' });
  g = addPlayer(g, { id: 'b', name: 'Bob' });
  if (n > 2) g = addPlayer(g, { id: 'c', name: 'Cy' });
  return startGame(g, seeded());
}

test('deal and tee-off', () => {
  const rng = seeded();
  let g = started();
  assert.equal(g.phase, 'teeoff');
  assert.equal(g.players[0].grid.length, 8);
  assert.equal(g.deck.length, 108 - 24 - 1);
  assert.deepEqual(waitingOn(g).sort(), ['a', 'b', 'c']);
  assert.throws(() => applyMove(g, 'a', { t: 'draw', from: 'deck' }, rng), RuleError);
  for (const id of ['a', 'b', 'c']) {
    g = applyMove(g, id, { t: 'flip', idx: 0 }, rng);
    assert.throws(() => applyMove(g, id, { t: 'flip', idx: 0 }, rng), RuleError);
    g = applyMove(g, id, { t: 'flip', idx: 4 }, rng);
  }
  assert.equal(g.phase, 'play');
  assert.deepEqual(waitingOn(g), ['a']);
});

test('public view hides face-down cards and the deck', () => {
  const g = started();
  const pv = publicView(g);
  assert.ok(pv.players.every((p) => p.grid.every((s) => s.v === null)));
  assert.equal((pv as any).deck, undefined);
  assert.equal(pv.deckCount, g.deck.length);
});

test('turn rules: discard pickup must be placed, wrong player rejected', () => {
  const rng = seeded();
  let g = started();
  for (const id of ['a', 'b', 'c']) for (const idx of [0, 4]) g = applyMove(g, id, { t: 'flip', idx }, rng);
  assert.throws(() => applyMove(g, 'b', { t: 'draw', from: 'deck' }, rng), /Ann's turn/);
  const top = g.discard.at(-1);
  g = applyMove(g, 'a', { t: 'draw', from: 'discard' }, rng);
  assert.equal(g.drawn?.v, top);
  assert.throws(() => applyMove(g, 'a', { t: 'discardFlip', idx: 1 }, rng), RuleError);
  const replaced = g.players[0].grid[1].v;
  g = applyMove(g, 'a', { t: 'swap', idx: 1 }, rng);
  assert.equal(g.players[0].grid[1].v, top);
  assert.equal(g.discard.at(-1), replaced);
  assert.equal(g.turn, 1);
});

/** Plays a whole game with a naive bot to make sure it always terminates and scores 9 holes. */
test('full 9-hole game completes', () => {
  const rng = seeded(7);
  let g = started(3);
  let guard = 0;
  while (g.phase !== 'gameover' && guard++ < 20000) {
    if (g.phase === 'teeoff') {
      for (const id of waitingOn(g)) {
        const p = g.players.find((x) => x.id === id)!;
        g = applyMove(g, id, { t: 'flip', idx: p.grid.findIndex((s) => !s.up) }, rng);
      }
      continue;
    }
    const p = g.players[g.turn];
    if (!g.drawn) { g = applyMove(g, p.id, { t: 'draw', from: rng() < 0.3 ? 'discard' : 'deck' }, rng); continue; }
    const down = p.grid.findIndex((s) => !s.up);
    if (g.drawn.from === 'deck' && down >= 0 && rng() < 0.5) g = applyMove(g, p.id, { t: 'discardFlip', idx: down }, rng);
    else g = applyMove(g, p.id, { t: 'swap', idx: down >= 0 ? down : Math.floor(rng() * 8) }, rng);
  }
  assert.equal(g.phase, 'gameover');
  assert.ok(g.players.every((p) => p.scores.length === 9));
  assert.match(g.log.at(-1)!, /Game over/);
});

test('going out gives everyone else exactly one more turn', () => {
  const rng = seeded(3);
  let g = started(3);
  for (const id of ['a', 'b', 'c']) for (const idx of [0, 4]) g = applyMove(g, id, { t: 'flip', idx }, rng);
  // Give Ann 7 face-up cards so her next flip takes her out.
  g = { ...g, players: g.players.map((p, i) => (i === 0 ? { ...p, grid: p.grid.map((s, j) => ({ ...s, up: j !== 7 })) } : p)) };
  g = applyMove(g, 'a', { t: 'draw', from: 'deck' }, rng);
  g = applyMove(g, 'a', { t: 'discardFlip', idx: 7 }, rng);
  assert.equal(g.wentOut, 'a');
  assert.equal(g.finalTurnsLeft, 2);
  for (const id of ['b', 'c']) {
    assert.equal(g.hole, 1);
    g = applyMove(g, id, { t: 'draw', from: 'deck' }, rng);
    g = applyMove(g, id, { t: 'swap', idx: 1 }, rng);
  }
  assert.equal(g.hole, 2);
  assert.equal(g.lastHole?.hole, 1);
  assert.ok(g.players.every((p) => p.scores.length === 1));
});

test('pass on last face-down card', () => {
  const rng = seeded(5);
  let g = started(2);
  for (const id of ['a', 'b']) for (const idx of [0, 4]) g = applyMove(g, id, { t: 'flip', idx }, rng);
  assert.throws(() => applyMove(applyMove(g, 'a', { t: 'draw', from: 'deck' }, rng), 'a', { t: 'discardFlip' }, rng), RuleError);
  g = { ...g, players: g.players.map((p, i) => (i === 0 ? { ...p, grid: p.grid.map((s, j) => ({ ...s, up: j !== 3 })) } : p)) };
  g = applyMove(g, 'a', { t: 'draw', from: 'deck' }, rng);
  g = applyMove(g, 'a', { t: 'discardFlip' }, rng);
  assert.equal(g.turn, 1);
  assert.equal(g.wentOut, null);
});
