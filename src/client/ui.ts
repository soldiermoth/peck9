// B2 design pieces as small HTML-string builders, styled by the CSS in public/index.html.
// Card, FeltMat, ScorecardStrip, PillButton, IconButton. (TurfStage + carts live in scene.ts.)

import type { Card } from '../rules.ts';
import type { StripText } from '../playbyplay.ts';

export const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function inkFor(v: number) {
  if (v < 0) return '#7a5a08';
  if (v === 0) return '#1f6b2a';
  if (v <= 4) return '#1d4a9e';
  if (v <= 8) return '#5b2f9e';
  return '#a32b1c';
}

export interface CardOpts {
  /** Width in px; height is 1.4x. */
  w?: number;
  ring?: 'tap' | 'pair' | null;
  /** Play the 3D flip (face down -> face up) once. */
  flip?: boolean;
  /** Extra attributes, e.g. data-i="3" or id="deck". */
  attrs?: string;
  /** Interactive (a real button). Otherwise it's inert. */
  button?: boolean;
  label?: string;
  tilt?: number;
  /** Size by the container instead of a fixed width (grids). */
  fluid?: boolean;
}

/** A playing card. `v === null` is face down; `'empty'` is an empty pile slot. */
export function card(v: Card | null | 'empty', o: CardOpts = {}) {
  const w = o.w ?? 72;
  const cls = ['pc'];
  if (v === 'empty') cls.push('empty');
  else if (v === null) cls.push('down');
  else cls.push('up');
  if (v === -5) cls.push('hio');
  if (o.ring) cls.push(`ring-${o.ring}`);
  if (o.flip && v !== null && v !== 'empty') cls.push('flip');
  if (o.fluid) cls.push('fluid');
  const style = [
    o.fluid ? '' : `--w:${w}px`,
    typeof v === 'number' ? `--ink:${inkFor(v)}` : '',
    o.tilt ? `--tilt:${o.tilt}deg` : '',
  ].filter(Boolean).join(';');
  const label = o.label ?? (v === 'empty' ? 'Empty' : v === null ? 'Face-down card' : `Card ${v}`);
  const front = typeof v === 'number'
    ? `<span class="face front"><span class="num">${v}</span><span class="idx">${v}</span></span>` : '';
  const back = v === 'empty' ? '' : `<span class="face back"><span class="mark">9</span></span>`;
  const tag = o.button ? 'button' : 'div';
  const a11y = o.button ? `aria-label="${esc(label)}"` : `role="img" aria-label="${esc(label)}"`;
  return `<${tag} class="${cls.join(' ')}" style="${style}" ${a11y} ${o.attrs ?? ''}><span class="inner">${front}${back}</span></${tag}>`;
}

/** The felt mat that cards sit on. `cols` 4 makes the usual 2x4 grid. */
export function feltMat(title: string, body: string, extra = '') {
  return `<section class="felt ${extra}">${title ? `<div class="felt-title">${title}</div>` : ''}${body}</section>`;
}

/** The cream play-by-play strip, with a small card thumbnail when there's a card to show. */
export function scorecardStrip(t: StripText | { title: string; detail?: string; card?: Card | null }, extra = '') {
  const thumb = t.card !== undefined && t.card !== null ? card(t.card, { w: 34 }) : '';
  return `<div class="strip ${extra}" role="status">${thumb}<div class="strip-text"><div class="strip-title">${esc(t.title)}</div>${t.detail ? `<div class="strip-detail">${esc(t.detail)}</div>` : ''}</div></div>`;
}

export function pill(label: string, o: { id?: string; primary?: boolean; block?: boolean; disabled?: boolean; small?: boolean; attrs?: string } = {}) {
  const cls = ['pill', o.primary ? 'primary' : 'secondary', o.block ? 'block' : '', o.small ? 'small' : ''].filter(Boolean).join(' ');
  return `<button class="${cls}" ${o.id ? `id="${o.id}"` : ''} ${o.disabled ? 'disabled' : ''} ${o.attrs ?? ''}>${label}</button>`;
}

export const ICONS = {
  mic: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  micOff: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5a3 3 0 0 1 6 0v6M5 11a7 7 0 0 0 11 5.7M12 18v3M4 4l16 16" fill="none" stroke="#f87171" stroke-width="2.4" stroke-linecap="round"/></svg>',
  cam: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="13" height="12" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M16 10.5l5-3v9l-5-3z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>',
  camOff: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="13" height="12" rx="2.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M16 10.5l5-3v9l-5-3z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M3 3l18 18" stroke="#f87171" stroke-width="2.4" stroke-linecap="round"/></svg>',
  more: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="2" fill="currentColor"/><circle cx="12" cy="12" r="2" fill="currentColor"/><circle cx="19" cy="12" r="2" fill="currentColor"/></svg>',
};

export function iconButton(icon: keyof typeof ICONS, label: string, o: { id?: string; on?: boolean; disabled?: boolean } = {}) {
  return `<button class="icon-btn ${o.on ? 'on' : ''}" ${o.id ? `id="${o.id}"` : ''} aria-label="${esc(label)}" title="${esc(label)}" ${o.disabled ? 'disabled' : ''}>${ICONS[icon]}</button>`;
}

/** Column pairs (both face up, same value) get the pair ring. */
export function pairedSet(grid: { v: Card | null; up: boolean }[]) {
  const set = new Set<number>();
  for (let c = 0; c < 4; c++) if (grid[c]?.up && grid[c + 4]?.up && grid[c].v === grid[c + 4].v) { set.add(c); set.add(c + 4); }
  return set;
}

/** Remembers what each card looked like, so a card that just turned face up (or changed) flips once. */
export class FlipTracker {
  private seen = new Map<string, string>();
  /** Returns true when the card at `key` changed to face-up `v` since the last call. */
  check(key: string, v: Card | null) {
    const now = v === null ? 'down' : String(v);
    const before = this.seen.get(key);
    this.seen.set(key, now);
    return before !== undefined && before !== now && v !== null;
  }
}
