# Adaptive video subscription (low bandwidth / low CPU)

Status: rollout steps 1–3 are built and tested live (see Rollout order). Steps 4 and the open questions remain.

## Where the app stands today

- Every player publishes **one** video track: 320×240 H.264 baseline at 30 fps, with the encoder set to **1.5 Mbps** (`src/client/av/publish-canvas.ts:566`), plus Opus audio.
- Every viewer subscribes to **every** other player's video and audio at full rate (`src/client/video.ts:143`). In a 6-player game a phone decodes 5 × 30 fps streams and pulls about 7.5 Mbps, even though only the cart in the middle is large and the other carts show thumbnails.
- The pieces are already good. The publisher only encodes while a track has demand (`track.hasDemand`, publish-canvas.ts:670). The frame writer drops its backlog and forces a keyframe when the uplink stalls. Audio already has a higher subscriber priority than video (16 vs 96, from `mediaSubscribeParameters`). Media tracks have delivery timeouts, so a stall drops stale frames instead of building lag.
- Nothing adapts on the receive side. A slow phone or a weak connection gets the same streams as a laptop on fiber, and it degrades badly: late-frame drops, catch-up resubscribes, and choppy audio when video competes with it.

## The MoQ model this follows

MoQ is designed for **receiver-driven** adaptation, the same idea as HLS/DASH ABR but at the level of individual subscriptions:

1. **The publisher offers alternatives. The relay does not transcode.** Renditions of one source go in the catalog as separate tracks that share an `altGroup` (MSF §5.1.19 / WARP `altGroup`). The relay forwards whatever each subscriber asks for.
2. **Each subscriber picks, per track, from its own measurements.** Only the viewer knows its downlink, its CPU, and which tiles are on screen.
3. **Switch at group boundaries, make-before-break.** Each group starts with a keyframe. Open the new rendition, cut over at its first keyframe, then cancel the old one. The Caprid SDK does exactly this when a supervised `want()` is re-issued with another track (`supervised-subscriber.d.ts`, "moves the subscription make-before-break"). `VideoPlayer.configure()` switches the decoder config at the next keyframe "as at a rendition switch".
4. **Use priorities to decide what is lost first under congestion.** Audio before video, and the person whose turn it is before everyone else. Lower number means more urgent (draft-22 §5.1). On moq-relay 0.17, *subscriber* priority is the only one that affects delivery, and it can't be changed with `REQUEST_UPDATE` (the update ends the subscription). To change a track's priority, re-want it, which also moves make-before-break.
5. **Drop what you don't need.** Video that isn't visible is unsubscribed, not just hidden. Because the publisher encodes only while a track has demand, a rendition nobody wants costs nothing upstream. (Newer transport drafts add a `FORWARD` parameter for pausing without tearing down. Use it when the relay supports it; until then, use unwant/want.)
6. **Downgrade fast, upgrade slowly, and probe.** Asymmetric hysteresis avoids flapping. A failed upgrade backs off exponentially.

## Proposed design

### 1. Publisher: two simulcast renditions plus audio

| Track | Size | fps | Target bitrate | Used for |
|---|---|---|---|---|
| `video` (hi) | 320×240 | 30 | ~350 kbps | the cart in the middle (current turn), roomy devices |
| `video-lo` | 160×120 | 15 | ~90 kbps | the carts around the circle, constrained devices |
| `audio` | — | — | ~32 kbps Opus | always |

- Both video tracks go in the MSF catalog with the same `altGroup` and `renderGroup` (the `media` array of `buildMsfCatalog`). Each has its own keyframe cadence: 1 s for hi and 2 s for lo.
- Run a second `VideoEncoder` from a 160×120 downscale of the same canvas. Each encoder runs only while its track has demand, so a game where nobody needs `lo` pays nothing for it.
- **Lower the hi bitrate from 1.5 Mbps to about 350 kbps.** 1.5 Mbps is far more than 320×240 needs. This is the cheapest bandwidth win available and it helps everyone right away.
- Uplink adaptation (secondary): when the frame writer keeps dropping backlog, reconfigure the hi encoder's `bitrate` downward. The avcC doesn't change, so the catalog stays valid. If the uplink is still congested, stop serving hi so viewers fall back to lo.
- Temporal SVC (`scalabilityMode: 'L1T2'/'L1T3'`, one track with temporal layers in separate subgroups) is the more efficient long-term option: one encode, and the relay drops the upper layers. It depends on encoder support for H.264 temporal layers (check with `VideoEncoder.isConfigSupported`) and on the relay dropping by subgroup. Revisit it once the basic version works.

### 2. Subscriber: a ladder per remote player

`off (audio only) < lo < hi`. Audio is never sacrificed for video.

**Default target: hi for everyone while the budget allows.** Five 320×240 streams are trivial for a laptop on good Wi-Fi, so a device with headroom never toggles at all. In a 2-player game there is only one remote stream, so it stays on hi. The scene sets **priority**, which decides what gets cut first under constraint:
- The player in the middle (their turn) gets subscriber priority 64.
- Everyone else gets priority 112. They are the first to drop to **lo** when a budget runs short. During tee-off nobody is in the middle, so everyone has the same priority.
- A tile that is offscreen or covered, or a page in the background (`visibilitychange`), gets **off** whatever the budget. On returning, re-want, which starts at the newest group.

Turn-driven hi/lo toggling therefore only happens on constrained devices, where the middle cart's hi is the one thing the budget protects.

**The budget caps the target.** The allocator fills in priority order (audio for everyone → middle cart's video at hi → others at lo → others up to hi) until it runs out of either budget:

- **Network budget (kbps):**
  - Goodput measured per want (bytes from `onObject`, over 2 s windows).
  - Late-arrival signals: frame-reader catch-ups (`onRestarted('catch-up')`), `VideoPlayer.stats.skipped`, and video frames arriving later than the media timeline says they should.
  - `navigator.connection` (`effectiveType`, `downlink`, `saveData`) as a starting prior. `saveData` or `2g`/`slow-2g` starts in audio + lo-for-the-middle-cart-only.
  - On the WebSocket fallback (TCP, head-of-line blocking), start one step lower.
- **Decode budget (pixels/s):**
  - `VideoDecoder.decodeQueueSize` growing.
  - `VideoPlayer.stats.dropped` (frames that decoded too late) and `lastOffsetUs` drifting late.
  - The Compute Pressure API (`PressureObserver`, `'serious'`/`'critical'`) where available.
  - Long tasks (`PerformanceObserver('longtask')`) on the main thread.
  - Priors: `navigator.hardwareConcurrency ≤ 4` or `deviceMemory ≤ 2` starts with lo for everyone, and hardware decode is checked with `VideoDecoder.isConfigSupported({hardwareAcceleration: 'prefer-hardware'})`.

**Switching rules:**
- Downgrade one step for the lowest-priority video after about 2 s of bad signals.
- Upgrade one step after about 10 s of headroom. If that upgrade leads to a downgrade within 10 s, double the upgrade wait (up to 2 min).
- Switch by re-wanting the same key with the other track name and new `mediaSubscribeParameters('video', { subscriberPriority })`. Pass an `until` predicate that cuts over on a keyframe, and call `player.configure()` with the new rendition's decoder config.
- On a constrained device, a turn change switches two players: the new middle player rises to hi first (make-before-break covers the gap), and the old one drops to lo **after a 5 s grace period**. That covers the cart's drive-back animation and avoids a pointless switch when turns pass quickly. During the grace period both are on hi; if that overruns the budget, the measured signals cut the grace period short.
- Expected switch rate: at most two per turn change on constrained devices, zero on devices with headroom, and measurement-driven switches limited by the hysteresis above. Each switch costs about one round trip (a new subscription makes the publisher send a keyframe at once) plus less than a second of overlapping download.

### 3. Code changes this implies

| File | Change |
|---|---|
| `src/client/av/publish-canvas.ts` | Add a second rendition (encoder, track registration, catalog `altGroup`). Lower the default bitrate. Optional uplink bitrate step-down. |
| `src/client/av/watch-video.ts` | Read every video track in the catalog's altGroup. Expose `setRendition(name, priority)`, which re-wants and reconfigures the player. Expose per-want byte counts. |
| `src/client/adapt.ts` (new) | Signal collection (network, CPU, visibility), the budget, the allocator, and hysteresis. A pure function `allocate(signals, scene) → {playerId: 'off'\|'lo'\|'hi'}` so it can be unit-tested the way `scene.test.ts` is. |
| `src/client/video.ts` | Feed the scene (whose turn it is, which tiles are visible) into the allocator and apply its decisions to each `Remote`. Show an "audio only" badge on the cart when a player is turned off. |
| Diagnostics | Publish the allocator's decisions and signals through `createDiagnostics` sections, so `scripts/live-probe.ts` can watch adaptation in real games. |

### 4. Rollout order

1. **Lower the bitrate to about 350 kbps and unsubscribe video that isn't visible or is in a background tab.** This is small, needs no protocol work, and gives the biggest win.
2. Add the lo rendition and the allocator with priors only: everyone on hi, with lo for the carts around the circle on devices whose priors (`saveData`, slow `effectiveType`, few cores, low memory) say they're constrained. Include the 5 s downgrade grace period. *(Built: `src/client/adapt.ts`, `src/client/av/renditions.ts`. Priorities stay at the SDK defaults for now: on moq-relay 0.17 changing one means resubscribing, which isn't worth a switch on every turn until measurements show congestion. Force a tier for testing with `localStorage['p9:videoTier'] = 'constrained'` or `'roomy'`.)*
3. Add the measured budget and hysteresis. *(Built: `TierController` and `judgeHealth` in `src/client/adapt.ts`, sampled each second by `VideoRoom.sampleHealth`. It moves one tier at a time along `minimal` (everyone at lo, a new tier) < `constrained` < `roomy`. A second is bad when CPU pressure is serious or critical, long tasks take over 30% of the main thread, over 10% of decoded frames are late, or any gap or catch-up happens. 2 s of bad seconds steps down; 10 s of good ones steps up, and that wait doubles (up to 2 min) after a step up that fails within 10 s. Samples are ignored for 3 s after any step or rendition switch, and while no video plays or the page is hidden. Save-Data caps the tier where it starts; the `p9:videoTier` override pins it. Not built yet: per-want goodput, the decode queue, audio-only for others, and cutting the grace period short. Tested on Render with a busy loop holding 41% of one tab's main thread: roomy → constrained in 2.8 s, → minimal 6 s later, then back up 11.6 s and 25.6 s after the load stopped. The other tab stayed roomy.)*
4. Uplink adaptation. Try temporal SVC.

### Open questions

- Whether moq-relay 0.17 enforces subscriber priority across tracks of *different* namespaces (different players) on one connection, or only within one subscription. Confirm with `scripts/live-probe.ts` under an artificial throttle.
- Whether the catalog token scope (`get: [gameId]`) covers a second track name under each `cams/<id>` namespace. It should, since scopes are per-namespace, but test it.
- iOS Safari: WebCodecs H.264 encode and decode are available, but the Compute Pressure API and `navigator.connection` are not. On iOS, rely on the measured signals only.

## Sources

- [MOQT Streaming Format (draft-ietf-moq-msf-01)](https://datatracker.ietf.org/doc/html/draft-ietf-moq-msf-01): catalog `altGroup`, subscriber-side ABR
- [WARP Streaming Format](https://datatracker.ietf.org/doc/html/draft-ietf-moq-warp): MSF's predecessor
- [MoQ Overview (draft-westerlund-moq-overview-02)](https://datatracker.ietf.org/doc/html/draft-westerlund-moq-overview-02): ABR as switching between alternate encodings
- [draft-ietf-moq-transport](https://datatracker.ietf.org/doc/draft-ietf-moq-transport/): SUBSCRIBER PRIORITY, FORWARD, REQUEST_UPDATE
- [Interim 2026-08 slides on request ordering / switching](https://datatracker.ietf.org/meeting/interim-2026-moq-08/materials/slides-interim-2026-moq-08-sessa-request-ordering-switch-from-00): pause/resume during a track swap
- [Interim 2026-12 minutes](https://datatracker.ietf.org/meeting/interim-2026-moq-12/materials/minutes-interim-2026-moq-12-202603301630-00): server-side ABR discussion
- Caprid SDK 0.6 type docs in `node_modules/@caprid/relay/dist` (`supervised-subscriber.d.ts`, `switchable.d.ts`, `media-track-properties.d.ts`) and `@caprid/moq-media/dist` (`catalog.d.ts`, `video-player.d.ts`)
