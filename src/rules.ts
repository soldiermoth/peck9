// Play Nine rules engine. Pure functions: (game, move) -> new game. No I/O.

export type Card = number; // -5 (Hole-in-One) or 0..12
export interface Slot { v: Card; up: boolean }

export interface HouseRules {
  /** Bonus for matching column pairs of the same number: 2 = -10, 3 = -15, 4 = -20. */
  pairBonus: boolean;
  /** With one face-down card left, you may discard a drawn card without flipping. */
  passOnLastCard: boolean;
  holes: number; // usually 9
}
export const DEFAULT_RULES: HouseRules = { pairBonus: true, passOnLastCard: true, holes: 9 };

export interface Player {
  id: string;
  name: string;
  grid: Slot[]; // 8 slots: top row 0-3, bottom row 4-7; column c = [c, c+4]
  scores: number[]; // one per completed hole
}

export interface HoleResult { hole: number; grids: Card[][]; scores: number[]; wentOut: string | null }

export type Phase = 'lobby' | 'teeoff' | 'play' | 'gameover';

/** The most recent move, for the play-by-play strip ("Dad took the 6 from the discard"). */
export interface LastAction {
  playerId: string;
  kind: 'draw' | 'swap' | 'discardFlip' | 'pass' | 'teeFlip';
  from?: 'deck' | 'discard'; // draw: where it came from; swap: where the placed card came from
  card?: Card; // the card drawn, placed, or tossed
  replaced?: Card; // swap: the card that went to the discard
  idx?: number; // grid position that was swapped or flipped
  flipped?: Card; // discardFlip / teeFlip: the card that turned face up
}

export interface Game {
  id: string;
  version: number;
  hostId: string;
  rules: HouseRules;
  phase: Phase;
  players: Player[];
  hole: number; // 1-based
  deck: Card[];
  discard: Card[]; // last element is the top
  turn: number; // index into players
  drawn: { v: Card; from: 'deck' | 'discard' } | null;
  wentOut: string | null; // player who flipped their last card this hole
  finalTurnsLeft: number | null;
  lastHole: HoleResult | null;
  lastAction: LastAction | null;
  log: string[];
}

export type Move =
  | { t: 'flip'; idx: number } // tee-off flip (2 per player)
  | { t: 'draw'; from: 'deck' | 'discard' }
  | { t: 'swap'; idx: number } // place drawn card at idx; old card goes to discard
  | { t: 'discardFlip'; idx?: number }; // discard drawn deck card, flip idx (idx omitted = pass on last card)

export class RuleError extends Error {}

export type Rng = () => number;

export function newDeck(): Card[] {
  const d: Card[] = [];
  for (let v = 0; v <= 12; v++) for (let i = 0; i < 8; i++) d.push(v);
  for (let i = 0; i < 4; i++) d.push(-5);
  return d; // 108 cards
}

export function shuffle<T>(a: T[], rng: Rng): T[] {
  const b = a.slice();
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [b[i], b[j]] = [b[j], b[i]];
  }
  return b;
}

export function createGame(id: string, host: { id: string; name: string }, rules: Partial<HouseRules> = {}): Game {
  return {
    id, version: 0, hostId: host.id, rules: { ...DEFAULT_RULES, ...rules }, phase: 'lobby',
    players: [{ id: host.id, name: host.name, grid: [], scores: [] }],
    hole: 0, deck: [], discard: [], turn: 0, drawn: null, wentOut: null, finalTurnsLeft: null, lastHole: null, lastAction: null, log: [],
  };
}

export function addPlayer(g: Game, p: { id: string; name: string }): Game {
  if (g.phase !== 'lobby') throw new RuleError('Game already started');
  if (g.players.length >= 6) throw new RuleError('Game is full (6 players max)');
  return bump({ ...g, players: [...g.players, { id: p.id, name: p.name, grid: [], scores: [] }] });
}

export function startGame(g: Game, rng: Rng): Game {
  if (g.phase !== 'lobby' && g.phase !== 'gameover') throw new RuleError('Game already in progress');
  if (g.players.length < 2) throw new RuleError('Need at least 2 players');
  const reset = { ...g, players: g.players.map((p) => ({ ...p, scores: [] })), hole: 0, lastHole: null, log: [] };
  return dealHole(reset, rng);
}

function dealHole(g: Game, rng: Rng): Game {
  const deck = shuffle(newDeck(), rng);
  const players = g.players.map((p) => ({ ...p, grid: deck.splice(0, 8).map((v) => ({ v, up: false })) }));
  const discard = [deck.pop()!];
  const hole = g.hole + 1;
  return bump({
    ...g, phase: 'teeoff', hole, players, deck, discard, drawn: null, wentOut: null, finalTurnsLeft: null, lastAction: null,
    turn: (hole - 1) % players.length,
    log: [...g.log, `Hole ${hole}: everyone flip 2 cards`].slice(-30),
  });
}

function bump(g: Game): Game { return { ...g, version: g.version + 1 }; }

const faceDown = (p: Player) => p.grid.filter((s) => !s.up).length;
const name = (g: Game, id: string) => g.players.find((p) => p.id === id)?.name ?? '?';

/** Who must act now. In tee-off, everyone who still has cards to flip. */
export function waitingOn(g: Game): string[] {
  if (g.phase === 'teeoff') return g.players.filter((p) => 8 - faceDown(p) < 2).map((p) => p.id);
  if (g.phase === 'play') return [g.players[g.turn].id];
  return [];
}

export function applyMove(g: Game, playerId: string, m: Move, rng: Rng): Game {
  const pi = g.players.findIndex((p) => p.id === playerId);
  if (pi < 0) throw new RuleError('Not in this game');
  const me = g.players[pi];

  if (g.phase === 'teeoff') {
    if (m.t !== 'flip') throw new RuleError('Flip two cards to tee off');
    if (8 - faceDown(me) >= 2) throw new RuleError('You already flipped two');
    checkIdx(m.idx);
    if (me.grid[m.idx].up) throw new RuleError('That card is already face up');
    let next: Game = { ...setGrid(g, pi, flipAt(me.grid, m.idx)), lastAction: { playerId, kind: 'teeFlip', idx: m.idx, flipped: me.grid[m.idx].v } };
    if (next.players.every((p) => 8 - faceDown(p) >= 2)) {
      next = { ...next, phase: 'play', log: [...next.log, `${name(next, next.players[next.turn].id)} tees off`] };
    }
    return bump(next);
  }

  if (g.phase !== 'play') throw new RuleError('Not playing right now');
  if (pi !== g.turn) throw new RuleError(`It's ${g.players[g.turn].name}'s turn`);

  switch (m.t) {
    case 'draw': {
      if (g.drawn) throw new RuleError('You already drew');
      if (m.from === 'discard') {
        if (!g.discard.length) throw new RuleError('Discard pile is empty');
        const discard = g.discard.slice();
        const v = discard.pop()!;
        return bump({ ...g, discard, drawn: { v, from: 'discard' }, lastAction: { playerId, kind: 'draw', from: 'discard', card: v } });
      }
      let deck = g.deck.slice();
      let discard = g.discard.slice();
      if (!deck.length) { // reshuffle all but the top discard
        const top = discard.pop()!;
        deck = shuffle(discard, rng);
        discard = [top];
      }
      const v = deck.pop()!;
      return bump({ ...g, deck, discard, drawn: { v, from: 'deck' }, lastAction: { playerId, kind: 'draw', from: 'deck', card: v } });
    }
    case 'swap': {
      if (!g.drawn) throw new RuleError('Draw a card first');
      checkIdx(m.idx);
      const old = me.grid[m.idx].v;
      const grid = me.grid.map((s, i) => (i === m.idx ? { v: g.drawn!.v, up: true } : s));
      const next: Game = {
        ...setGrid(g, pi, grid), discard: [...g.discard, old], drawn: null,
        lastAction: { playerId, kind: 'swap', from: g.drawn.from, card: g.drawn.v, replaced: old, idx: m.idx },
      };
      return endTurn(logged(next, `${me.name} placed ${a(g.drawn.v)}, tossed ${a(old)}`), rng);
    }
    case 'discardFlip': {
      if (!g.drawn) throw new RuleError('Draw a card first');
      if (g.drawn.from !== 'deck') throw new RuleError('A card taken from the discard pile must be placed');
      const v = g.drawn.v;
      if (m.idx === undefined) {
        if (!(g.rules.passOnLastCard && faceDown(me) === 1)) throw new RuleError('Pick a face-down card to flip');
        const next: Game = { ...g, discard: [...g.discard, v], drawn: null, lastAction: { playerId, kind: 'pass', card: v } };
        return endTurn(logged(next, `${me.name} tossed ${a(v)} and passed`), rng);
      }
      checkIdx(m.idx);
      if (me.grid[m.idx].up) throw new RuleError('Pick a face-down card to flip');
      const next: Game = {
        ...setGrid(g, pi, flipAt(me.grid, m.idx)), discard: [...g.discard, v], drawn: null,
        lastAction: { playerId, kind: 'discardFlip', card: v, idx: m.idx, flipped: me.grid[m.idx].v },
      };
      return endTurn(logged(next, `${me.name} tossed ${a(v)}, flipped ${a(me.grid[m.idx].v)}`), rng);
    }
    default:
      throw new RuleError('Unknown move');
  }
}

function endTurn(g: Game, rng: Rng): Game {
  const cur = g.players[g.turn];
  let { wentOut, finalTurnsLeft } = g;
  if (finalTurnsLeft !== null) {
    finalTurnsLeft -= 1;
  } else if (faceDown(cur) === 0) {
    wentOut = cur.id;
    finalTurnsLeft = g.players.length - 1;
    g = logged(g, `${cur.name} is out! Everyone else gets one last turn`);
  }
  if (finalTurnsLeft === 0) return finishHole({ ...g, wentOut, finalTurnsLeft }, rng);
  return bump({ ...g, wentOut, finalTurnsLeft, turn: (g.turn + 1) % g.players.length });
}

function finishHole(g: Game, rng: Rng): Game {
  const grids = g.players.map((p) => p.grid.map((s) => s.v));
  const scores = grids.map((vals) => scoreGrid(vals, g.rules));
  const players = g.players.map((p, i) => ({ ...p, grid: p.grid.map((s) => ({ ...s, up: true })), scores: [...p.scores, scores[i]] }));
  const lastHole: HoleResult = { hole: g.hole, grids, scores, wentOut: g.wentOut };
  const done = { ...g, players, lastHole, drawn: null };
  if (g.hole >= g.rules.holes) {
    const totals = players.map((p) => total(p));
    const best = Math.min(...totals);
    const winners = players.filter((_, i) => totals[i] === best).map((p) => p.name).join(' & ');
    return bump({ ...logged(done, `Game over! ${winners} wins with ${best}`), phase: 'gameover' });
  }
  return dealHole(logged(done, `Hole ${g.hole} done`), rng);
}

export function scoreGrid(vals: Card[], rules: HouseRules = DEFAULT_RULES): number {
  let sum = 0;
  const pairs = new Map<Card, number>();
  for (let c = 0; c < 4; c++) {
    const a = vals[c], b = vals[c + 4];
    if (a === b) {
      sum += a === -5 ? -10 : 0;
      pairs.set(a, (pairs.get(a) ?? 0) + 1);
    } else sum += a + b;
  }
  if (rules.pairBonus) for (const n of pairs.values()) if (n >= 2) sum += -5 * n; // 2 -> -10, 3 -> -15, 4 -> -20
  return sum;
}

/** Score counting only face-up cards (shown during play). */
export function visibleScore(grid: Slot[], rules: HouseRules = DEFAULT_RULES): number {
  let sum = 0;
  const pairs = new Map<Card, number>();
  for (let c = 0; c < 4; c++) {
    const a = grid[c], b = grid[c + 4];
    if (a.up && b.up && a.v === b.v) {
      sum += a.v === -5 ? -10 : 0;
      pairs.set(a.v, (pairs.get(a.v) ?? 0) + 1);
    } else sum += (a.up ? a.v : 0) + (b.up ? b.v : 0);
  }
  if (rules.pairBonus) for (const n of pairs.values()) if (n >= 2) sum += -5 * n;
  return sum;
}

export const total = (p: Player) => p.scores.reduce((a, b) => a + b, 0);
export const label = (v: Card) => (v === -5 ? 'Hole-in-One (-5)' : String(v));
const a = (v: Card) => (v === 8 || v === 11 ? `an ${v}` : v === -5 ? 'a Hole-in-One' : `a ${v}`);

function checkIdx(i: number) { if (!Number.isInteger(i) || i < 0 || i > 7) throw new RuleError('Bad card position'); }
function flipAt(grid: Slot[], i: number): Slot[] { return grid.map((s, j) => (j === i ? { ...s, up: true } : s)); }
function setGrid(g: Game, pi: number, grid: Slot[]): Game {
  return { ...g, players: g.players.map((p, i) => (i === pi ? { ...p, grid } : p)) };
}
function logged(g: Game, line: string): Game { return { ...g, log: [...g.log, line].slice(-30) }; }

// ---------- What players are allowed to see ----------

export interface PublicSlot { v: Card | null; up: boolean }
export interface PublicGame {
  id: string; version: number; hostId: string; rules: HouseRules; phase: Phase; hole: number;
  players: { id: string; name: string; grid: PublicSlot[]; scores: number[]; total: number; showing: number }[];
  deckCount: number; discardTop: Card | null; turn: number; drawn: Game['drawn'];
  wentOut: string | null; finalTurnsLeft: number | null; waitingOn: string[]; lastHole: HoleResult | null;
  lastAction: LastAction | null; log: string[];
}

/** Hides the deck order and every face-down card. Nobody (not even the owner) knows face-down values in Play Nine. */
export function publicView(g: Game): PublicGame {
  return {
    id: g.id, version: g.version, hostId: g.hostId, rules: g.rules, phase: g.phase, hole: g.hole,
    players: g.players.map((p) => ({
      id: p.id, name: p.name, scores: p.scores, total: total(p),
      grid: p.grid.map((s) => ({ v: s.up ? s.v : null, up: s.up })),
      showing: p.grid.length ? visibleScore(p.grid, g.rules) : 0,
    })),
    deckCount: g.deck.length, discardTop: g.discard.at(-1) ?? null, turn: g.turn, drawn: g.drawn,
    wentOut: g.wentOut, finalTurnsLeft: g.finalTurnsLeft, waitingOn: waitingOn(g), lastHole: g.lastHole,
    lastAction: g.lastAction ?? null, log: g.log,
  };
}
