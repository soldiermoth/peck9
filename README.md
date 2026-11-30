# Play Nine Online (family edition)

Turn-by-turn Play Nine for 2–6 players, on phones or laptops. Nobody installs anything: the host creates a game and shares a link, and everyone plays whenever they have a minute. When it's your turn you get an email, and the board updates live for anyone who has it open.

## How it works

```
 phones / laptops                      dealer (this server)                 Caprid relay
 ───────────────                       ────────────────────                 ────────────
 tap a card ── POST /api/games/X/move ─▶ checks the move against the rules
                                        updates the real deck + hands
                                        saves to data/X.json
                                        publishes the public view ─────────▶ <ns>/games/X/state
 board redraws ◀────────────────────────────────── live push (WebTransport / WebSocket) ┘
```

- **The dealer is the only place the deck and face-down cards exist.** Players only ever receive the public view, where face-down cards are `null`, so nobody can peek with dev tools.
- **Caprid** carries live state. Each game is a *document track* (`createDocumentService`): anyone who opens the game gets the latest state immediately, and every move is pushed to all viewers. Browsers get a **read-only** token scoped to their own game (`root: <ns>/games`, `get: [gameId]`), and only the dealer can publish.
- **Moves go over plain HTTP.** Every move needs a yes or no from the dealer ("that card is already face up"), and HTTP is the simplest way to get that answer back. Each move includes the state version the player saw, so double-taps and stale moves get rejected.
- **Fallbacks:** if Caprid isn't configured or can't connect, the client switches to Server-Sent Events from the dealer. Phones also re-sync whenever the tab comes back on screen.

## Video chat in golf carts

Everyone's cart is parked in a circle on the green, and their live video sits in the cart. When it's someone's turn, their cart drives to the middle, then drives back to its spot when the turn ends. During tee-off nobody is in the middle, because everyone is flipping at once.

- Tap **🎥 Join video chat** to turn on your camera and microphone, and to see and hear everyone else who has joined. Once you're in, you can mute, turn your camera off, or leave. Anyone not on video shows as their initial in the cart.
- Each phone sends **one** stream, to `<namespace>/games/<gameId>/cams/<playerId>` on Caprid. The relay copies it to everyone watching, so each phone's upload stays the same however many relatives join. (This goes through Caprid's relay instead of connecting phones directly to each other, which holds up better on home Wi-Fi and cell connections.)
- A player's token lets them publish only their own camera path. Watching is allowed for everything in the game.
- Encoding and playback come from Caprid's WebCodecs example (`src/client/av/`, Apache-2.0): 320×240 H.264 at 30 fps plus Opus audio, with each person's voice and lips kept in sync.
- Video only works when Caprid is configured. The game itself still works without it.
- Browsers need camera permission and HTTPS (localhost is fine for testing).

## Run it locally (no Caprid needed)

```sh
npm install
npm start           # http://localhost:8787 (SSE mode)
npm test            # rules engine tests, including a full simulated 9-hole game
```

## Turn on Caprid

1. In the Caprid dashboard, pick or create a Namespace (for example `family`).
2. Create a signing key for the backend:
   ```sh
   curl -X POST https://app.caprid.com/v1/namespaces/family/keys \
     -H "Authorization: Bearer $CAPRID_API_KEY" -d '{"label":"playnine"}'
   ```
   Copy the JWK it returns (it contains `kid` and `k`).
3. Set these environment variables and start the server:
   ```sh
   CAPRID_NAMESPACE=family
   CAPRID_SIGNING_KEY='{"kid":"family_playnine","k":"..."}'
   # CAPRID_RELAY_URL=...   # optional, defaults to Caprid's global relay
   ```
   The startup line should read `live updates: Caprid, namespace family`.

The dealer needs **Node 24+** so `@caprid/relay-quic` (native QUIC) can load. If you see `needs @caprid/relay-quic and its native binary`, run `npm install` again on the machine you deploy to, so it fetches the binary for that platform.

## "Your turn" emails

Set `RESEND_API_KEY` (free tier at resend.com) and `EMAIL_FROM`, plus `PUBLIC_URL` so the link in the email points to your deployed site. Players add their email when they join, or later under ⋯ in the game. Nobody gets emailed while they're actively looking at the game. Without a key, the notifications are only logged.

## Deploy on Render (free)

Games are kept in the server's memory (and a scratch file). Render's free plan **sleeps after 15 minutes with no visitors and forgets everything when it does**, so a game only lasts while someone keeps coming back. While anyone has the game open, their phone or laptop checks in every few minutes to keep the server awake. If you later want games to survive overnight, set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` from a free Upstash Redis database; no code change is needed.

1. **Caprid (live board and video):** in the Caprid dashboard, pick a Namespace (for example `family`) and create a signing key:
   ```sh
   curl -X POST https://app.caprid.com/v1/namespaces/family/keys \
     -H "Authorization: Bearer $CAPRID_API_KEY" -d '{"label":"playnine"}'
   ```
   Keep the JSON it returns (`{"kid": "...", "k": "..."}`).
2. **Render:** go to Dashboard → **New → Blueprint**, connect this GitHub repo, and Render reads `render.yaml`. Paste in `CAPRID_NAMESPACE` and `CAPRID_SIGNING_KEY` (the whole JSON on one line). `RESEND_API_KEY` and `EMAIL_FROM` are optional, for "your turn" emails.
3. Open the `https://play-nine-xxxx.onrender.com` link Render gives you, create a game, and share the link.

Every push to the repo redeploys automatically. The first visit after the server has been asleep takes about a minute while it wakes up.

The dealer reaches Caprid over WebSocket (TCP 443), which works on any host. Set `CAPRID_TRANSPORT=quic` to use native QUIC on hosts that allow outbound UDP.

**Other hosts:** anything that can run the `Dockerfile` works. Without Upstash, games are saved to `DATA_DIR`, which needs a persistent disk.

## Rules implemented

- 108 cards: eight each of 0–12 and four Hole-in-Ones (−5). Each player gets eight cards in a 2×4 grid and flips two to tee off.
- On your turn, draw from the deck or take the top discard. Then either replace any of your cards with it, or (deck draws only) toss it and flip one face-down card.
- A matching column pair scores 0, and a pair of −5s scores −10. With the house-rule toggle on, matching pairs of the same number earn a bonus: 2 pairs −10, 3 pairs −15, 4 pairs −20.
- When someone turns over their last card, everyone else gets one more turn. Then all cards are flipped and the hole is scored.
- House-rule toggles: pair bonus, "pass when one card is left face down", and 3, 6 or 9 holes. Add your family's own rules in `src/rules.ts`.

## Files

- `src/rules.ts`: the rules engine (pure functions) and the public view.
- `src/rules.test.ts`: rules engine tests.
- `src/server.ts`: the dealer (HTTP API, storage, broadcasting, notifications).
- `src/caprid.ts`: Caprid token signing and the per-game state document.
- `src/notify.ts`: "your turn" emails.
- `src/storage.ts`: saved games (Upstash Redis, or files).
- `render.yaml`: the Render deploy blueprint.
- `src/client/app.ts` and `public/index.html`: the phone-first web client.
- `src/client/scene.ts`: the turf stage and realistic golf carts.
- `src/client/ui.ts`: design pieces (cards, felt mat, scorecard strip, buttons). See them all at `/styleguide`.
- `src/playbyplay.ts`: the play-by-play sentences ("Dad took the 6 from the discard").
- `scripts/bots.ts`, `scripts/live-probe.ts`: local bot players, and a check that a server's Caprid live updates work.
- `src/client/video.ts`: camera, mic and watching over Caprid.
- `src/client/av/`: Caprid's WebCodecs publish and playback modules.

Play Nine is a commercial game. This build is for private family play.
