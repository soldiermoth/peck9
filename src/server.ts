// The dealer: the only place the real deck and face-down cards live.
// HTTP for joining and making moves; Caprid (or Server-Sent Events as a fallback) for pushing state live.

import http from 'node:http';
import { randomBytes, randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  addPlayer, applyMove, createGame, publicView, RuleError, startGame, waitingOn, type Game, type HouseRules, type Move,
} from './rules.ts';
import { CapridBroadcaster, capridConfigFromEnv, viewerToken } from './caprid.ts';
import { notifyTurn } from './notify.ts';
import { storeFromEnv } from './storage.ts';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 8787);
const PUBLIC_URL = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${PORT}`).replace(/\/$/, '');

const rng = () => randomInt(0, 2 ** 32) / 2 ** 32;
const store = storeFromEnv(path.join(ROOT, 'data'));
const capridCfg = capridConfigFromEnv();
const caprid = capridCfg ? new CapridBroadcaster(capridCfg) : null;

interface Stored { game: Game; secrets: Record<string, string>; emails: Record<string, string>; seen: Record<string, number> }
const games = new Map<string, Stored>();
const sse = new Map<string, Set<http.ServerResponse>>();

// ---------- storage ----------

async function load() {
  for (const doc of await store.loadAll()) {
    const s: Stored = JSON.parse(doc);
    games.set(s.game.id, s);
  }
  console.log(`Loaded ${games.size} game(s) from ${store.name}`);
}

async function save(s: Stored) {
  await store.save(s.game.id, JSON.stringify(s));
}

// ---------- broadcasting ----------

async function broadcast(s: Stored) {
  const view = publicView(s.game);
  const line = `data: ${JSON.stringify(view)}\n\n`;
  for (const res of sse.get(s.game.id) ?? []) res.write(line);
  if (caprid) caprid.publish(s.game.id, view).catch((e) => console.error('[caprid] publish failed', e));
}

function notifyNewlyWaiting(s: Stored, before: string[]) {
  const after = waitingOn(s.game);
  const g = s.game;
  for (const id of after) {
    if (before.includes(id)) continue;
    const email = s.emails[id];
    if (!email) continue;
    if (Date.now() - (s.seen[id] ?? 0) < 2 * 60_000) continue; // they're looking at the game right now
    const p = g.players.find((x) => x.id === id)!;
    const subject = g.phase === 'teeoff' ? `Hole ${g.hole} is dealt: flip your two cards` : `Your turn in Play Nine (hole ${g.hole})`;
    notifyTurn(email, p.name, subject, `${PUBLIC_URL}/g/${g.id}`).catch((e) => console.error('[notify]', e));
  }
}

async function commit(s: Stored, next: Game) {
  const before = waitingOn(s.game);
  s.game = next;
  await save(s);
  await broadcast(s);
  notifyNewlyWaiting(s, before);
}

// ---------- helpers ----------

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const gameId = () => Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
const token = (n: number) => randomBytes(n).toString('hex');

class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }

async function body(req: http.IncomingMessage): Promise<any> {
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 10_000) throw new HttpError(413, 'Too large'); }
  try { return raw ? JSON.parse(raw) : {}; } catch { throw new HttpError(400, 'Bad JSON'); }
}

function cleanName(n: unknown) {
  const s = String(n ?? '').trim().slice(0, 20);
  if (!s) throw new HttpError(400, 'Enter your name');
  return s;
}
function cleanEmail(e: unknown) {
  const s = String(e ?? '').trim().slice(0, 120);
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s) ? s : '';
}

function getGame(id: string) {
  const s = games.get(id.toUpperCase());
  if (!s) throw new HttpError(404, 'Game not found');
  return s;
}
function auth(s: Stored, b: any) {
  if (!b.playerId || s.secrets[b.playerId] !== b.secret) throw new HttpError(403, 'Not a player in this game');
  s.seen[b.playerId] = Date.now();
  return b.playerId as string;
}

function json(res: http.ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
async function serveStatic(res: http.ServerResponse, file: string) {
  try {
    const data = await readFile(path.join(PUBLIC, file));
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  } catch { res.writeHead(404).end('Not found'); }
}

// ---------- routes ----------

async function route(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = new URL(req.url ?? '/', 'http://x');
  const parts = url.pathname.split('/').filter(Boolean);
  const method = req.method ?? 'GET';

  if (parts[0] !== 'api') {
    if (parts.length === 0 || parts[0] === 'g' || (parts.length === 1 && parts[0] === 'styleguide')) return serveStatic(res, 'index.html');
    if (parts.length === 1 && /^[\w.-]+$/.test(parts[0])) return serveStatic(res, parts[0]);
    if (parts.length === 2 && parts[0] === 'chunks' && /^[\w.-]+$/.test(parts[1])) return serveStatic(res, `chunks/${parts[1]}`);
    return res.writeHead(404).end('Not found');
  }

  // POST /api/games  -> create
  if (method === 'POST' && parts.length === 2 && parts[1] === 'games') {
    const b = await body(req);
    const playerId = token(4), secret = token(12);
    let id = gameId();
    while (games.has(id)) id = gameId();
    const rules: Partial<HouseRules> = {
      pairBonus: b.rules?.pairBonus !== false,
      passOnLastCard: b.rules?.passOnLastCard !== false,
      holes: [3, 6, 9].includes(b.rules?.holes) ? b.rules.holes : 9,
    };
    const s: Stored = {
      game: createGame(id, { id: playerId, name: cleanName(b.name) }, rules),
      secrets: { [playerId]: secret }, emails: {}, seen: {},
    };
    const email = cleanEmail(b.email);
    if (email) s.emails[playerId] = email;
    games.set(id, s);
    await save(s);
    return json(res, 200, { gameId: id, playerId, secret });
  }

  if (parts[1] !== 'games' || !parts[2]) throw new HttpError(404, 'Not found');
  const s = getGame(parts[2]);
  const action = parts[3];

  if (method === 'GET' && action === 'state') {
    const pid = url.searchParams.get('playerId');
    if (pid && s.secrets[pid] === url.searchParams.get('secret')) s.seen[pid] = Date.now();
    return json(res, 200, publicView(s.game));
  }

  if (method === 'GET' && action === 'live') {
    if (!capridCfg) return json(res, 200, { mode: 'sse' });
    // Players (proven by their secret) may also publish their own camera at <gameId>/cams/<playerId>.
    const pid = url.searchParams.get('playerId');
    const player = pid && s.secrets[pid] === url.searchParams.get('secret') ? pid : null;
    return json(res, 200, {
      mode: 'caprid', url: capridCfg.url, namespace: [s.game.id], track: 'state',
      cams: [s.game.id, 'cams'], // each player's camera broadcast is cams + [playerId]
      canPublish: !!player,
      token: await viewerToken(capridCfg, s.game.id, player),
    });
  }

  if (method === 'GET' && action === 'events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify(publicView(s.game))}\n\n`);
    const set = sse.get(s.game.id) ?? new Set();
    sse.set(s.game.id, set);
    set.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => { clearInterval(ping); set.delete(res); });
    return;
  }

  if (method !== 'POST') throw new HttpError(404, 'Not found');
  const b = await body(req);

  if (action === 'join') {
    // Rejoining from a new device by the same name isn't supported on purpose: the secret lives in the browser.
    const playerId = token(4), secret = token(12);
    const next = addPlayer(s.game, { id: playerId, name: cleanName(b.name) });
    s.secrets[playerId] = secret;
    const email = cleanEmail(b.email);
    if (email) s.emails[playerId] = email;
    await commit(s, next);
    return json(res, 200, { gameId: s.game.id, playerId, secret });
  }

  const playerId = auth(s, b);

  if (action === 'email') {
    const email = cleanEmail(b.email);
    if (email) s.emails[playerId] = email; else delete s.emails[playerId];
    await save(s);
    return json(res, 200, { ok: true, email });
  }

  if (action === 'start') {
    if (playerId !== s.game.hostId) throw new HttpError(403, 'Only the host can start');
    await commit(s, startGame(s.game, rng));
    return json(res, 200, publicView(s.game));
  }

  if (action === 'move') {
    // `v` is the state version the player was looking at; stale or duplicate moves are rejected.
    if (b.v !== s.game.version) throw new HttpError(409, 'The game moved on; refreshing');
    await commit(s, applyMove(s.game, playerId, b.move as Move, rng));
    return json(res, 200, publicView(s.game));
  }

  throw new HttpError(404, 'Not found');
}

const server = http.createServer((req, res) => {
  route(req, res).catch((e) => {
    if (e instanceof HttpError) return json(res, e.status, { error: e.message });
    if (e instanceof RuleError) return json(res, 400, { error: e.message });
    console.error(e);
    json(res, 500, { error: 'Something went wrong' });
  });
});

await load();
server.listen(PORT, () => {
  console.log(`Play Nine dealer on ${PUBLIC_URL}  (live updates: ${caprid ? `Caprid, namespace ${capridCfg!.namespace}` : 'SSE fallback'})`);
});
