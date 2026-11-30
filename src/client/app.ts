import type { PublicGame, Move, PublicSlot, Card } from '../rules.ts';
import { describeLastAction } from '../playbyplay.ts';
import { CART_DEFS, miniCart, renderScene, SCENE_SLOT, type SceneOpts } from './scene.ts';
import { card, esc, feltMat, FlipTracker, iconButton, pairedSet, pill, scorecardStrip } from './ui.ts';
import type { VideoRoom } from './video.ts';

type Creds = { playerId: string; secret: string };

const app = document.getElementById('app')!;
document.getElementById('defs')!.innerHTML = CART_DEFS;

let view: PublicGame | null = null;
let creds: Creds | null = null;
let gameId: string | null = null;
let tossMode = false; // after drawing from the deck: "toss it and flip one" instead of swapping
let busy = false;
let sheet: 'scores' | 'menu' | null = null;
let error = '';
let room: VideoRoom | null = null; // live video, created once someone turns their camera on
const flips = new FlipTracker();
let lastStripKey = '';

const liveQuery = () => (creds ? `?playerId=${creds.playerId}&secret=${creds.secret}` : '');

async function ensureRoom() {
  if (room || !creds) return room;
  const { VideoRoom } = await import('./video.ts'); // loaded only when someone turns video on
  room = new VideoRoom(creds.playerId, () => api(`/api/games/${gameId}/live${liveQuery()}`));
  room.onChange = render;
  return room;
}

// ---------- storage ----------
const credKey = (id: string) => `p9:${id}`;
function loadCreds(id: string): Creds | null {
  try { return JSON.parse(localStorage.getItem(credKey(id)) || 'null'); } catch { return null; }
}
function saveCreds(id: string, c: Creds) { try { localStorage.setItem(credKey(id), JSON.stringify(c)); } catch {} }
function savedName() { try { return localStorage.getItem('p9:name') || ''; } catch { return ''; } }
function saveName(n: string) { try { localStorage.setItem('p9:name', n); } catch {} }
function seenHole(): number { try { return Number(localStorage.getItem(`p9:seen:${gameId}`) || 0); } catch { return 0; } }
function markSeenHole(h: number) { try { localStorage.setItem(`p9:seen:${gameId}`, String(h)); } catch {} }

// ---------- api ----------
async function api(path: string, body?: unknown) {
  const res = await fetch(path, body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || 'Network error'), { status: res.status });
  return data;
}

function toast(msg: string) {
  document.querySelector('.toast')?.remove();
  const t = document.createElement('div');
  t.className = 'toast';
  t.setAttribute('role', 'status');
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2600);
}

// ---------- live updates ----------
function accept(v: PublicGame) {
  if (view && v.version < view.version) return;
  const prev = view;
  view = v;
  if (!v.drawn) tossMode = false;
  if (!v.lastHole && seenHole()) markSeenHole(0); // a rematch: no holes finished yet
  const myTurn = isMyTurn();
  document.title = myTurn ? '⛳ Your turn · Play Nine' : 'Play Nine';
  if (myTurn && prev && !wasMyTurn(prev) && navigator.vibrate && (navigator as any).userActivation?.hasBeenActive !== false) navigator.vibrate(60);
  render();
}

async function refresh() {
  if (!gameId) return;
  try { accept(await api(`/api/games/${gameId}/state${liveQuery()}`)); } catch (e: any) { error = e.message; render(); }
}

async function goLive(id: string) {
  const live = await api(`/api/games/${id}/live${liveQuery()}`);
  if (live.mode === 'caprid') {
    try {
      const [{ connectSupervisedSubscriber, readJSON }, { withWebSocketFallback }] = await Promise.all([
        import('@caprid/relay'), import('@caprid/relay-websocket'),
      ]);
      let first: string | null = live.token;
      const sub = await connectSupervisedSubscriber({
        url: live.url,
        createTransport: withWebSocketFallback(),
        getToken: async () => {
          if (first) { const t = first; first = null; return t; }
          return (await api(`/api/games/${id}/live${liveQuery()}`)).token;
        },
      });
      sub.want('state', { namespace: live.namespace, track: live.track, generations: true }, {
        onObject: (o: any) => { if (o.status === 'normal') accept(readJSON(o) as PublicGame); },
      });
      console.info('[play nine] live updates: Caprid');
      return;
    } catch (e) {
      console.warn('Caprid unavailable, falling back to SSE', e);
    }
  }
  console.info('[play nine] live updates: SSE');
  const es = new EventSource(`/api/games/${id}/events`);
  es.onmessage = (ev) => accept(JSON.parse(ev.data));
}

// ---------- actions ----------
async function move(m: Move) {
  if (!view || !creds || busy) return;
  busy = true;
  try {
    accept(await api(`/api/games/${gameId}/move`, { ...creds, v: view.version, move: m }));
  } catch (e: any) {
    toast(e.message);
    if (e.status === 409) await refresh();
  } finally { busy = false; render(); }
}

async function start() {
  try { accept(await api(`/api/games/${gameId}/start`, creds)); } catch (e: any) { toast(e.message); }
}

const me = () => view?.players.find((p) => p.id === creds?.playerId);
const isMyTurn = () => !!(view && creds && view.waitingOn.includes(creds.playerId));
const wasMyTurn = (v: PublicGame) => !!(creds && v.waitingOn.includes(creds.playerId));
const nameOf = (id: string | null | undefined) => view?.players.find((p) => p.id === id)?.name ?? '';
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const cardName = (v: Card) => (v === -5 ? 'Hole-in-One' : String(v));

function onMyCard(i: number) {
  const v = view!, p = me()!;
  if (!isMyTurn() || busy) return;
  if (v.phase === 'teeoff') { if (!p.grid[i].up) move({ t: 'flip', idx: i }); return; }
  if (!v.drawn) return toast('Draw from the deck or the discard pile first');
  if (tossMode) { if (!p.grid[i].up) move({ t: 'discardFlip', idx: i }); else toast('Pick a face-down card to flip'); return; }
  move({ t: 'swap', idx: i });
}

// ---------- shared pieces ----------

/** A player's 2x4 grid. `tap(i)` says which cards are tappable right now. */
function gridHtml(pid: string, grid: PublicSlot[], o: { tap?: (i: number) => boolean; w?: number; fluid?: boolean; mine?: boolean } = {}) {
  const pairs = pairedSet(grid);
  const cells = grid.map((s, i) => {
    const flip = flips.check(`${view!.hole}:${pid}:${i}`, s.up ? s.v : null);
    const tap = !!o.tap?.(i);
    return card(s.up ? s.v : null, {
      w: o.w, fluid: o.fluid, flip, ring: tap ? 'tap' : pairs.has(i) ? 'pair' : null,
      button: !!o.mine, attrs: o.mine ? `data-i="${i}" ${tap ? '' : 'aria-disabled="true"'}` : '',
      label: s.up ? `Card ${s.v}${pairs.has(i) ? ', paired' : ''}` : 'Face-down card',
    });
  });
  return `<div class="grid4 ${o.fluid ? 'big' : ''}">${cells.join('')}</div>`;
}

function videoButtons() {
  if (!creds) return '';
  if (!room || !room.joined) {
    return iconButton('cam', room?.joining ? 'Starting camera…' : 'Turn on my camera', { id: 'vjoin', disabled: !!room?.joining });
  }
  return iconButton(room.micOn ? 'mic' : 'micOff', room.micOn ? 'Mute microphone' : 'Unmute microphone', { id: 'vmic' })
    + iconButton(room.camOn ? 'cam' : 'camOff', room.camOn ? 'Turn camera off' : 'Turn camera on', { id: 'vcam' });
}

function header(chips = '') {
  const v = view!;
  return `<header class="top">
    <div class="hole"><div class="hn"><b>Hole ${v.hole}</b><span>/ ${v.rules.holes}</span></div>${chips ? `<div class="chips">${chips}</div>` : ''}</div>
    ${videoButtons()}
    ${pill('Scores', { id: 'scores' })}
    ${iconButton('more', 'Game menu', { id: 'menu' })}
  </header>${room?.error ? `<div class="vid-error" role="alert">${esc(room.error)}</div>` : ''}`;
}

/** Marks the strip "fresh" (a little settle animation) only when its sentence changes. */
function strip(t: { title: string; detail?: string; card?: Card | null }) {
  const key = `${t.title}|${t.detail ?? ''}`;
  const fresh = key !== lastStripKey;
  lastStripKey = key;
  return scorecardStrip(t, fresh ? 'fresh' : '');
}

function mountScene(opts: SceneOpts) {
  const slot = app.querySelector<HTMLElement>('#scene-slot');
  if (!slot || !view) return;
  renderScene(slot, view, creds?.playerId ?? null, room, opts);
  room?.setPlayers(view.players.map((p) => p.id));
}

function bindCommon() {
  app.querySelector('#vjoin')?.addEventListener('click', async () => { (await ensureRoom())?.join(); });
  app.querySelector('#vmic')?.addEventListener('click', () => room?.toggleMic());
  app.querySelector('#vcam')?.addEventListener('click', () => room?.toggleCam());
  app.querySelector('#scores')?.addEventListener('click', () => { sheet = 'scores'; render(); });
  app.querySelector('#menu')?.addEventListener('click', () => { sheet = 'menu'; render(); });
  app.querySelectorAll<HTMLElement>('[data-i]').forEach((el) => el.addEventListener('click', () => onMyCard(Number(el.dataset.i))));
  bindSheet();
}

// ---------- screens ----------

function home() {
  const name = savedName();
  app.innerHTML = `
    <div class="logo">Play <span>Nine</span></div>
    <p class="lead">The card game of golf for the whole family, one turn at a time, with everyone on video in their own golf cart.</p>
    ${error ? `<div class="err">${esc(error)}</div>` : ''}
    <section class="panel">
      <h2>Start a new game</h2>
      <label class="f">Your name<input id="name" type="text" maxlength="20" value="${esc(name)}" autocomplete="given-name"></label>
      <label class="f">Email for "your turn" alerts (optional)<input id="email" type="email" autocomplete="email"></label>
      <label class="f">Holes
        <select id="holes"><option value="9" selected>9 holes (full game)</option><option value="6">6 holes</option><option value="3">3 holes (quick)</option></select></label>
      <label class="check"><input id="bonus" type="checkbox" checked><span>Bonus for matching pairs (−10 / −15 / −20)</span></label>
      <label class="check"><input id="pass" type="checkbox" checked><span>Can pass when only one card is face down</span></label>
      ${pill('Create game', { id: 'create', primary: true, block: true })}
    </section>
    <section class="panel">
      <h2>Join with a code</h2>
      <div class="row"><input id="code" type="text" maxlength="6" placeholder="ABC123" aria-label="Game code" style="text-transform:uppercase">${pill('Go', { id: 'go' })}</div>
    </section>`;
  app.querySelector('#create')!.addEventListener('click', async () => {
    const n = (app.querySelector('#name') as HTMLInputElement).value.trim();
    if (!n) return toast('Enter your name');
    saveName(n);
    try {
      const r = await api('/api/games', {
        name: n, email: (app.querySelector('#email') as HTMLInputElement).value,
        rules: {
          holes: Number((app.querySelector('#holes') as HTMLSelectElement).value),
          pairBonus: (app.querySelector('#bonus') as HTMLInputElement).checked,
          passOnLastCard: (app.querySelector('#pass') as HTMLInputElement).checked,
        },
      });
      saveCreds(r.gameId, { playerId: r.playerId, secret: r.secret });
      location.href = `/g/${r.gameId}`;
    } catch (e: any) { toast(e.message); }
  });
  app.querySelector('#go')!.addEventListener('click', () => {
    const c = (app.querySelector('#code') as HTMLInputElement).value.trim().toUpperCase();
    if (c) location.href = `/g/${c}`;
  });
}

function joinForm() {
  app.innerHTML = `
    <div class="logo">Play <span>Nine</span></div>
    <p class="lead">You're invited to game <b class="num">${esc(gameId)}</b> with ${esc(view!.players.map((p) => p.name).join(', '))}.</p>
    <section class="panel">
      <label class="f">Your name<input id="name" type="text" maxlength="20" value="${esc(savedName())}" autocomplete="given-name"></label>
      <label class="f">Email for "your turn" alerts (optional)<input id="email" type="email" autocomplete="email"></label>
      ${pill('Join game', { id: 'join', primary: true, block: true })}
    </section>`;
  app.querySelector('#join')!.addEventListener('click', async () => {
    const n = (app.querySelector('#name') as HTMLInputElement).value.trim();
    if (!n) return toast('Enter your name');
    saveName(n);
    try {
      const r = await api(`/api/games/${gameId}/join`, { name: n, email: (app.querySelector('#email') as HTMLInputElement).value });
      creds = { playerId: r.playerId, secret: r.secret };
      saveCreds(gameId!, creds);
      await refresh();
    } catch (e: any) { toast(e.message); }
  });
}

function shareLink() {
  const url = `${location.origin}/g/${gameId}`;
  if (navigator.share) navigator.share({ title: 'Play Nine', text: `Join our Play Nine game! Code ${gameId}`, url }).catch(() => {});
  else navigator.clipboard?.writeText(url).then(() => toast('Link copied'));
}

function onVideoCount() {
  if (!room?.joined || !view) return null;
  return view.players.filter((p) => room!.isLive(p.id)).length;
}

/** Screen 1: everyone parked at the clubhouse. */
function lobby() {
  const v = view!;
  const host = creds?.playerId === v.hostId;
  const onVid = onVideoCount();
  const facts = [plural(v.players.length, 'player'), onVid !== null ? `${onVid} on video` : '', plural(v.rules.holes, 'hole')].filter(Boolean).join(' · ');
  const vid = !room?.joined
    ? pill(room?.joining ? 'Starting camera…' : 'Turn on my camera', { id: 'vjoin', block: true, disabled: !!room?.joining })
    : `<div class="row" style="justify-content:center">${videoButtons()}${pill('Leave video', { id: 'vleave', small: true })}</div>`;
  app.innerHTML = `
    <div class="lobby-code">
      <div class="logo" style="margin:0;font-size:28px">Play <span>Nine</span></div>
      <div class="code num"><small>GAME CODE</small>${esc(v.id)}</div>
    </div>
    ${SCENE_SLOT}
    <div class="center stack" style="gap:4px">
      <p class="headline">${v.players.length < 2 ? 'Waiting for family to arrive' : "Everyone's at the clubhouse"}</p>
      <div class="muted">${facts}</div>
    </div>
    ${room?.error ? `<div class="vid-error center" role="alert">${esc(room.error)}</div>` : ''}
    <div class="stack" style="margin-top:auto">
      ${vid}
      ${host ? pill(v.players.length < 2 ? 'Waiting for players…' : 'Tee off', { id: 'start', primary: true, block: true, disabled: v.players.length < 2 })
        : `<p class="muted center">Waiting for ${esc(nameOf(v.hostId))} to tee off</p>`}
      <button class="linkish" id="share">Invite more family</button>
      <p class="muted center" style="font-size:12px;margin:0">Pair bonus ${v.rules.pairBonus ? 'on' : 'off'} · pass on last card ${v.rules.passOnLastCard ? 'on' : 'off'}</p>
    </div>
    ${sheetHtml()}`;
  app.querySelector('#share')!.addEventListener('click', shareLink);
  app.querySelector('#start')?.addEventListener('click', start);
  app.querySelector('#vleave')?.addEventListener('click', () => room?.leave());
  mountScene({ mode: 'lobby', center: null, glow: [] });
  bindCommon();
}

/** Screen 2: everyone flips two at once. */
function teeOff() {
  const v = view!, p = me();
  const flipping = v.players.filter((x) => v.waitingOn.includes(x.id));
  const mineLeft = p ? 2 - p.grid.filter((s) => s.up).length : 0;
  const others = flipping.filter((x) => x.id !== p?.id).map((x) => x.name);
  const t = p && mineLeft > 0
    ? { title: `Tee off: flip ${mineLeft === 2 ? 'two cards' : 'one more card'}`, detail: others.length ? `Still flipping: ${others.join(', ')}` : 'Everyone else is ready' }
    : { title: `Waiting on ${others.join(', ') || 'everyone'}`, detail: 'Tee off: everyone flips two cards' };
  app.innerHTML = `
    ${header()}
    ${SCENE_SLOT}
    ${strip(t)}
    ${p ? feltMat(`<span>Your cards</span><span>showing <b class="num">${p.showing}</b></span>`,
      gridHtml(p.id, p.grid, { fluid: true, mine: true, tap: (i) => mineLeft > 0 && !p.grid[i].up && !busy })) : spectatorNote()}
    ${sheetHtml()}`;
  mountScene({ mode: 'teeoff', center: null, glow: flipping.map((x) => x.id) });
  bindCommon();
}

const lastRoundChip = () => (view!.finalTurnsLeft !== null ? '<span class="chip warn">Last round</span>' : '');

/** Screen 3: your turn. */
function yourTurn() {
  const v = view!, p = me()!;
  const drawable = !v.drawn && !busy;
  const canPass = v.rules.passOnLastCard && p.grid.filter((s) => !s.up).length === 1;
  const tap = (i: number) => !!v.drawn && !busy && (tossMode ? !p.grid[i].up : true);
  const drawnFlip = flips.check('drawn', v.drawn ? v.drawn.v : null);
  const la = describeLastAction(v, p.id);
  const before = la && v.lastAction?.playerId !== p.id ? strip(la) : '';

  let say = '', actions = '';
  if (!v.drawn) {
    say = `Draw a card<small>Take one from the deck${v.discardTop !== null ? `, or the ${cardName(v.discardTop)} from the discard` : ''}</small>`;
  } else if (v.drawn.from === 'discard') {
    say = `Tap a card to swap in your ${cardName(v.drawn.v)}<small>A discard pickup has to be placed</small>`;
  } else if (!tossMode) {
    say = `Tap a card to swap in your ${cardName(v.drawn.v)}`;
    actions = pill('Toss it, flip one', { id: 'toss', small: true });
  } else {
    say = `Tap a face-down card to flip<small>Your ${cardName(v.drawn.v)} goes on the discard</small>`;
    actions = pill('Keep it', { id: 'untoss', small: true });
  }
  if (v.drawn?.from === 'deck' && canPass) actions += pill('Toss &amp; pass', { id: 'pass', small: true });

  app.innerHTML = `
    ${header(`<span class="chip">Your turn</span>${lastRoundChip()}`)}
    ${SCENE_SLOT}
    ${before}
    <div class="piles">
      <div class="pile">${card(null, { w: 56, button: true, ring: drawable ? 'tap' : null, attrs: `id="deck" ${drawable ? '' : 'disabled'}`, label: `Draw from the deck, ${v.deckCount} left` })}<span>Deck · <span class="num">${v.deckCount}</span></span></div>
      <div class="pile">${v.discardTop !== null
        ? card(v.discardTop, { w: 56, button: true, ring: drawable ? 'tap' : null, attrs: `id="discard" ${drawable ? '' : 'disabled'}`, label: `Take the ${cardName(v.discardTop)} from the discard` })
        : card('empty', { w: 56 })}Discard</div>
      ${v.drawn ? `<div class="pile">${card(v.drawn.v, { w: 64, tilt: -5, ring: tossMode ? null : 'tap', flip: drawnFlip })}You drew</div>` : ''}
    </div>
    <div class="prompt"><div class="say">${say}</div>${actions}</div>
    ${feltMat(`<span>Your cards</span><span>showing <b class="num">${p.showing}</b> · total <b class="num">${p.total}</b></span>`,
      gridHtml(p.id, p.grid, { fluid: true, mine: true, tap }))}
    ${sheetHtml()}`;
  app.querySelector('#deck')?.addEventListener('click', () => drawable && move({ t: 'draw', from: 'deck' }));
  app.querySelector('#discard')?.addEventListener('click', () => drawable && move({ t: 'draw', from: 'discard' }));
  app.querySelector('#toss')?.addEventListener('click', () => { tossMode = true; render(); });
  app.querySelector('#untoss')?.addEventListener('click', () => { tossMode = false; render(); });
  app.querySelector('#pass')?.addEventListener('click', () => move({ t: 'discardFlip' }));
  mountScene({ mode: 'yourturn', center: p.id, glow: [p.id] });
  bindCommon();
}

/** Screen 4: someone else's turn. Their cards large; yours as a mini strip. */
function watching() {
  const v = view!, p = me();
  const them = v.players[v.turn];
  const la = describeLastAction(v, p?.id ?? null);
  const t = la ?? { title: `${them.name}'s turn`, detail: 'Drawing a card', card: null };
  const upNext = la && v.lastAction?.playerId !== them.id ? { ...la, detail: `${la.detail ? `${la.detail} · ` : ''}${them.name} is up` } : t;
  app.innerHTML = `
    ${header(lastRoundChip())}
    ${SCENE_SLOT}
    ${strip(upNext)}
    ${feltMat(`<span>${esc(them.name)}'s cards${v.wentOut === them.id ? ' · went out' : ''}</span><span>showing <b class="num">${them.showing}</b></span>`,
      gridHtml(them.id, them.grid, { w: 54 }))}
    ${p ? `<div class="mine-mini"><div class="label">Your cards · showing <span class="num">${p.showing}</span></div>
      <div class="grid4" style="gap:3px">${p.grid.map((s) => card(s.up ? s.v : null, { w: 20 })).join('')}</div></div>` : spectatorNote()}
    ${sheetHtml()}`;
  mountScene({ mode: 'watching', center: them.id, glow: [them.id] });
  bindCommon();
}

function spectatorNote() { return '<p class="muted center">You\'re watching. This game started before you joined.</p>'; }

/** Screen 5: hole results (and the final leaderboard). */
function results(final: boolean) {
  const v = view!, h = v.lastHole!;
  const myId = creds?.playerId ?? null;
  const rows = v.players.map((p, i) => ({ p, i, hole: h.scores[i] ?? 0 }))
    .sort((a, b) => a.p.total - b.p.total || a.hole - b.hole);
  const bestHole = Math.min(...h.scores);
  const holeWinners = v.players.filter((_, i) => h.scores[i] === bestHole);
  const bestTotal = rows[0]?.p.total;
  const winners = rows.filter((r) => r.p.total === bestTotal).map((r) => r.p.name);
  const winnerIdx = v.players.indexOf(holeWinners[0]);
  const title = final
    ? `${winners.join(' & ')} win${winners.length === 1 ? 's' : ''}`
    : `${holeWinners.map((p) => p.name).join(' & ')} ${holeWinners.length === 1 ? 'takes' : 'share'} the hole`;
  let rank = 0, prev: number | null = null;
  const rowHtml = rows.map((r, n) => {
    if (r.p.total !== prev) { rank = n + 1; prev = r.p.total; }
    const notes = [`Total ${r.p.total}`, h.wentOut === r.p.id ? 'went out first' : ''].filter(Boolean).join(' · ');
    return `<div class="lb-row ${r.p.total === bestTotal ? 'leader' : ''}">
      <div class="rank">${rank}</div><div class="mc" data-pid="${esc(r.p.id)}"></div>
      <div class="who"><b>${esc(r.p.name)}${r.p.id === myId ? ' (you)' : ''}</b><span>${final ? `Hole ${h.hole}: ${r.hole}${h.wentOut === r.p.id ? ' · went out first' : ''}` : esc(notes)}</span></div>
      <div class="big">${final ? r.p.total : r.hole}</div></div>`;
  }).join('');
  const hand = h.grids[winnerIdx] ?? [];
  const handSlots = hand.map((c) => ({ v: c, up: true }));
  const pairs = pairedSet(handSlots);
  const host = myId === v.hostId;
  const action = final
    ? (host ? pill('Play again', { id: 'again', primary: true, block: true }) : '<p class="muted center">The host can start a rematch.</p>')
    : pill(`On to hole ${v.hole}`, { id: 'next', primary: true, block: true });
  app.innerHTML = `
    <div class="results-head"><div class="over">${final ? `FINAL ROUND · ${plural(v.rules.holes, 'HOLE')}` : `HOLE ${h.hole} OF ${v.rules.holes} · DONE`}</div>
      <h1>${esc(title)}</h1></div>
    <div class="board-rows">${rowHtml}</div>
    ${feltMat(`<span>${esc(holeWinners[0]?.name ?? '')}${final ? ` took hole ${h.hole}` : "'s winning hand"}</span><span>scored <b class="num">${bestHole}</b></span>`,
      `<div class="grid4">${hand.map((c, i) => card(c, { w: 44, ring: pairs.has(i) ? 'pair' : null })).join('')}</div>`)}
    <div class="stack" style="margin-top:auto">${action}${final ? pill('Full scorecard', { id: 'scores', block: true }) : ''}</div>
    ${sheetHtml()}`;
  app.querySelectorAll<HTMLElement>('.mc').forEach((el) => el.replaceWith(miniCart(v, el.dataset.pid!, myId, room, 70)));
  room?.setPlayers(v.players.map((p) => p.id));
  app.querySelector('#next')?.addEventListener('click', () => { markSeenHole(h.hole); render(); });
  app.querySelector('#again')?.addEventListener('click', start);
  bindCommon();
}

// ---------- sheets ----------

function scoreTable() {
  const v = view!;
  const holes = Math.max(...v.players.map((p) => p.scores.length), 0);
  const best = Math.min(...v.players.map((p) => p.total));
  return `<div class="scroll"><table class="scores">
    <tr><th>Player</th>${Array.from({ length: holes }, (_, i) => `<th>${i + 1}</th>`).join('')}<th>Total</th></tr>
    ${[...v.players].sort((a, b) => a.total - b.total).map((p) => `<tr class="${holes && p.total === best ? 'lead' : ''}">
      <td>${esc(p.name)}</td>${p.scores.map((s) => `<td>${s}</td>`).join('')}<td><b>${p.total}</b></td></tr>`).join('')}
  </table></div>`;
}

function sheetHtml() {
  if (!sheet || !view) return '';
  if (sheet === 'scores') {
    return `<div class="sheet-bg" id="bg"><div class="sheet" role="dialog" aria-label="Scorecard"><h2>Scorecard</h2>${scoreTable()}
      <div class="log">${view.log.slice(-8).reverse().map((l) => `<div>${esc(l)}</div>`).join('')}</div>
      ${pill('Close', { id: 'close', block: true })}</div></div>`;
  }
  const personal = creds ? `${location.origin}/g/${gameId}#k=${creds.playerId}.${creds.secret}` : '';
  return `<div class="sheet-bg" id="bg"><div class="sheet" role="dialog" aria-label="Game menu">
    <h2>Game <span class="num">${esc(view.id)}</span></h2>
    ${pill('Share game link', { id: 'share', block: true })}
    ${room?.joined ? pill('Leave video', { id: 'vleave', block: true }) : ''}
    ${creds ? `<label class="f">Email for "your turn" alerts
        <div class="row"><input id="email" type="email" placeholder="you@example.com">${pill('Save', { id: 'saveEmail' })}</div></label>
      <label class="f">Your personal link: open it on another device to play as you. Don't share it.</label>
      ${pill('Copy my personal link', { id: 'copyMe', block: true })}` : ''}
    <p class="muted">${plural(view.rules.holes, 'hole')} · pair bonus ${view.rules.pairBonus ? 'on' : 'off'} · pass on last card ${view.rules.passOnLastCard ? 'on' : 'off'}</p>
    ${pill('Close', { id: 'close', block: true, primary: true })}
    <input type="hidden" id="personal" value="${esc(personal)}">
  </div></div>`;
}

function bindSheet() {
  const close = () => { sheet = null; render(); };
  app.querySelector('#close')?.addEventListener('click', close);
  app.querySelector('#bg')?.addEventListener('click', (e) => { if ((e.target as HTMLElement).id === 'bg') close(); });
  app.querySelector('.sheet #share')?.addEventListener('click', shareLink);
  app.querySelector('.sheet #vleave')?.addEventListener('click', () => { sheet = null; room?.leave(); });
  app.querySelector('#copyMe')?.addEventListener('click', () => {
    navigator.clipboard?.writeText((app.querySelector('#personal') as HTMLInputElement).value).then(() => toast('Copied. Keep it private'));
  });
  app.querySelector('#saveEmail')?.addEventListener('click', async () => {
    try {
      const r = await api(`/api/games/${gameId}/email`, { ...creds, email: (app.querySelector('#email') as HTMLInputElement).value });
      toast(r.email ? 'Alerts on' : 'Alerts off');
    } catch (e: any) { toast(e.message); }
  });
}

// ---------- routing ----------

function render() {
  if (location.pathname === '/styleguide') return;
  if (!gameId) return home();
  if (!view) {
    app.innerHTML = error
      ? `<div class="logo">Play <span>Nine</span></div><div class="err">${esc(error)}</div>${pill('Home', { id: 'home', block: true })}`
      : '<p class="muted center" style="margin-top:40vh">Shuffling…</p>';
    app.querySelector('#home')?.addEventListener('click', () => (location.href = '/'));
    return;
  }
  const v = view;
  if (v.phase === 'lobby') return creds ? lobby() : joinForm();
  if (v.phase === 'gameover' && v.lastHole) return results(true);
  if (v.lastHole && v.lastHole.hole > seenHole()) return results(false);
  if (v.phase === 'teeoff') return teeOff();
  if (isMyTurn()) return yourTurn();
  return watching();
}

// ---------- boot ----------
async function boot() {
  if (location.pathname === '/styleguide') {
    const { renderStyleguide } = await import('./styleguide.ts');
    return renderStyleguide(app);
  }
  const m = location.pathname.match(/^\/g\/([A-Za-z0-9]{6})/);
  if (!m) return render();
  gameId = m[1].toUpperCase();
  const k = location.hash.match(/k=([0-9a-f]+)\.([0-9a-f]+)/);
  if (k) { saveCreds(gameId, { playerId: k[1], secret: k[2] }); history.replaceState(null, '', `/g/${gameId}`); }
  creds = loadCreds(gameId);
  render();
  await refresh();
  goLive(gameId).catch((e) => console.warn('live updates unavailable', e));
  // Phones suspend background tabs: catch up whenever the game comes back on screen.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
  // Free hosts sleep after ~15 idle minutes and forget the game. While someone has it open, check in every 5.
  setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, 5 * 60_000);
}
boot();
