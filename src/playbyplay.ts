// Turns the last move into the sentence on the cream "scorecard" strip: "Dad took the 6 from the discard".

import type { Card, PublicGame } from './rules.ts';

export interface StripText { title: string; detail: string; card: Card | null }

const n = (v: Card) => (v === -5 ? 'Hole-in-One' : String(v));
const a = (v: Card) => (v === 8 || v === 11 ? `an ${v}` : v === -5 ? 'a Hole-in-One' : `a ${v}`);
const the = (v: Card) => `the ${n(v)}`;

/** `me` is the viewer's player id, so their own moves read "You …". */
export function describeLastAction(v: PublicGame, me: string | null): StripText | null {
  const la = v.lastAction;
  if (!la) return null;
  const you = la.playerId === me;
  const who = you ? 'You' : v.players.find((p) => p.id === la.playerId)?.name ?? 'Someone';
  const stillDeciding = v.phase === 'play' && v.drawn && v.players[v.turn]?.id === la.playerId;
  switch (la.kind) {
    case 'teeFlip':
      return { title: `${who} flipped ${a(la.flipped!)}`, detail: 'Teeing off', card: la.flipped ?? null };
    case 'draw':
      return {
        title: la.from === 'discard' ? `${who} took ${the(la.card!)} from the discard` : `${who} drew ${a(la.card!)} from the deck`,
        detail: stillDeciding ? (you ? 'Pick where it goes' : 'Deciding where it goes') : '',
        card: la.card ?? null,
      };
    case 'swap':
      return { title: `${who} swapped in ${the(la.card!)}`, detail: `Tossed ${a(la.replaced!)}`, card: la.card ?? null };
    case 'discardFlip':
      return { title: `${who} tossed ${the(la.card!)}`, detail: `Flipped ${a(la.flipped!)}`, card: la.flipped ?? null };
    case 'pass':
      return { title: `${who} tossed ${the(la.card!)}`, detail: 'Passed on the last card', card: la.card ?? null };
  }
}
