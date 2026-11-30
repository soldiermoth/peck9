# Play Nine Online: implementation handoff

**Goal:** a private, phone-first web version of the Play Nine card game for one family spread across the country. Play is turn by turn, with live video, and each person's video rides in a golf cart on a putting green.

**What's in this package**

| Path | What it is |
|---|---|
| repo root | The working app (v0.3): rules engine, dealer server, web client, Caprid live sync and video, Render deploy. See `README.md`. |
| `docs/design/source/*.dc.html` | Design canvas source. **`OptCartReal.dc.html` is the approved direction (B2)**. `Main`, `TeeOff`, `YourTurn`, `Watching` and `HoleDone` are the v1 storyboard that sets the **flow**; restyle them in B2. |
| `docs/design/assets/tokens.json` | Colors, type, card and turf materials, motion and player colors for B2. |
| `docs/design/assets/cart.svg` | The realistic cart, with the video, name-plate and badge positions documented inside. |
| Live canvas | https://claude.ai/artifact/ET5HGLf6zwnfbuJD3eBWz9: the source of truth if it differs from these files. |

---

## 0. Progress log (2026-11-29)

- **M0:** deployed at `https://play-nine-9osr.onrender.com` in Caprid mode. `scripts/live-probe.ts` confirmed that state reaches a Caprid subscriber about 200ms after each move. **Still to do on real phones:** video both ways, and iPhone Safari plus Android Chrome.
- **M1:** done. Tokens and fonts are in `public/index.html`, the components are in `src/client/ui.ts` (Card with face, back, tap ring, pair ring, tilt and 3D flip; FeltMat; ScorecardStrip; PillButton; IconButton), and `/styleguide` shows every piece plus a live stage you can drive.
- **M2:** done. `src/client/scene.ts` draws `cart.svg` with seat paint, a name plate, a score badge, the active glow, the video canvas behind glass, and a mic-off icon. Gradients are defined once per page. Carts use the ellipse layout; the active cart is as large as fits, and `scene.test.ts` checks for no overlap with 2–6 players at 358px and 343px. Drives take 1.2s, and reduced motion crossfades instead.
- **M3:** done. `lastAction` is on `Game` and `PublicGame`, with tests. `src/playbyplay.ts` builds the scorecard sentences, with tests. The Tee off, Your turn and Watching screens are built.
- **M4:** done. The Lobby and the Hole results / Final leaderboard (with mini carts that reuse the live video) replace the old lobby and modal. A local 4-player, 3-hole game ran lobby → tee off → turns → results → next hole → final → play again.
- `scripts/bots.ts` plays the seats listed in a file for local testing.
- **Known gaps:** only *your own* mute shows the mic-off icon, because remote mute state isn't sent anywhere. Long names are clipped on the smallest carts. Seats 5 and 6 still use the proposed colors.

## 1. Where things stood at handoff

The app already works end to end against a local/SSE fallback:

- **Rules** (`src/rules.ts`): the 108-card deck, tee-off, draw / swap / toss-and-flip, column pairs, the pair bonus, the final round, and 9 holes. 8 tests pass, including a full simulated game.
- **Dealer** (`src/server.ts`): holds the hidden cards, checks each move, and rejects stale moves using a version number. It also handles join and share links. Games live in memory; Upstash Redis storage is optional.
- **Live sync** (`src/caprid.ts`): the public game state is published as a Caprid document track. Browsers get read-only tokens, and players also get publish rights on their own camera path.
- **Video** (`src/client/video.ts`, `src/client/av/*`): camera and mic go to `<ns>/games/<id>/cams/<playerId>` (H.264 320×240 + Opus), and players watch everyone else.
- **Scene** (`src/client/scene.ts`): a cartoon cart ring with the active cart driving to the center. **The design changes in this handoff replace this.**

**Not yet verified:** a real Caprid relay (the build sandbox couldn't reach it) and a deploy to Render. Do these first (milestone 0).

---

## 2. The approved design: B2 "Realistic cart"

Reference artboard: `OptCartReal.dc.html` (Dad's turn). In short:

- **The surrounding interface is dark and modern:** Inter for text, Space Grotesk for numbers, a near-black green background and a single lime accent (`#b7f36b`). Buttons are raised pills with a subtle top highlight.
- **The objects are realistic (skeuomorphic):**
  - **Turf stage:** a 24px-radius panel with mowed stripes, a lighter putting green, a flag in the cup and an inner shadow.
  - **Carts:** glossy paint in the seat color, a white roof, chrome posts, rubber tires, headlights and a name plate. Live video sits behind the windshield with a glass reflection. The active cart is larger and has a warm ground glow under it.
  - **Cards:** paper gradient, embossed numbers and a corner index. The back is a dark green pattern with a gold "9", and cards sit on a felt mat.
  - **Play-by-play:** a cream "scorecard" strip ("Dad took the 6 from the discard").

### Screen-by-screen (the flow from the v1 storyboard, in B2 style)

| # | Screen | Layout (phone 390×844) |
|---|---|---|
| 1 | **Lobby** | Logo plus the game code. Turf stage with every cart parked; no active cart, flag in the middle. "4 players · 3 on video · 9 holes". Buttons: Turn on my camera (secondary), Tee off (primary, host only), and an Invite more family link. |
| 2 | **Tee off** | Turf stage; everyone still flipping gets the ground glow, and nobody drives in. A scorecard strip reads "Tee off: flip one more card" plus who you're waiting on. Your 8 cards sit on the felt mat, and face-down cards get the lime tap ring. |
| 3 | **Your turn** | A shorter turf stage (about 220px), with your cart in the center and larger. Deck / discard / "You drew" (tilted, with a tap ring) sit in a row. "Tap a card to swap in your 3" with a secondary "Toss it, flip one" button. Your cards are large on the felt mat. |
| 4 | **Watching** (someone else's turn) | Exactly `OptCartReal`: a tall stage (350px), their cart in the center at about 184px, a scorecard strip with their last action, **their** cards on the mat, and yours as a mini strip at the bottom. |
| 5 | **Hole results** | "Kiddo takes the hole". Leaderboard rows, lowest first: rank, a mini cart (about 70px, video still live), name, total, and the big hole score. The leader's row is lime. The winning hand is shown face up on the felt, with pairs ringed. Primary button: "On to hole 4". |

Shared behavior:
- **Cart positions:** each player has a fixed home spot by seat order on an ellipse inside the stage (center 50%/52%, rx 36%, ry 34%, starting at the top). The active player moves from their home spot to the center and grows. In tee-off, the lobby and results, nobody is in the center. Cart width is 96px when not active, 80px for 5–6 players, and about 184px when active (Watching) or about 104px (Your turn).
- **No camera:** the windshield shows the person's initial on their tone color. A muted mic shows a small red mic-off icon in the corner of the video.
- **Score badge** on each cart: the running total plus what's showing this hole.

---

## 3. Build plan

Each milestone can ship on its own. Rough sizes are for one developer.

### M0. Prove the plumbing (½ day)
1. Create the GitHub repo, push this repo, and deploy the Render Blueprint (`render.yaml`, free plan).
2. Create the Caprid namespace and signing key, and set `CAPRID_NAMESPACE` and `CAPRID_SIGNING_KEY`.
3. With 2 phones (one iPhone Safari, one Android Chrome), play a game end to end and confirm:
   - the board updates live over Caprid (not the SSE fallback);
   - video works both ways;
   - the WebSocket fallback works on Safari.
4. **Done when:** the startup log shows `live updates: Caprid`, both phones see moves within about 1s, and each sees the other's video.

### M1. Design foundation (1 day)
1. Replace the CSS in `public/index.html` with variables from `tokens.json` and load Inter + Space Grotesk.
2. Build reusable pieces (plain TS/DOM like the rest of the client, or move to a light framework if you prefer):
   - `Card` (face / back / tap ring / pair ring / sizes)
   - `TurfStage`
   - `ScorecardStrip`
   - `FeltMat`
   - `IconButton` and `PillButton`
3. Add a 3D card flip (rotateY, 320ms) when a card turns face up.
4. **Done when:** an internal `/styleguide` route shows every piece in each state.

### M2. Realistic cart and scene (1–1.5 days)
1. Rewrite `src/client/scene.ts` to use `cart.svg`:
   - paint by seat color, plus name plate, score badge and active glow;
   - the persistent video `<canvas>` mounted in the windshield box, with a glass overlay.
2. Use the ellipse slot layout and active-to-center movement above. Drive animation: 1.2s ease-in-out on position and size, with the wheels and body bob animating only while moving. With `prefers-reduced-motion`, crossfade instead.
3. Make the gradient ids unique per cart (or define them once on the page).
4. **Done when:** 2–6 players lay out without overlap at 390px width, the active cart animates in and out, and the video keeps playing through moves and re-renders.

### M3. Turn-focused screens (1.5–2 days)
1. **Rules/server change:** add `lastAction` to `Game` and `PublicGame`. Shape: `{ playerId, kind: 'draw'|'swap'|'discardFlip'|'pass'|'teeFlip', from?: 'deck'|'discard', card?: number, replaced?: number, idx?: number }`. Add tests.
2. Build screens 2–4 from the table:
   - Your turn: piles, drawn card, actions and your large cards.
   - Watching: the active player's cards large and yours as a mini strip.
   - Scorecard strip text generated from `lastAction`.
3. Keep the existing tap logic (`onMyCard`, tossMode). Only the presentation changes.
4. **Done when:** a full hole is playable on a phone using only these screens, and each action shows a correct scorecard sentence for every player.

### M4. Lobby and results (1 day)
1. Lobby (screen 1) and Hole results (screen 5) replace the current lobby and the hole-results modal. Mini carts in the results rows reuse the live video canvases.
2. Final game-over: same leaderboard, titled "Final round", with a Play again button for the host.
3. **Done when:** a full 3-hole game flows lobby → tee off → turns → results → next hole → final.

### M5. Polish and QA (1 day)
- Test on iPhone Safari (current and previous iOS), Android Chrome, and desktop Chrome, Safari and Firefox.
- Test with 2, 4 and 6 players; camera off; mic muted; someone joining video mid-hole; a phone going to sleep and coming back; and a server spin-down/wake on Render.
- Accessibility: tap targets of at least 44px, labels on icon buttons, text contrast of at least 4.5:1 (including muted text on felt), and reduced motion.
- Performance: 6 video decodes at 320×240 on a mid-range phone. If it struggles, drop inactive carts to a lower frame rate or pause off-screen video.

---

## 4. Decisions already made (don't reopen without the owner)
- Turn-by-turn play is the main mode. "Your turn" emails were removed (2026-11-29); the page title and a vibration still flag your turn while the game is open.
- Built on **Caprid**. Video goes through the relay (not true peer-to-peer); each phone uploads one stream.
- Hosted on **Render's free plan**, deployed from GitHub. **No saved games**: games live in memory, and open clients ping every 5 minutes to keep the server awake. Upstash stays available as an option.
- Visual direction **B2**: realistic objects inside a dark, modern interface. Cartoon carts are out.
- Private family use only (Play Nine is a commercial game).

## 5. Open questions for the owner
1. Cart colors for seats 5 and 6. Teal `#1f7a6d` and slate `#3f4a55` are proposed and not yet designed.
2. Front-facing carts (as designed) or a three-quarter angle later?
3. Sound: a cart engine hum on the drive-in, or a card snap? Not designed; skip unless asked.
4. Should results auto-advance to the next hole after N seconds, or wait for a tap?

## 6. Handy references in the code
- Tap and turn logic: `src/client/app.ts` (`onMyCard`, `statusText`, `board`).
- Video lifecycle: `src/client/video.ts` (`VideoRoom.canvasFor`, `isLive`, `join`, `setPlayers`).
- Public view shape: `src/rules.ts` (`PublicGame`, `publicView`).
- Running locally: `npm install && npm start` (http://localhost:8787, SSE mode); tests with `npm test`.
