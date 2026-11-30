// Dev helper: plays every seat listed in a JSON file until it's someone else's move.
//   npx tsx scripts/bots.ts <baseUrl> <gameId> <players.json lines> [maxMoves]
import { readFileSync } from 'node:fs';
const [base, gameId, file, max = '1'] = process.argv.slice(2);
const bots = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const post = async (p: string, b: unknown) => {
  const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  const j = await r.json(); if (!r.ok) throw new Error(JSON.stringify(j)); return j;
};
let moves = 0;
while (moves < Number(max)) {
  const s = await (await fetch(`${base}/api/games/${gameId}/state`)).json();
  const bot = bots.find((b) => s.waitingOn.includes(b.playerId));
  if (!bot || s.phase === 'gameover') break;
  const p = s.players.find((x: any) => x.id === bot.playerId);
  const down = p.grid.map((c: any, i: number) => (c.up ? -1 : i)).filter((i: number) => i >= 0);
  let move;
  if (s.phase === 'teeoff') move = { t: 'flip', idx: down[0] };
  else if (!s.drawn) move = { t: 'draw', from: s.discardTop !== null && s.discardTop <= 3 ? 'discard' : 'deck' };
  else if (s.drawn.from === 'discard' || s.drawn.v <= 4) {
    const worst = p.grid.reduce((bi: number, c: any, i: number) => (c.up && c.v > (p.grid[bi].up ? p.grid[bi].v : -99) ? i : bi), down[0] ?? 0);
    move = { t: 'swap', idx: worst };
  } else move = down.length ? { t: 'discardFlip', idx: down[0] } : { t: 'swap', idx: 0 };
  await post(`/api/games/${gameId}/move`, { ...bot, v: s.version, move });
  console.log(p.name, JSON.stringify(move));
  moves++;
}
