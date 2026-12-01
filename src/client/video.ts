// Live video for the golf carts. Each player publishes their camera + mic to Caprid at
//   <gameId>/cams/<playerId>
// and watches everyone else's. Caprid's relay fans each stream out, so every phone uploads
// exactly one stream no matter how many relatives are watching.

import { createBroadcastClock, createPlayoutClock } from '@caprid/moq-media';
import { connectRelayPublisher, connectSupervisedSubscriber, type SupervisedSubscriber } from '@caprid/relay';
import { withWebSocketFallback } from '@caprid/relay-websocket';
import { captureMicrophone, type MicrophoneCapture } from './av/capture-microphone.ts';
import { publishCanvas } from './av/publish-canvas.ts';
import { watchVideo, type VideoWatcher } from './av/watch-video.ts';
import { listenAudio, whenRunning, type AudioListener } from './av/listen-audio.ts';
import { renditionTrack, type RenditionName } from './av/renditions.ts';
import { browserHints, judgeHealth, RenditionPlanner, TierController, tierRange, type DeviceTier, type HealthSample } from './adapt.ts';

export interface LiveInfo { mode: 'caprid' | 'sse'; url?: string; token?: string; cams?: string[]; canPublish?: boolean }

const W = 320, H = 240;

interface Remote {
  canvas: HTMLCanvasElement;
  ns: string[];
  clock: ReturnType<typeof createPlayoutClock>;
  stop: AbortController;
  /** The video subscription alone, so it can pause while audio keeps playing. Unset while paused. */
  video?: AbortController;
  watcher?: VideoWatcher;
  listener?: AudioListener;
  lastShown: number;
  /** Is the cart's canvas on screen (IntersectionObserver)? Assumed yes until the observer says otherwise. */
  onScreen: boolean;
  /** Whether their video was showing when it paused, so the cart keeps its last frame instead of their initial. */
  liveAtPause: boolean;
  /** The rendition the planner wants for them. */
  rendition: RenditionName;
  /** The watcher's counters at the last health sample, and until when its numbers don't count (it just started or switched). */
  seen?: { watcher: VideoWatcher; shown: number; late: number; gaps: number };
  settleUntil: number;
}

export class VideoRoom {
  joined = false;
  joining = false;
  micOn = true;
  camOn = true;
  error = '';
  onChange: () => void = () => {};

  private canvases = new Map<string, HTMLCanvasElement>();
  private remotes = new Map<string, Remote>();
  private stop = new AbortController();
  private context?: AudioContext;
  private stream?: MediaStream;
  private camVideo?: HTMLVideoElement;
  private mic?: MicrophoneCapture;
  private subscriber?: SupervisedSubscriber;
  private live?: LiveInfo;
  private wanted: string[] = [];
  private transport = withWebSocketFallback();
  private visibility?: IntersectionObserver;
  private planner = new RenditionPlanner();
  /** Starts from what the device reports when video starts, then follows measurements. */
  tier: DeviceTier = 'roomy';
  private controller = new TierController('roomy');
  private replanTimer?: ReturnType<typeof setTimeout>;
  private longTaskMs = 0;
  private pressure: HealthSample['pressure'];
  private lastSample = 0;
  /** The last health verdict, for debugging. */
  lastHealth: { bad: boolean; reason?: string } = { bad: false };

  constructor(private me: string, private fetchLive: () => Promise<LiveInfo>) {}

  /** A persistent canvas per player; the scene moves it between carts without interrupting playback. */
  canvasFor(playerId: string): HTMLCanvasElement {
    let c = this.canvases.get(playerId);
    if (!c) {
      c = document.createElement('canvas');
      c.width = W; c.height = H;
      c.className = 'cam' + (playerId === this.me ? ' self' : '');
      this.canvases.set(playerId, c);
    }
    return c;
  }

  /** Is this player's video showing right now? */
  isLive(playerId: string) {
    if (playerId === this.me) return this.joined && this.camOn;
    const r = this.remotes.get(playerId);
    if (!r) return false;
    if (!r.video) return r.liveAtPause;
    return Date.now() - r.lastShown < 2500;
  }

  /**
   * Video nobody can see is unsubscribed, not just hidden: the relay stops sending it and, once no one watches, the
   * sender stops encoding it. Audio keeps playing. Paused while the tab is in the background or the cart is off screen.
   */
  private wantsVideo(r: Remote) {
    return this.joined && document.visibilityState === 'visible' && r.onScreen;
  }

  private syncVideo(id: string) {
    const r = this.remotes.get(id);
    if (!r || r.stop.signal.aborted) return;
    const want = this.wantsVideo(r);
    if (want && !r.video) this.startVideo(id, r);
    else if (!want && r.video) this.pauseVideo(r);
  }

  private syncAllVideo = () => { for (const id of this.remotes.keys()) this.syncVideo(id); };

  private pauseVideo(r: Remote) {
    r.liveAtPause = Date.now() - r.lastShown < 2500;
    r.video?.abort();
    r.video = undefined;
    r.watcher?.stop();
    r.watcher = undefined;
  }

  private startVideo(id: string, r: Remote) {
    if (!this.subscriber) return;
    const video = new AbortController();
    r.video = video;
    // Keep showing their last frame for a moment while the new subscription reaches its first keyframe.
    if (r.liveAtPause) r.lastShown = Date.now();
    let wasLive = r.liveAtPause;
    // Waits (as long as it takes) for that person to turn their camera on.
    watchVideo(this.subscriber, r.ns, r.canvas, {
      clock: r.clock, signal: video.signal, track: renditionTrack(r.rendition),
      onShown: () => { r.lastShown = Date.now(); if (!wasLive) { wasLive = true; this.onChange(); } },
    }).then((w) => {
      if (video.signal.aborted || r.video !== video) w.stop();
      else { r.watcher = w; r.settleUntil = Date.now() + 3000; w.setTrack(renditionTrack(r.rendition)); } // the plan may have moved on while it started
    }).catch((e) => { if (!video.signal.aborted) console.warn('[video] watch', id, e); });
  }

  private token = async () => (this.live = await this.fetchLive()).token;

  /** Must be called from a tap: browsers only allow camera, mic and sound after a user gesture. */
  async join() {
    if (this.joined || this.joining) return;
    this.joining = true; this.error = ''; this.onChange();
    this.stop = new AbortController();
    const signal = this.stop.signal;
    try {
      this.context = new AudioContext({ sampleRate: 48_000, latencyHint: 'interactive' });
      this.live = await this.fetchLive();
      if (this.live.mode !== 'caprid' || !this.live.canPublish) throw new Error('Video needs Caprid to be set up on the server');
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' },
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });

      // Camera -> fixed-size canvas (what gets encoded). A hidden <video> stays in <body> so it never pauses.
      const v = document.createElement('video');
      v.muted = true; v.playsInline = true; v.srcObject = this.stream;
      v.style.cssText = 'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none';
      document.body.appendChild(v);
      await v.play();
      this.camVideo = v;
      const canvas = this.canvasFor(this.me);
      const ctx = canvas.getContext('2d')!;
      const draw = () => {
        if (signal.aborted) return;
        if (this.camOn && v.videoWidth) {
          const s = Math.max(W / v.videoWidth, H / v.videoHeight); // cover-crop
          const dw = v.videoWidth * s, dh = v.videoHeight * s;
          ctx.drawImage(v, (W - dw) / 2, (H - dh) / 2, dw, dh);
        } else {
          ctx.fillStyle = '#1f2937'; ctx.fillRect(0, 0, W, H);
          ctx.fillStyle = '#f8fafc'; ctx.font = 'bold 90px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillText('📷', W / 2, H / 2);
        }
        setTimeout(draw, 33); // ~30 fps; setTimeout keeps going briefly when the screen is covered, unlike rAF
      };
      draw();

      this.mic = await captureMicrophone(createBroadcastClock(), this.stream, { context: this.context });
      const ns = [...this.live.cams!, this.me];
      const publisher = await connectRelayPublisher({
        url: this.live.url, namespace: ns, getToken: this.token, createTransport: this.transport, signal,
      });
      publishCanvas(canvas, publisher, ns, { signal, microphone: this.mic })
        .catch((e) => { if (!signal.aborted) { console.warn('[video] publish stopped', e); this.error = 'Your video stopped. Tap Leave, then Join again.'; this.onChange(); } })
        .finally(() => publisher.close().catch(() => {}));

      this.subscriber = await connectSupervisedSubscriber({
        url: this.live.url, getToken: this.token, createTransport: this.transport, signal,
      });
      this.joined = true;
      const range = tierRange(browserHints());
      this.tier = range.start;
      this.controller = new TierController(range.start, range);
      console.info(`[video] device tier: ${this.tier} (may move between ${range.floor} and ${range.ceiling})`);
      this.watchHealth(signal);
      // Pause video that can't be seen: a background tab, or a cart scrolled (or swapped) off screen.
      document.addEventListener('visibilitychange', this.syncAllVideo, { signal });
      this.visibility = new IntersectionObserver((entries) => {
        for (const e of entries) {
          for (const [id, r] of this.remotes) if (r.canvas === e.target) { r.onScreen = e.isIntersecting; this.syncVideo(id); }
        }
      }, { rootMargin: '100px' }); // resume just before a cart scrolls into view
      for (const id of this.wanted) this.watch(id);
    } catch (e: any) {
      console.warn('[video] join failed', e);
      this.error = e?.name === 'NotAllowedError' ? 'Camera or microphone permission was blocked' : (e?.message || 'Could not start video');
      await this.leave();
    } finally {
      this.joining = false; this.onChange();
    }
  }

  /** Who is in the middle of the green (null in the lobby, at tee-off and between holes). */
  setCenter(playerId: string | null) {
    this.planner.setCenter(playerId);
    this.replan();
  }

  /** Apply the planner's choice of rendition to every watcher, and plan again when a grace period ends. */
  private replan = () => {
    clearTimeout(this.replanTimer);
    const { renditions, recheckAt } = this.planner.plan([...this.remotes.keys()], this.tier);
    for (const [id, name] of renditions) {
      const r = this.remotes.get(id)!;
      if (r.rendition === name) continue;
      r.rendition = name;
      r.settleUntil = Date.now() + 3000;
      r.watcher?.setTrack(renditionTrack(name));
    }
    if (recheckAt !== undefined) this.replanTimer = setTimeout(this.replan, Math.max(0, recheckAt - Date.now()) + 50);
  };

  /** Which rendition each player is watched at, for debugging and tests. */
  renditions() {
    return {
      tier: this.tier, health: this.lastHealth, upAfterMs: this.controller.upAfterMs,
      players: Object.fromEntries([...this.remotes].map(([id, r]) => [id, { want: r.rendition, playing: r.watcher?.track, paused: !r.video }])),
    };
  }

  /** Long tasks and CPU pressure, plus a sample of the watchers every second (docs/video-adaptation.md, step 3). */
  private watchHealth(signal: AbortSignal) {
    try {
      const po = new PerformanceObserver((list) => { for (const e of list.getEntries()) this.longTaskMs += e.duration; });
      po.observe({ type: 'longtask', buffered: false });
      signal.addEventListener('abort', () => po.disconnect());
    } catch {} // Safari has no long-task timing
    const Pressure = (globalThis as any).PressureObserver;
    if (Pressure) {
      try {
        const obs = new Pressure((records: { state: HealthSample['pressure'] }[]) => { this.pressure = records.at(-1)?.state; });
        obs.observe('cpu', { sampleInterval: 1000 }).catch(() => {});
        signal.addEventListener('abort', () => obs.disconnect());
      } catch {}
    }
    this.lastSample = Date.now();
    const tick = setInterval(this.sampleHealth, 1000);
    signal.addEventListener('abort', () => clearInterval(tick));
  }

  private sampleHealth = () => {
    const now = Date.now();
    const sample: HealthSample = { shown: 0, late: 0, gaps: 0, longTaskMs: this.longTaskMs, intervalMs: now - this.lastSample, pressure: this.pressure };
    this.longTaskMs = 0;
    this.lastSample = now;
    let watching = 0;
    for (const r of this.remotes.values()) {
      const w = r.watcher;
      if (!w || !r.video) { r.seen = undefined; continue; }
      const prev = r.seen;
      r.seen = { watcher: w, shown: w.stats.shown, late: w.stats.late, gaps: w.stats.discontinuities };
      if (prev?.watcher !== w || now < r.settleUntil) continue;
      watching++;
      sample.shown += r.seen.shown - prev.shown;
      sample.late += r.seen.late - prev.late;
      sample.gaps += r.seen.gaps - prev.gaps;
    }
    // Nothing to judge by: no video playing, or the page in the background (where timers and decoding are throttled).
    if (!watching || document.visibilityState !== 'visible') { this.controller.idle(); return; }
    this.lastHealth = judgeHealth(sample);
    const was = this.tier;
    const next = this.controller.sample(this.lastHealth.bad, now);
    if (!next) return;
    this.tier = next;
    console.info(`[video] tier ${was} → ${next}: ${this.lastHealth.bad ? this.lastHealth.reason : 'headroom for 10 s or more'}`);
    this.replan();
  };

  /** Keep watchers in sync with the players in the game. */
  setPlayers(ids: string[]) {
    this.wanted = ids.filter((id) => id !== this.me);
    if (!this.joined) return;
    for (const id of this.wanted) if (!this.remotes.has(id)) this.watch(id);
    for (const [id, r] of this.remotes) if (!this.wanted.includes(id)) { r.stop.abort(); this.remotes.delete(id); }
  }

  private async watch(id: string) {
    if (this.remotes.has(id) || !this.subscriber || !this.context || !this.live?.cams) return;
    const stop = new AbortController();
    const ns = [...this.live.cams, id];
    const clock = createPlayoutClock(); // one clock per person keeps their lips and voice in sync
    const r: Remote = {
      canvas: this.canvasFor(id), ns, clock, stop, lastShown: 0, onScreen: true, liveAtPause: false, settleUntil: 0,
      rendition: this.planner.plan([id], this.tier).renditions.get(id) ?? 'hi',
    };
    this.remotes.set(id, r);
    stop.signal.addEventListener('abort', () => {
      this.pauseVideo(r); r.listener?.stop();
      this.visibility?.unobserve(r.canvas);
    });
    const sub = this.subscriber, context = this.context;
    this.syncVideo(id);
    this.visibility?.observe(r.canvas); // reports at once, which pauses a canvas that's off screen
    let wasLive = false;
    // Waits (as long as it takes) for that person to turn their microphone on.
    whenRunning(context)
      .then(() => listenAudio(sub, ns, { context, clock, echoCancellation: true, signal: stop.signal }))
      .then((l) => (r.listener = l))
      .catch((e) => { if (!stop.signal.aborted) console.warn('[video] listen', id, e); });
    // Notice when someone's video goes away, so their cart falls back to their initial.
    const tick = setInterval(() => {
      const now = this.isLive(id);
      if (now !== wasLive) { wasLive = now; this.onChange(); }
    }, 1000);
    stop.signal.addEventListener('abort', () => clearInterval(tick));
  }

  toggleMic() {
    this.micOn = !this.micOn;
    this.stream?.getAudioTracks().forEach((t) => (t.enabled = this.micOn));
    this.onChange();
  }

  toggleCam() { this.camOn = !this.camOn; this.onChange(); }

  async leave() {
    this.stop.abort(new Error('left'));
    for (const r of this.remotes.values()) r.stop.abort();
    this.remotes.clear();
    this.visibility?.disconnect();
    this.visibility = undefined;
    clearTimeout(this.replanTimer);
    this.subscriber?.close();
    this.subscriber = undefined;
    this.mic?.close();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.camVideo?.remove();
    await this.context?.close().catch(() => {});
    this.context = undefined; this.mic = undefined; this.stream = undefined;
    this.joined = false; this.micOn = true; this.camOn = true;
    this.onChange();
  }
}
