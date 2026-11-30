// Internal /styleguide route: every B2 piece in each state, plus a live turf stage you can drive around.

import type { PublicGame } from '../rules.ts';
import { miniCart, renderScene, SCENE_SLOT, type StageMode } from './scene.ts';
import { card, feltMat, iconButton, pill, scorecardStrip } from './ui.ts';

const NAMES = ['Grandma', 'Dad', 'Aunt Jo', 'Kiddo', 'Uncle Ray', 'Mom'];

function fakeGame(n: number, turn: number, phase: PublicGame['phase']): PublicGame {
  return {
    id: 'STYLE1', version: 1, hostId: 'p0', phase, hole: 3, turn,
    rules: { pairBonus: true, passOnLastCard: true, holes: 9 },
    players: NAMES.slice(0, n).map((name, i) => ({
      id: `p${i}`, name, scores: [4, 6], total: 10 + i * 3, showing: i + 2,
      grid: Array.from({ length: 8 }, (_, j) => (j % 3 === 0 ? { v: (i + j) % 13, up: true } : { v: null, up: false })),
    })),
    deckCount: 61, discardTop: 6, drawn: null, wentOut: null, finalTurnsLeft: null,
    waitingOn: phase === 'teeoff' ? ['p0', 'p1'] : [`p${turn}`], lastHole: null, lastAction: null, log: [],
  };
}

export function renderStyleguide(app: HTMLElement) {
  let n = 4, mode: StageMode = 'watching', active = 1;
  const values = [-5, 0, 3, 6, 9, 12];
  app.innerHTML = `<div class="sg stack">
    <div class="logo" style="font-size:26px">Play <span>Nine</span> · styleguide</div>

    <h2>Card · face, back, sizes</h2>
    <div class="row">${values.map((v) => card(v, { w: 54 })).join('')}${card(null, { w: 54 })}${card('empty', { w: 54 })}</div>
    <div class="row">${[20, 34, 44, 56, 72, 88].map((w) => `<div>${card(7, { w })}<div class="cap">${w}px</div></div>`).join('')}</div>
    <h2>Card · tap ring, pair ring, tilted, flip</h2>
    <div class="row">
      <div>${card(null, { w: 64, ring: 'tap', button: true })}<div class="cap">tap</div></div>
      <div>${card(5, { w: 64, ring: 'tap', button: true })}<div class="cap">tap</div></div>
      <div>${card(4, { w: 64, ring: 'pair' })}<div class="cap">pair</div></div>
      <div>${card(3, { w: 64, tilt: -5, ring: 'tap' })}<div class="cap">drawn</div></div>
      <div id="flipdemo">${card(8, { w: 64, flip: true })}</div>
      ${pill('Flip again', { id: 'reflip', small: true })}
    </div>

    <h2>PillButton · IconButton</h2>
    <div class="row">${pill('Tee off', { primary: true })}${pill('Turn on my camera')}${pill('Toss it, flip one', { small: true })}${pill('Disabled', { disabled: true })}</div>
    <div class="row">${iconButton('mic', 'Mute')}${iconButton('micOff', 'Unmute')}${iconButton('cam', 'Camera')}${iconButton('camOff', 'Camera off')}${iconButton('more', 'Menu')}${iconButton('mic', 'On', { on: true })}</div>

    <h2>ScorecardStrip</h2>
    ${scorecardStrip({ title: 'Dad took the 6 from the discard', detail: 'Deciding where it goes', card: 6 })}
    ${scorecardStrip({ title: 'Tee off: flip one more card', detail: 'Still flipping: Grandma, Dad' })}
    ${scorecardStrip({ title: 'Kiddo tossed the 12', detail: 'Flipped a Hole-in-One', card: -5 })}

    <h2>FeltMat</h2>
    ${feltMat('<span>Dad\'s cards</span><span>showing <b class="num">7</b></span>', `<div class="grid4">${[6, null, -5, null, 6, 11, null, null].map((v, i) => card(v, { w: 54, ring: i === 0 || i === 4 ? 'pair' : null })).join('')}</div>`)}

    <h2>TurfStage · carts</h2>
    <div class="row">
      <label class="f">Mode<select id="mode">${['lobby', 'teeoff', 'watching', 'yourturn'].map((m) => `<option ${m === mode ? 'selected' : ''}>${m}</option>`).join('')}</select></label>
      <label class="f">Players<select id="n">${[1, 2, 3, 4, 5, 6].map((k) => `<option ${k === n ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
      ${pill('Next turn', { id: 'nextTurn' })}
    </div>
    ${SCENE_SLOT}
    <h2>Mini carts (results rows)</h2>
    <div class="row" id="minis"></div>
  </div>`;

  const draw = () => {
    active %= n;
    const phase = mode === 'lobby' ? 'lobby' : mode === 'teeoff' ? 'teeoff' : 'play';
    const v = fakeGame(n, active, phase);
    const center = mode === 'watching' || mode === 'yourturn' ? `p${active}` : null;
    const slot = app.querySelector<HTMLElement>('#scene-slot') ?? (() => {
      const s = document.createElement('div'); s.id = 'scene-slot';
      app.querySelector('.turf')!.replaceWith(s); return s;
    })();
    renderScene(slot, v, 'p0', null, { mode, center, glow: mode === 'teeoff' ? ['p0', 'p1'] : center ? [center] : [] });
    const minis = app.querySelector('#minis')!;
    minis.replaceChildren(...v.players.map((p) => miniCart(v, p.id, 'p0', null, 70)));
  };
  draw();
  app.querySelector('#mode')!.addEventListener('change', (e) => { mode = (e.target as HTMLSelectElement).value as StageMode; draw(); });
  app.querySelector('#n')!.addEventListener('change', (e) => { n = Number((e.target as HTMLSelectElement).value); draw(); });
  app.querySelector('#nextTurn')!.addEventListener('click', () => { active = (active + 1) % n; draw(); });
  app.querySelector('#reflip')!.addEventListener('click', () => { app.querySelector('#flipdemo')!.innerHTML = card(8, { w: 64, flip: true }); });
}
