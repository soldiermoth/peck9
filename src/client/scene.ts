// The turf stage (B2): everyone's realistic golf cart parked on an ellipse around the putting green,
// with their live video behind the windshield. Whoever's turn it is drives to the middle and grows.
// The stage and cart DOM nodes persist across renders, so CSS transitions animate each drive and the
// video canvases are never torn down.

import type { PublicGame } from '../rules.ts';
import type { VideoRoom } from './video.ts';
import { ICONS } from './ui.ts';

/** Cart paint by seat (tokens.json playerColors). Seats 5 and 6 are proposals. */
export const SEAT_COLORS = ['#b4232a', '#1e5aa8', '#6b3fa0', '#c98a12', '#1f7a6d', '#3f4a55'];
/** Windshield color when someone's camera is off. */
export const SEAT_TONES = ['#4a3b32', '#2b4060', '#3d3550', '#5a4a2a', '#2f4a3d', '#4a3346'];

export type StageMode = 'lobby' | 'teeoff' | 'watching' | 'yourturn';

/** Shared gradients, defined once per page (cart SVGs reference them by id). */
export const CART_DEFS = `<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false"><defs>
  <radialGradient id="crShadow" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="rgba(0,0,0,0.55)"/><stop offset="100%" stop-color="rgba(0,0,0,0)"/></radialGradient>
  <radialGradient id="crGlow" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="rgba(253,230,138,0.75)"/><stop offset="100%" stop-color="rgba(253,230,138,0)"/></radialGradient>
  <linearGradient id="crRoof" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#ffffff"/><stop offset="55%" stop-color="#e9e8e2"/><stop offset="100%" stop-color="#b9b7ad"/></linearGradient>
  <linearGradient id="crChrome" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#6b737b"/><stop offset="45%" stop-color="#f4f6f8"/><stop offset="100%" stop-color="#7d858d"/></linearGradient>
  <linearGradient id="crGloss" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="rgba(255,255,255,0.55)"/><stop offset="30%" stop-color="rgba(255,255,255,0.08)"/><stop offset="70%" stop-color="rgba(0,0,0,0.05)"/><stop offset="100%" stop-color="rgba(0,0,0,0.35)"/></linearGradient>
  <linearGradient id="crTire" x1="0" y1="0" x2="1" y2="0"><stop offset="0%" stop-color="#0b0c0e"/><stop offset="50%" stop-color="#2a2d31"/><stop offset="100%" stop-color="#0b0c0e"/></linearGradient>
  <radialGradient id="crLamp" cx="40%" cy="35%" r="65%"><stop offset="0%" stop-color="#ffffff"/><stop offset="45%" stop-color="#fef3c7"/><stop offset="100%" stop-color="#a16207"/></radialGradient>
</defs></svg>`;

/** docs/design/assets/cart.svg, with the paint color filled in. */
export const cartSvg = (color: string) => `<svg viewBox="0 0 160 140" class="cart-svg" aria-hidden="true">
  <ellipse class="glow" cx="80" cy="134" rx="90" ry="12" fill="url(#crGlow)"/>
  <ellipse cx="80" cy="133" rx="74" ry="8" fill="url(#crShadow)"/>
  <rect class="tire" x="18" y="110" width="30" height="22" rx="6" fill="url(#crTire)"/>
  <rect class="tire" x="112" y="110" width="30" height="22" rx="6" fill="url(#crTire)"/>
  <rect x="20" y="16" width="6" height="70" rx="2" fill="url(#crChrome)"/>
  <rect x="134" y="16" width="6" height="70" rx="2" fill="url(#crChrome)"/>
  <rect x="25" y="19" width="110" height="65" rx="7" fill="#0a0d0c"/>
  <path d="M14 18 Q14 4 30 4 H130 Q146 4 146 18 Q146 22 140 22 H20 Q14 22 14 18 Z" fill="url(#crRoof)"/>
  <path d="M18 21 H142" stroke="rgba(0,0,0,0.25)" stroke-width="1.2"/>
  <rect x="6" y="80" width="148" height="34" rx="14" fill="${color}"/>
  <rect x="6" y="80" width="148" height="34" rx="14" fill="url(#crGloss)"/>
  <path d="M18 83 H142" stroke="rgba(255,255,255,0.7)" stroke-width="1.2" stroke-linecap="round"/>
  <circle cx="21" cy="96" r="6.5" fill="url(#crLamp)"/><circle cx="139" cy="96" r="6.5" fill="url(#crLamp)"/>
  <circle cx="21" cy="96" r="6.5" fill="none" stroke="rgba(0,0,0,0.35)" stroke-width="0.8"/>
  <circle cx="139" cy="96" r="6.5" fill="none" stroke="rgba(0,0,0,0.35)" stroke-width="0.8"/>
  <rect x="50" y="91" width="60" height="15" rx="4" fill="#f7f6f0" stroke="rgba(0,0,0,0.25)" stroke-width="0.8"/>
  <rect x="2" y="108" width="156" height="9" rx="4.5" fill="#1c1f22"/>
  <path d="M8 109.6 H152" stroke="rgba(255,255,255,0.22)" stroke-width="1" stroke-linecap="round"/>
</svg>`;

const FLAG = `<svg viewBox="0 0 60 90" class="flag" aria-hidden="true"><ellipse cx="14" cy="84" rx="9" ry="3.2" fill="#0d1a10"/><ellipse cx="20" cy="86" rx="16" ry="3" fill="rgba(0,0,0,0.25)"/><rect x="12.5" y="8" width="3" height="76" rx="1.5" fill="#e8e8e2"/><path d="M15.5 9 C30 12 38 8 50 13 C40 17 30 15 15.5 26 Z" fill="#d6332a"/><path d="M15.5 9 C30 12 38 8 50 13" fill="none" stroke="rgba(255,255,255,0.35)" stroke-width="1"/></svg>`;

export interface CartEl {
  root: HTMLElement; shield: HTMLElement; avatar: HTMLElement; plate: HTMLElement; badge: HTMLElement; key: string;
}

/** Builds one cart. Used by the stage and by the mini carts in the results rows. */
export function buildCart(seat: number, name: string, extraClass = ''): CartEl {
  const root = document.createElement('div');
  root.className = `cart ${extraClass}`.trim();
  root.innerHTML = `<div class="cart-body">${cartSvg(SEAT_COLORS[seat % SEAT_COLORS.length])}
    <div class="shield"><div class="avatar" style="background:${SEAT_TONES[seat % SEAT_TONES.length]}"></div><div class="glass"></div><span class="mic-off">${ICONS.micOff}</span></div>
    <div class="plate"></div><div class="badge"></div></div>`;
  const c: CartEl = {
    root, shield: root.querySelector('.shield')!, avatar: root.querySelector('.avatar')!,
    plate: root.querySelector('.plate')!, badge: root.querySelector('.badge')!, key: '',
  };
  setPlate(c, name);
  c.avatar.textContent = name.slice(0, 1).toUpperCase();
  return c;
}

/** Name plate text, shrunk to fit longer names. */
function setPlate(c: CartEl, name: string) {
  c.plate.textContent = name;
  c.plate.style.setProperty('--chars', String(Math.max(5, name.length)));
}

/** Shows a player's live video (or their initial) in a cart, moving the persistent canvas there. */
export function fillCart(c: CartEl, playerId: string, me: string | null, room: VideoRoom | null) {
  const live = !!room && (playerId === me ? room.joined && room.camOn : room.isLive(playerId));
  if (room && (room.joined || playerId !== me)) {
    const canvas = room.canvasFor(playerId);
    if (canvas.parentElement !== c.shield) c.shield.insertBefore(canvas, c.shield.querySelector('.glass'));
    canvas.style.visibility = live ? 'visible' : 'hidden';
  }
  c.avatar.style.visibility = live ? 'hidden' : 'visible';
  c.root.classList.toggle('muted', !!room && playerId === me && room.joined && !room.micOn);
  c.root.setAttribute('aria-label', `${c.plate.textContent}${live ? ', on video' : ''}`);
}

// ---------- layout ----------

export interface Spot { x: number; y: number; w: number }

const ASPECT = 140 / 160;
const STAGE_H: Record<StageMode, number> = { lobby: 300, teeoff: 300, watching: 350, yourturn: 220 };

/**
 * Home spots by seat order on an ellipse (center 50%/52%, rx 36%, ry 34%, starting at the top).
 * The center player (if any) sits in the middle, as large as fits without touching anyone (up to `activeMax`).
 */
export function layoutCarts(n: number, W: number, H: number, mode: StageMode, center: number): Spot[] {
  const smallW = Math.min(mode === 'yourturn' ? 64 : n >= 5 ? 80 : 96, W * 0.27);
  const activeMax = mode === 'watching' ? 184 : mode === 'yourturn' ? 104 : smallW;
  const cx = W * 0.5, cy = H * 0.52;
  if (n === 1) return [{ x: cx, y: cy, w: smallW }];
  const pad = 4;
  const spots: Spot[] = [];
  for (let i = 0; i < n; i++) {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    const w = smallW, h = w * ASPECT;
    const x = clamp(cx + W * 0.36 * Math.cos(a), w / 2 + pad, W - w / 2 - pad);
    const y = clamp(cy + H * 0.34 * Math.sin(a), h / 2 + pad, H - h / 2 - pad);
    spots.push({ x, y, w });
  }
  if (center >= 0 && center < n) {
    const others = spots.filter((_, i) => i !== center);
    let w = activeMax;
    const fits = (w: number) => {
      const h = w * ASPECT;
      if (h > H - 2 * pad || w > W - 2 * pad) return false;
      return others.every((o) => {
        const oh = o.w * ASPECT;
        return Math.abs(o.x - cx) >= (o.w + w) / 2 + pad || Math.abs(o.y - cy) >= (oh + h) / 2 + pad;
      });
    };
    while (w > smallW && !fits(w)) w -= 2;
    spots[center] = { x: cx, y: cy, w };
  }
  return spots;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

// ---------- the stage ----------

let stage: HTMLElement | null = null;
const carts = new Map<string, CartEl>();
let last: { v: PublicGame; me: string | null; room: VideoRoom | null; opts: SceneOpts } | null = null;
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export interface SceneOpts {
  mode: StageMode;
  /** Who drives to the middle (null in the lobby and during tee-off). */
  center: string | null;
  /** Who gets the warm ground glow (the center player, or everyone still flipping at tee-off). */
  glow: string[];
}

function ensureStage() {
  if (stage) return stage;
  stage = document.createElement('div');
  stage.className = 'turf';
  stage.setAttribute('role', 'group');
  stage.setAttribute('aria-label', 'Golf carts');
  stage.innerHTML = `<div class="green"></div>${FLAG}`;
  new ResizeObserver(() => { if (last && stage?.isConnected) place(last.v, last.opts); }).observe(stage);
  return stage;
}

export function renderScene(slot: HTMLElement, v: PublicGame, me: string | null, room: VideoRoom | null, opts: SceneOpts) {
  const el = ensureStage();
  slot.replaceWith(el); // re-attach the same node: transitions and video keep running
  last = { v, me, room, opts };
  el.dataset.mode = opts.mode;
  el.style.height = `${STAGE_H[opts.mode]}px`;
  el.classList.toggle('has-center', !!opts.center);

  v.players.forEach((p, i) => {
    let c = carts.get(p.id);
    if (!c) { c = buildCart(i, p.name); carts.set(p.id, c); el.appendChild(c.root); }
    c.root.classList.toggle('active', p.id === opts.center);
    c.root.classList.toggle('glowing', opts.glow.includes(p.id));
    c.root.classList.toggle('me', p.id === me);
    c.root.classList.toggle('out', v.wentOut === p.id);
    setPlate(c, p.name);
    const score = v.phase === 'lobby' ? '' : String(p.total + (v.phase === 'gameover' ? 0 : p.showing));
    c.badge.textContent = score;
    c.badge.title = 'Total so far, plus what is showing this hole';
    fillCart(c, p.id, me, room);
  });
  for (const [id, c] of carts) if (!v.players.some((p) => p.id === id)) { c.root.remove(); carts.delete(id); }
  place(v, opts);
}

function place(v: PublicGame, opts: SceneOpts) {
  const el = stage!;
  const W = el.clientWidth || 358, H = STAGE_H[opts.mode];
  const center = v.players.findIndex((p) => p.id === opts.center);
  const spots = layoutCarts(v.players.length, W, H, opts.mode, center);
  v.players.forEach((p, i) => {
    const c = carts.get(p.id)!;
    const s = spots[i];
    const key = `${(s.x / W).toFixed(3)},${(s.y / H).toFixed(3)},${s.w.toFixed(0)}`;
    if (c.key && c.key !== key) {
      const cls = reducedMotion() ? 'jump' : 'driving';
      c.root.classList.remove('driving', 'jump');
      void c.root.offsetWidth; // restart the animation
      c.root.classList.add(cls);
      clearTimeout((c.root as any)._t);
      (c.root as any)._t = setTimeout(() => c.root.classList.remove(cls), 1250);
    }
    c.key = key;
    c.root.style.left = `${(100 * s.x / W).toFixed(2)}%`;
    c.root.style.top = `${(100 * s.y / H).toFixed(2)}%`;
    c.root.style.width = `${s.w}px`;
    c.root.style.zIndex = p.id === opts.center ? '3' : String(1 + Math.round(s.y / H));
  });
}

/** A small, standalone cart (results rows) that borrows the player's live video canvas. */
export function miniCart(v: PublicGame, playerId: string, me: string | null, room: VideoRoom | null, w = 70) {
  const seat = v.players.findIndex((p) => p.id === playerId);
  const p = v.players[seat];
  const c = buildCart(seat, p.name, 'mini');
  c.root.style.width = `${w}px`;
  fillCart(c, playerId, me, room);
  return c.root;
}

/** Placeholder markup for where the stage goes; renderScene swaps the real (persistent) stage in. */
export const SCENE_SLOT = '<div id="scene-slot"></div>';
