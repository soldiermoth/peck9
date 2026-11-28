// The "clubhouse green": everyone's golf cart parked in a circle, with their live video in the cart.
// Whoever's turn it is drives into the middle. The DOM nodes persist across renders, so the CSS
// transitions animate the drive, and video canvases never get torn down.

import type { PublicGame } from '../rules.ts';
import type { VideoRoom } from './video.ts';

const COLORS = ['#ef4444', '#3b82f6', '#f59e0b', '#a855f7', '#14b8a6', '#ec4899'];

const CART_SVG = (color: string) => `
<svg viewBox="0 0 120 112" class="cart-svg" aria-hidden="true">
  <ellipse cx="60" cy="106" rx="54" ry="5" fill="rgba(0,0,0,0.25)"/>
  <rect x="8" y="3" width="104" height="13" rx="6" fill="${color}"/>
  <rect x="8" y="3" width="104" height="5" rx="3" fill="rgba(255,255,255,0.35)"/>
  <rect x="15" y="14" width="6" height="50" rx="2" fill="#e5e7eb"/>
  <rect x="99" y="14" width="6" height="50" rx="2" fill="#e5e7eb"/>
  <rect x="21" y="15" width="78" height="48" rx="4" fill="#0b1220"/>
  <rect x="4" y="60" width="112" height="30" rx="11" fill="${color}"/>
  <rect x="4" y="60" width="112" height="9" rx="5" fill="rgba(255,255,255,0.25)"/>
  <rect x="26" y="72" width="68" height="13" rx="4" fill="rgba(255,255,255,0.92)"/>
  <rect x="1" y="84" width="118" height="7" rx="3.5" fill="#374151"/>
  <circle cx="8" cy="74" r="3.5" fill="#fef08a"/><circle cx="112" cy="74" r="3.5" fill="#fef08a"/>
  <g class="wheel" style="transform-origin:28px 94px"><circle cx="28" cy="94" r="12" fill="#111827"/><circle cx="28" cy="94" r="5" fill="#9ca3af"/><rect x="27" y="83" width="2" height="22" fill="#4b5563"/></g>
  <g class="wheel" style="transform-origin:92px 94px"><circle cx="92" cy="94" r="12" fill="#111827"/><circle cx="92" cy="94" r="5" fill="#9ca3af"/><rect x="91" y="83" width="2" height="22" fill="#4b5563"/></g>
</svg>`;

interface CartEl { root: HTMLElement; window: HTMLElement; avatar: HTMLElement; plate: HTMLElement; badge: HTMLElement; pos: string }

let scene: HTMLElement | null = null;
const carts = new Map<string, CartEl>();

function ensureScene() {
  if (scene) return scene;
  scene = document.createElement('div');
  scene.className = 'scene';
  scene.innerHTML = `<div class="green"><div class="pin">⛳</div></div>`;
  return scene;
}

function cartFor(id: string, idx: number): CartEl {
  let c = carts.get(id);
  if (c) return c;
  const root = document.createElement('div');
  root.className = 'cart';
  root.innerHTML = `${CART_SVG(COLORS[idx % COLORS.length])}
    <div class="window"><div class="avatar"></div></div>
    <div class="plate"></div><div class="badge"></div>`;
  c = {
    root, window: root.querySelector('.window')!, avatar: root.querySelector('.avatar')!,
    plate: root.querySelector('.plate')!, badge: root.querySelector('.badge')!, pos: '',
  };
  c.avatar.style.background = COLORS[idx % COLORS.length];
  carts.set(id, c);
  ensureScene().appendChild(root);
  return c;
}

/** Who sits in the middle: the player whose turn it is (nobody during tee-off, when everyone acts at once). */
export function centerPlayer(v: PublicGame): string | null {
  return v.phase === 'play' ? v.players[v.turn]?.id ?? null : null;
}

export function renderScene(slot: HTMLElement, v: PublicGame, me: string | null, room: VideoRoom | null) {
  const el = ensureScene();
  slot.replaceWith(el); // re-attach the same node: transitions and video keep running

  const n = v.players.length;
  const center = centerPlayer(v);
  el.classList.toggle('has-center', !!center);
  el.classList.toggle('many', n >= 5);

  v.players.forEach((p, i) => {
    const c = cartFor(p.id, i);
    // Fixed home spot on the ring, by seat order, starting at the top.
    const angle = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    const atCenter = p.id === center;
    const x = atCenter ? 50 : 50 + 33 * Math.cos(angle);
    const y = atCenter ? 50 : 50 + 33 * Math.sin(angle);
    const pos = `${x.toFixed(2)},${y.toFixed(2)}`;
    if (c.pos && c.pos !== pos) { // it's moving: spin the wheels for the length of the drive
      c.root.classList.add('driving');
      setTimeout(() => c.root.classList.remove('driving'), 1300);
    }
    c.pos = pos;
    c.root.style.left = `${x}%`;
    c.root.style.top = `${y}%`;
    c.root.classList.toggle('center', atCenter);
    c.root.classList.toggle('me', p.id === me);
    c.root.classList.toggle('waiting', v.waitingOn.includes(p.id));
    c.root.classList.toggle('out', v.wentOut === p.id);

    c.plate.textContent = p.name;
    c.badge.textContent = v.phase === 'lobby' ? '' : String(p.total + (v.phase === 'gameover' ? 0 : p.showing));
    c.badge.title = 'Total so far, plus what is showing this hole';
    c.avatar.textContent = p.name.slice(0, 1).toUpperCase();

    const live = !!room && (p.id === me ? room.joined && room.camOn : room.isLive(p.id));
    if (room && (room.joined || p.id !== me)) {
      const canvas = room.canvasFor(p.id);
      if (canvas.parentElement !== c.window) c.window.appendChild(canvas);
      canvas.style.visibility = live ? 'visible' : 'hidden';
    }
    c.avatar.style.visibility = live ? 'hidden' : 'visible';
    c.root.classList.toggle('muted', !!room && p.id === me && room.joined && !room.micOn);
  });

  // Players who left the lobby (or a fresh game) no longer have carts.
  for (const [id, c] of carts) if (!v.players.some((p) => p.id === id)) { c.root.remove(); carts.delete(id); }
}
