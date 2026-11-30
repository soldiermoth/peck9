import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeLastAction } from './playbyplay.ts';
import { addPlayer, applyMove, createGame, publicView, startGame } from './rules.ts';

function seeded(seed = 7) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

test('scorecard sentences for every kind of move, for the mover and for everyone else', () => {
  let g = startGame(addPlayer(createGame('g', { id: 'd', name: 'Dad' }), { id: 'k', name: 'Kiddo' }), seeded());
  assert.equal(describeLastAction(publicView(g), 'd'), null);
  g = applyMove(g, 'd', { t: 'flip', idx: 0 }, seeded());
  const f = g.players[0].grid[0].v;
  assert.match(describeLastAction(publicView(g), 'k')!.title, /^Dad flipped an? /);
  assert.equal(describeLastAction(publicView(g), 'd')!.card, f);
  for (const [id, i] of [['d', 1], ['k', 0], ['k', 1]] as const) g = applyMove(g, id, { t: 'flip', idx: i }, seeded());

  const turn = g.players[g.turn];
  const other = g.players.find((p) => p.id !== turn.id)!;
  const top = g.discard.at(-1)!;
  g = applyMove(g, turn.id, { t: 'draw', from: 'discard' }, seeded());
  const label = top === -5 ? 'Hole-in-One' : String(top);
  assert.deepEqual(describeLastAction(publicView(g), other.id), {
    title: `${turn.name} took the ${label} from the discard`, detail: 'Deciding where it goes', card: top,
  });
  assert.equal(describeLastAction(publicView(g), turn.id)!.title, `You took the ${label} from the discard`);
  assert.equal(describeLastAction(publicView(g), turn.id)!.detail, 'Pick where it goes');

  g = applyMove(g, turn.id, { t: 'swap', idx: 4 }, seeded());
  const s = describeLastAction(publicView(g), other.id)!;
  assert.equal(s.title, `${turn.name} swapped in the ${label}`);
  assert.match(s.detail, /^Tossed (an?|a Hole-in-One)/);

  g = applyMove(g, other.id, { t: 'draw', from: 'deck' }, seeded());
  assert.match(describeLastAction(publicView(g), turn.id)!.title, new RegExp(`^${other.name} drew .* from the deck$`));
  const hidden = g.players.find((p) => p.id === other.id)!.grid.findIndex((x) => !x.up);
  g = applyMove(g, other.id, { t: 'discardFlip', idx: hidden }, seeded());
  const t = describeLastAction(publicView(g), turn.id)!;
  assert.match(t.title, new RegExp(`^${other.name} tossed the `));
  assert.match(t.detail, /^Flipped /);
});
