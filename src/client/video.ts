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

export interface LiveInfo { mode: 'caprid' | 'sse'; url?: string; token?: string; cams?: string[]; canPublish?: boolean }

const W = 320, H = 240;

interface Remote { canvas: HTMLCanvasElement; stop: AbortController; watcher?: VideoWatcher; listener?: AudioListener; lastShown: number }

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
    return !!r && Date.now() - r.lastShown < 2500;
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
      for (const id of this.wanted) this.watch(id);
    } catch (e: any) {
      console.warn('[video] join failed', e);
      this.error = e?.name === 'NotAllowedError' ? 'Camera or microphone permission was blocked' : (e?.message || 'Could not start video');
      await this.leave();
    } finally {
      this.joining = false; this.onChange();
    }
  }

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
    const r: Remote = { canvas: this.canvasFor(id), stop, lastShown: 0 };
    this.remotes.set(id, r);
    const ns = [...this.live.cams, id];
    const clock = createPlayoutClock(); // one clock per person keeps their lips and voice in sync
    stop.signal.addEventListener('abort', () => { r.watcher?.stop(); r.listener?.stop(); });
    const sub = this.subscriber, context = this.context;
    let wasLive = false;
    // Both wait (as long as it takes) for that person to turn their camera on.
    watchVideo(sub, ns, r.canvas, {
      clock, signal: stop.signal,
      onShown: () => { r.lastShown = Date.now(); if (!wasLive) { wasLive = true; this.onChange(); } },
    }).then((w) => (r.watcher = w)).catch((e) => { if (!stop.signal.aborted) console.warn('[video] watch', id, e); });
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
