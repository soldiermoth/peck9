import type { PublicGame, Move, PublicSlot } from '../rules.ts';
import { renderScene } from './scene.ts';
import type { VideoRoom } from './video.ts';

type Creds = { playerId: string; secret: string };

const app = document.getElementById('app')!;
const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

let view: PublicGame | null = null;
let creds: Creds | null = null;
let gameId: string | null = null;
let tossMode = false; // after drawing from the deck: "discard it and flip one" instead of replacing
let busy = false;
let modal: 'scores' | 'hole' | 'menu' | null = null;
let error = '';
let room: VideoRoom | null = null; // live video, created once we know who you are

const liveQuery = () => (creds ? `?playerId=${creds.playerId}&secret=${creds.secret}` : '');

async function ensureRoom() {
  if (room || !creds) return room;
  const { VideoRoom } = await import('./video.ts'); // loaded only when someone turns video on
  room = new VideoRoom(creds.playerId, () => api(`/api/games/${gameId}/live${liveQuery()}`));
  room.onChange = render;
  return room;
}

function videoBar() {
  if (!creds) return '';
  if (!room || !room.joined) return `<div class="vidbar"><button class="secondary" id="vjoin" ${room?.joining ? 'disabled' : ''}>${room?.joining ? 'Starting camera…' : '🎥 Join video chat'}</button>
    ${room?.error ? `<div class="err">${esc(room.error)}</div>` : ''}</div>`;
  return `<div class="vidbar">
    <button class="secondary" id="vmic">${room.micOn ? '🎙️ Mute' : '🔇 Unmute'}</button>
    <button class="secondary" id="vcam">${room.camOn ? '📷 Camera off' : '📷 Camera on'}</button>
    <button class="secondary" id="vleave">Leave video</button>
    ${room.error ? `<div class="err">${esc(room.error)}</div>` : ''}</div>`;
}

function mountScene() {
  const slot = app.querySelector<HTMLElement>('#scene-slot');
  if (!slot || !view) return;
  renderScene(slot, view, creds?.playerId ?? null, room);
  room?.setPlayers(view.players.map((p) => p.id));
  app.querySelector('#vjoin')?.addEventListener('click', async () => { (await ensureRoom())?.join(); });
  app.querySelector('#vmic')?.addEventListener('click', () => room?.toggleMic());
  app.querySelector('#vcam')?.addEventListener('click', () => room?.toggleCam());
  app.querySelector('#vleave')?.addEventListener('click', () => room?.leave());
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
  const t = document.createElement('div');
  t.className = 'toast';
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
  if (prev && v.lastHole && v.lastHole.hole > seenHole() && prev.hole !== v.hole) modal = 'hole';
  const myTurn = isMyTurn();
  document.title = myTurn ? '⛳ Your turn · Play Nine' : 'Play Nine';
  if (myTurn && prev && !wasMyTurn(prev) && navigator.vibrate) navigator.vibrate(60);
  render();
}

async function refresh() {
  if (!gameId) return;
  const q = creds ? `?playerId=${creds.playerId}&secret=${creds.secret}` : '';
  try { accept(await api(`/api/games/${gameId}/state${q}`)); } catch (e: any) { error = e.message; render(); }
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
      return;
    } catch (e) {
      console.warn('Caprid unavailable, falling back to SSE', e);
    }
  }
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

const me = () => view?.players.find((p) => p.id === creds?.playerId);
const isMyTurn = () => !!(view && creds && view.waitingOn.includes(creds.playerId));
const wasMyTurn = (v: PublicGame) => !!(creds && v.waitingOn.includes(creds.playerId));

function onMyCard(i: number) {
  const v = view!, p = me()!;
  if (!isMyTurn() || busy) return;
  if (v.phase === 'teeoff') { if (!p.grid[i].up) move({ t: 'flip', idx: i }); return; }
  if (!v.drawn) return toast('Draw from the deck or the discard pile first');
  if (tossMode) { if (!p.grid[i].up) move({ t: 'discardFlip', idx: i }); else toast('Pick a face-down card to flip'); return; }
  move({ t: 'swap', idx: i });
}

// ---------- rendering ----------
function cardColor(v: number) {
  if (v === -5) return '#a16207';
  if (v === 0) return '#15803d';
  if (v <= 4) return '#1d4ed8';
  if (v <= 8) return '#7c3aed';
  return '#b91c1c';
}

function cardHtml(s: PublicSlot | { v: number; up: true } | null, opts: { tap?: boolean; paired?: boolean; data?: string } = {}) {
  const cls = ['card'];
  if (!s) cls.push('empty'); else cls.push(s.up ? 'up' : 'down');
  if (s?.up && s.v === -5) cls.push('hio');
  if (opts.tap) cls.push('tap');
  if (opts.paired) cls.push('paired');
  const style = s?.up && s.v !== null ? `style="--c:${cardColor(s.v)}"` : '';
  const face = s?.up && s.v !== null ? (s.v === -5 ? '-5<span class="corner">⛳</span>' : s.v) : '';
  return `<button class="${cls.join(' ')}" ${style} ${opts.data ?? ''} ${opts.tap ? '' : 'tabindex="-1"'}>${face}</button>`;
}

function pairedSet(grid: PublicSlot[]) {
  const set = new Set<number>();
  for (let c = 0; c < 4; c++) if (grid[c]?.up && grid[c + 4]?.up && grid[c].v === grid[c + 4].v) { set.add(c); set.add(c + 4); }
  return set;
}

function home() {
  const name = savedName();
  app.innerHTML = `
    <h1>Play <span>Nine</span></h1>
    <p class="sub">The card game of golf, for the whole family, one turn at a time.</p>
    ${error ? `<div class="err">${esc(error)}</div>` : ''}
    <div class="panel">
      <h2>Start a new game</h2>
      <label>Your name</label><input id="name" type="text" maxlength="20" value="${esc(name)}" autocomplete="given-name">
      <label>Email for "your turn" alerts (optional)</label><input id="email" type="email" autocomplete="email">
      <label>Holes</label>
      <select id="holes"><option value="9" selected>9 holes (full game)</option><option value="6">6 holes</option><option value="3">3 holes (quick)</option></select>
      <div class="check"><input id="bonus" type="checkbox" checked><span>Bonus for matching pairs (-10 / -15 / -20)</span></div>
      <div class="check"><input id="pass" type="checkbox" checked><span>Can pass when only one card is face down</span></div>
      <button class="block" id="create">Create game</button>
    </div>
    <div class="panel">
      <h2>Join with a code</h2>
      <div class="row"><input id="code" type="text" maxlength="6" placeholder="ABC123" style="text-transform:uppercase"><button id="go" style="flex:0 0 auto">Go</button></div>
    </div>`;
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
    <h1>Play <span>Nine</span></h1>
    <p class="sub">You're invited to game <b>${esc(gameId)}</b> with ${esc(view!.players.map((p) => p.name).join(', '))}.</p>
    <div class="panel">
      <label>Your name</label><input id="name" type="text" maxlength="20" value="${esc(savedName())}">
      <label>Email for "your turn" alerts (optional)</label><input id="email" type="email" autocomplete="email">
      <button class="block" id="join">Join game</button>
    </div>`;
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

function lobby() {
  const v = view!;
  const host = creds?.playerId === v.hostId;
  app.innerHTML = `
    <h1>Play <span>Nine</span></h1>
    <div class="panel">
      <div class="muted" style="text-align:center">Game code</div>
      <div class="code">${esc(v.id)}</div>
      <button class="block secondary" id="share">Invite family (share link)</button>
    </div>
    <div id="scene-slot"></div>
    ${videoBar()}
    <div class="panel">
      <h2>Players (${v.players.length}/6)</h2>
      <ul class="players-list">${v.players.map((p) => `<li><span>${esc(p.name)}${p.id === creds?.playerId ? ' (you)' : ''}</span><span class="muted">${p.id === v.hostId ? 'host' : ''}</span></li>`).join('')}</ul>
      <p class="muted">${v.rules.holes} holes · pair bonus ${v.rules.pairBonus ? 'on' : 'off'} · pass on last card ${v.rules.passOnLastCard ? 'on' : 'off'}</p>
      ${host ? `<button class="block" id="start" ${v.players.length < 2 ? 'disabled' : ''}>${v.players.length < 2 ? 'Waiting for players…' : 'Tee off!'}</button>`
        : `<p class="muted">Waiting for ${esc(v.players.find((p) => p.id === v.hostId)?.name)} to start.</p>`}
    </div>`;
  app.querySelector('#share')!.addEventListener('click', shareLink);
  mountScene();
  app.querySelector('#start')?.addEventListener('click', async () => {
    try { accept(await api(`/api/games/${gameId}/start`, creds)); } catch (e: any) { toast(e.message); }
  });
}

function statusText(): { banner: string; wait: boolean } {
  const v = view!, p = me();
  const turnName = v.players[v.turn]?.name;
  if (v.phase === 'teeoff') {
    if (p && isMyTurn()) return { banner: `Tee off: flip ${2 - p.grid.filter((s) => s.up).length} card${p.grid.filter((s) => s.up).length === 1 ? '' : 's'}`, wait: false };
    const left = v.players.filter((x) => v.waitingOn.includes(x.id)).map((x) => x.name);
    return { banner: `Waiting for ${left.join(', ')} to tee off`, wait: true };
  }
  if (v.phase === 'gameover') return { banner: v.log.at(-1) ?? 'Game over', wait: false };
  const last = v.finalTurnsLeft !== null ? ` · last round!` : '';
  if (!isMyTurn()) return { banner: `${turnName}'s turn${last}`, wait: true };
  if (!v.drawn) return { banner: `Your turn${last}: draw from the deck or take the discard`, wait: false };
  if (v.drawn.from === 'discard') return { banner: 'Tap one of your cards to replace it', wait: false };
  return { banner: tossMode ? 'Tap a face-down card to flip it' : 'Tap a card to replace it, or toss this one', wait: false };
}

function board() {
  const v = view!, p = me();
  const my = isMyTurn();
  const others = v.players.filter((x) => x.id !== p?.id);
  const { banner, wait } = statusText();
  const canPass = p && v.rules.passOnLastCard && p.grid.filter((s) => !s.up).length === 1;

  const myTaps = (i: number) => {
    if (!p || !my || busy) return false;
    if (v.phase === 'teeoff') return !p.grid[i].up;
    if (!v.drawn) return false;
    return tossMode ? !p.grid[i].up : true;
  };

  const drawable = my && v.phase === 'play' && !v.drawn && !busy;
  const pm = p ? pairedSet(p.grid) : new Set<number>();

  app.innerHTML = `
    <div class="status">
      <b>Hole ${v.hole} of ${v.rules.holes}</b>
      <span class="row" style="flex:0 0 auto;gap:6px">
        <button class="secondary" id="scores" style="padding:6px 12px">Scores</button>
        <button class="secondary" id="menu" style="padding:6px 12px">⋯</button>
      </span>
    </div>
    <div class="banner ${wait ? 'wait' : ''}">${esc(banner)}</div>
    <div id="scene-slot"></div>
    ${videoBar()}

    <div class="table">
      <div class="pile">${v.deckCount > 0 || v.phase === 'play'
        ? `<div class="card down ${drawable ? 'tap' : ''}" id="deck" style="cursor:${drawable ? 'pointer' : 'default'}"></div>`
        : cardHtml(null)}Deck · ${v.deckCount}</div>
      <div class="pile">${v.discardTop !== null
        ? cardHtml({ v: v.discardTop, up: true }, { tap: drawable, data: 'id="discard"' })
        : cardHtml(null)}Discard</div>
      ${v.drawn ? `<div class="pile drawn">${cardHtml({ v: v.drawn.v, up: true })}${my ? 'You drew' : `${esc(v.players[v.turn].name)} drew`}</div>` : ''}
    </div>

    ${my && v.drawn?.from === 'deck' ? `<div class="actions">
      ${tossMode ? `<button class="secondary" id="untoss">Keep it instead</button>` : `<button class="secondary" id="toss">Toss it &amp; flip a card</button>`}
      ${canPass ? `<button class="secondary" id="pass">Toss &amp; pass</button>` : ''}
    </div>` : ''}

    ${p ? `<div class="player mine ${my ? 'active' : ''}">
      <header><b>${esc(p.name)} (you)</b><span class="score">showing ${p.showing} · total ${p.total}</span></header>
      <div class="grid">${p.grid.map((s, i) => cardHtml(s, { tap: myTaps(i), paired: pm.has(i), data: `data-i="${i}"` })).join('')}</div>
    </div>` : `<p class="muted">You're watching. (This game already started.)</p>`}

    <div class="theirs-wrap ${others.length === 1 ? 'one' : ''}">
      ${others.map((o) => {
        const active = v.phase === 'play' ? v.players[v.turn].id === o.id : v.waitingOn.includes(o.id);
        const op = pairedSet(o.grid);
        return `<div class="player theirs ${active ? 'active' : ''}">
          <header><b>${esc(o.name)}${v.wentOut === o.id ? ' ⛳' : ''}</b><span class="score">${o.showing} · ${o.total}</span></header>
          <div class="grid">${o.grid.map((s, i) => cardHtml(s, { paired: op.has(i) })).join('')}</div>
        </div>`;
      }).join('')}
    </div>

    <div class="panel log">${v.log.slice(-6).reverse().map((l) => `<div>${esc(l)}</div>`).join('')}</div>
    ${v.phase === 'gameover' ? gameOver() : ''}
    ${modalHtml()}`;

  app.querySelectorAll<HTMLElement>('.mine [data-i]').forEach((el) => el.addEventListener('click', () => onMyCard(Number(el.dataset.i))));
  app.querySelector('#deck')?.addEventListener('click', () => drawable && move({ t: 'draw', from: 'deck' }));
  app.querySelector('#discard')?.addEventListener('click', () => drawable && move({ t: 'draw', from: 'discard' }));
  app.querySelector('#toss')?.addEventListener('click', () => { tossMode = true; render(); });
  app.querySelector('#untoss')?.addEventListener('click', () => { tossMode = false; render(); });
  app.querySelector('#pass')?.addEventListener('click', () => move({ t: 'discardFlip' }));
  app.querySelector('#scores')!.addEventListener('click', () => { modal = 'scores'; render(); });
  app.querySelector('#menu')!.addEventListener('click', () => { modal = 'menu'; render(); });
  app.querySelector('#again')?.addEventListener('click', async () => {
    try { accept(await api(`/api/games/${gameId}/start`, creds)); } catch (e: any) { toast(e.message); }
  });
  bindModal();
  mountScene();
}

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

function gameOver() {
  const host = creds?.playerId === view!.hostId;
  return `<div class="panel"><h2>🏆 Final scores</h2>${scoreTable()}
    ${host ? `<button class="block" id="again">Play again</button>` : `<p class="muted">The host can start a rematch.</p>`}</div>`;
}

function modalHtml() {
  if (!modal || !view) return '';
  if (modal === 'scores') return `<div class="modal-bg" id="bg"><div class="modal"><h2>Scorecard</h2>${scoreTable()}<button class="block" id="close">Close</button></div></div>`;
  if (modal === 'hole' && view.lastHole) {
    const h = view.lastHole;
    return `<div class="modal-bg" id="bg"><div class="modal"><h2>Hole ${h.hole} results</h2>
      ${view.players.map((p, i) => `<div class="player theirs"><header><b>${esc(p.name)}${h.wentOut === p.id ? ' ⛳ went out' : ''}</b><span class="score">${h.scores[i] ?? ''}</span></header>
        <div class="grid">${(h.grids[i] ?? []).map((c) => cardHtml({ v: c, up: true })).join('')}</div></div>`).join('')}
      <button class="block" id="close">On to hole ${view.hole}</button></div></div>`;
  }
  if (modal === 'menu') {
    const personal = creds ? `${location.origin}/g/${gameId}#k=${creds.playerId}.${creds.secret}` : '';
    return `<div class="modal-bg" id="bg"><div class="modal">
      <h2>Game ${esc(view.id)}</h2>
      <button class="block secondary" id="share">Share game link</button>
      ${creds ? `<label>Email for "your turn" alerts</label>
        <div class="row"><input id="email" type="email" placeholder="you@example.com"><button id="saveEmail" style="flex:0 0 auto">Save</button></div>
        <label>Your personal link (open it on another device to play as you; don't share it)</label>
        <button class="block secondary" id="copyMe">Copy my personal link</button>` : ''}
      <p class="muted">${view.rules.holes} holes · pair bonus ${view.rules.pairBonus ? 'on' : 'off'} · pass on last card ${view.rules.passOnLastCard ? 'on' : 'off'}</p>
      <button class="block" id="close">Close</button>
      <input type="hidden" id="personal" value="${esc(personal)}">
    </div></div>`;
  }
  return '';
}

function bindModal() {
  const close = () => { if (modal === 'hole' && view?.lastHole) markSeenHole(view.lastHole.hole); modal = null; render(); };
  app.querySelector('#close')?.addEventListener('click', close);
  app.querySelector('#bg')?.addEventListener('click', (e) => { if ((e.target as HTMLElement).id === 'bg') close(); });
  app.querySelector('.modal #share')?.addEventListener('click', shareLink);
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

function render() {
  if (!gameId) return home();
  if (!view) { app.innerHTML = error ? `<h1>Play <span>Nine</span></h1><div class="err">${esc(error)}</div><button class="block" onclick="location.href='/'">Home</button>` : '<p class="muted" style="text-align:center;margin-top:40vh">Shuffling…</p>'; return; }
  if (view.phase === 'lobby') return creds ? lobby() : joinForm();
  board();
}

// ---------- boot ----------
async function boot() {
  const m = location.pathname.match(/^\/g\/([A-Za-z0-9]{6})/);
  if (!m) return render();
  gameId = m[1].toUpperCase();
  const k = location.hash.match(/k=([0-9a-f]+)\.([0-9a-f]+)/);
  if (k) { saveCreds(gameId, { playerId: k[1], secret: k[2] }); history.replaceState(null, '', `/g/${gameId}`); }
  creds = loadCreds(gameId);
  render();
  await refresh();
  if (view && view.lastHole && view.lastHole.hole > seenHole() && view.phase !== 'lobby') modal = 'hole', render();
  goLive(gameId).catch((e) => console.warn('live updates unavailable', e));
  // Phones suspend background tabs: catch up whenever the game comes back on screen.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
  // Free hosts sleep after ~15 idle minutes and forget the game. While someone has it open, check in every 5.
  setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, 5 * 60_000);
}
boot();
