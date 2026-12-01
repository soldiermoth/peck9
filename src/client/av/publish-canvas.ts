// Adapted from caprids/relay-sdks ts/examples/webcodecs/publish-canvas.ts (Apache-2.0, https://github.com/caprids/relay-sdks).
import {
  AUDIO_TRACK,
  type AudioTrackInfo,
  type BroadcastClock,
  buildMsfCatalog,
  CATALOG_TRACK,
  chunkToLocFrame,
  createBroadcastClock,
  createMediaTimeline,
  type DataTrackInfo,
  type LocFrame,
  locTrackProperties,
  MEDIA_TIMELINE_TRACK,
  type VideoTrackInfo,
  videoTrackFromDecoderConfig,
} from '@caprid/moq-media';
import type { PublishProperty, RelayPublisher, RelayTrackWriter } from '@caprid/relay';
import {
  type CatalogService,
  createCatalogService,
  createDocumentService,
  createFrameWriter,
  type FrameOutcome,
  type FrameWriter,
  mediaTrackProperties,
} from '@caprid/relay/media';
import type { MicrophoneCapture } from './capture-microphone.js';
import { encodeMicrophone, type MicrophoneEncoding, microphoneOpus } from './publish-microphone.js';
import { type Rendition, RENDITIONS, VIDEO_ALT_GROUP } from './renditions.js';

/** The levels H.264 defines (level_idc), from 1b (9) to 6.2. */
const AVC_LEVELS = new Set([9, 10, 11, 12, 13, 20, 21, 22, 30, 31, 32, 40, 41, 42, 50, 51, 52, 60, 61, 62]);

/**
 * Some encoders report a level H.264 doesn't define: Chrome on macOS encodes 160x120 with level_idc 1, and decoders then
 * refuse the codec string built from it ("avc1.420001": "Unknown or ambiguous codec name"). Put the level the encoder
 * was configured with (the codec string's last byte) into the avcC record and its SPS instead. A higher level than the
 * stream needs is always decodable.
 */
export function fixAvcLevel(config: VideoDecoderConfig, encoderCodec: string): VideoDecoderConfig {
  const d = config.description;
  if (!d) return config;
  const bytes = new Uint8Array(ArrayBuffer.isView(d) ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : d.slice(0));
  // avcC: version, profile, compatibility, level, ..., numSPS (low 5 bits of byte 5), SPS length (2), SPS.
  if (bytes.length < 12 || bytes[0] !== 1 || AVC_LEVELS.has(bytes[3])) return config;
  const level = parseInt(encoderCodec.slice(-2), 16);
  if (!AVC_LEVELS.has(level)) return config;
  bytes[3] = level;
  if ((bytes[5] & 0x1f) > 0) bytes[11] = level; // the first SPS: NAL header, profile, constraints, level
  const hex = (n: number) => n.toString(16).padStart(2, '0');
  return { ...config, codec: `avc1.${hex(bytes[1])}${hex(bytes[2])}${hex(level)}`, description: bytes };
}

function wait(milliseconds: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, milliseconds);
    signal.addEventListener('abort', abort, { once: true });
  });
}

/** Options for {@link publishCanvas}. */
export interface PublishCanvasOptions {
  /** Aborting stops publishing. */
  signal: AbortSignal;
  /**
   * The broadcast clock every track is stamped from. Default: the microphone's, or a new one.
   */
  clock?: BroadcastClock;
  /** A microphone to publish as Opus on the same timeline, from `captureMicrophone`. Capture stays the caller's. */
  microphone?: MicrophoneCapture;
  /**
   * More tracks to list in the catalog as data tracks, such as the interrupt track (`INTERRUPT_TRACK`). The caller
   * registers and writes them on the same publisher.
   */
  data?: readonly DataTrackInfo[];
}

/**
 * Publish a live canvas using WebCodecs directly, as one AVC track per rendition in `RENDITIONS` (renditions.ts):
 * alternates sharing a catalog altGroup, so each viewer subscribes to the one that suits it. Each rendition has its own
 * encoder, size, frame rate and keyframe cadence, and is captured only while it has demand, so a rendition nobody
 * watches costs nothing. Every rendition is captured briefly at the start regardless, to learn its decoder config for
 * the catalog. A rendition this browser cannot encode is left out; the first one is required. With a microphone, also
 * mono Opus in 20 ms frames, one group per frame.
 * Video is stamped with `clock.now()` at capture and audio through the microphone's calibrated timeline, so all tracks
 * share one broadcast timeline. A media timeline track maps each group of the first rendition to its capture time as
 * Unix-epoch time (msf-01 §7). Frame writers from `@caprid/relay/media` map the encoders' output onto groups, and a
 * catalog service and a document service serve the catalog and the timeline on every relay subscription.
 * The caller owns drawing/capture and the connection. Use a fresh publisher/namespace for each run.
 * Abort stops publishing; encoder errors, configuration changes, and a track that ends are fatal. A transport that
 * falls behind costs dropped frames, and a failed group costs the frames until the next keyframe.
 */
export async function publishCanvas(
  canvas: HTMLCanvasElement | OffscreenCanvas,
  publisher: RelayPublisher,
  namespace: readonly string[],
  options: PublishCanvasOptions,
): Promise<void> {
  const { microphone } = options;
  if (microphone && options.clock && options.clock !== microphone.clock) {
    throw new Error('The microphone must be captured on the same broadcast clock');
  }
  const clock = options.clock ?? microphone?.clock ?? createBroadcastClock();
  const lifetime = new AbortController();
  const signal = AbortSignal.any([options.signal, lifetime.signal]);
  const fail = (error: unknown) => lifetime.abort(error);
  void publisher.closed.then(({ error }) => fail(error ?? new Error('Publisher closed')));
  const tracks: RelayTrackWriter[] = [];
  let audioEncoding: MicrophoneEncoding | undefined;
  let audio: AudioTrackInfo | undefined;
  let catalog: CatalogService | undefined;
  let catalogBytes: Uint8Array | undefined;
  const serving: Promise<void>[] = [];

  /** One rendition being published. */
  interface Encoding {
    spec: Rendition;
    config: VideoEncoderConfig;
    track: RelayTrackWriter;
    writer: FrameWriter<LocFrame>;
    encoder: VideoEncoder;
    /** The frames come from here: the canvas itself, or a downscaled copy of it. */
    source: HTMLCanvasElement | OffscreenCanvas;
    /** Its catalog entry, once the encoder has output a decoder config. */
    video?: VideoTrackInfo;
    /** Set when the frame writer comes to need a keyframe; the capture loop forces the next one. */
    forceKeyframe: boolean;
    lastKeyframeUs: number;
    /** Capture on every `everyTicks`-th tick of the 30 fps loop. */
    everyTicks: number;
  }
  const encodings: Encoding[] = [];

  // A frame writer reports what became of each frame instead of raising: only a track that ended stops publishing.
  const check = (outcome: FrameOutcome) => {
    if (outcome.kind === 'ended' && !signal.aborted) fail(outcome.error);
  };
  const rejected = (error: unknown) => {
    if (!signal.aborted) fail(error);
  };
  const shutdown = () => {
    for (const e of encodings) if (e.encoder.state !== 'closed') e.encoder.close();
    for (const track of tracks) track.close();
  };
  signal.addEventListener('abort', shutdown, { once: true });

  try {
    signal.throwIfAborted();
    const configFor = (spec: Rendition) =>
      ({
        codec: 'avc1.42001f',
        width: spec.width,
        height: spec.height,
        bitrate: spec.bitrate,
        framerate: spec.framerate,
        latencyMode: 'realtime',
        avc: { format: 'avc' },
      }) as const satisfies VideoEncoderConfig;
    // The first rendition is the canvas as drawn; it must encode. Later ones are optional extras.
    const specs: { spec: Rendition; config: VideoEncoderConfig }[] = [];
    for (const [index, spec] of RENDITIONS.entries()) {
      const config = configFor(index === 0 ? { ...spec, width: canvas.width, height: canvas.height } : spec);
      const { supported } = await VideoEncoder.isConfigSupported(config);
      signal.throwIfAborted();
      if (supported) specs.push({ spec, config });
      else if (index === 0) throw new Error('This browser cannot encode the canvas with the AVC configuration');
      else console.warn(`[video] skipping the ${spec.name} rendition: this browser cannot encode it`);
    }
    const opus = microphone && (await microphoneOpus(microphone, signal));
    audio = opus?.track;
    const register = (track: string, media: PublishProperty[] = []) => {
      const writer = publisher.registerTrack({ track, trackProperties: [...locTrackProperties(), ...media] });
      tracks.push(writer);
      // A track's demand changes end when the track does. Capture stops without demand, so no write would find out.
      serving.push(
        (async () => {
          for await (const _demanded of writer.demandChanges()) if (signal.aborted) return;
          if (!signal.aborted) fail(new Error(`The ${track} track ended`));
        })().catch(rejected),
      );
      return writer;
    };
    const catalogTrack = register(CATALOG_TRACK);
    const audioTrack = audio && register(AUDIO_TRACK, mediaTrackProperties('audio'));
    const timelineTrack = register(MEDIA_TIMELINE_TRACK);
    // The timeline is state-shaped like the catalog, but its document changes: one entry per group of the first
    // rendition that opened on the relay, each new document a new group (spec/media-layer.md).
    const mediaTimeline = createMediaTimeline();
    const timeline = createDocumentService(timelineTrack);
    serving.push(timeline.serve({ signal }).catch(rejected));

    // The catalog lists every rendition, so it waits until each encoder has output its decoder config.
    const publishCatalog = () => {
      if (encodings.some((e) => !e.video)) return;
      const [first, ...rest] = encodings.map((e) => e.video!);
      const nextCatalogBytes = buildMsfCatalog({
        namespace,
        video: first,
        ...(audio ? { audio } : {}),
        media: rest.map((video) => ({ role: 'video' as const, ...video })),
        ...(options.data ? { data: options.data } : {}),
        mediaTimeline: {},
      });
      if (
        catalogBytes &&
        (catalogBytes.length !== nextCatalogBytes.length ||
          catalogBytes.some((byte, index) => byte !== nextCatalogBytes[index]))
      ) {
        throw new Error('Decoder configuration changed; start a fresh publishing session');
      }
      if (!catalog) {
        catalogBytes = nextCatalogBytes;
        catalog = createCatalogService(catalogTrack, catalogBytes);
        serving.push(catalog.serve({ signal }).catch(rejected));
      }
    };

    for (const [index, { spec, config }] of specs.entries()) {
      // Media tracks get the media tier's delivery timeouts, so a stall costs stale frames rather than lasting latency.
      const track = register(spec.track, mediaTrackProperties('video', { keyframeIntervalUs: spec.keyframeIntervalUs }));
      const source = index === 0 ? canvas : new OffscreenCanvas(spec.width, spec.height);
      const e: Encoding = {
        spec, config, track, source,
        // A keyframe opens each group, deltas join it. When the transport falls behind, the writer drops its backlog
        // and asks for a keyframe; so does every new relay subscription, rather than wait out the interval.
        writer: createFrameWriter<LocFrame>(track, { onKeyframeNeeded: () => { e.forceKeyframe = true; } }),
        encoder: new VideoEncoder({
          error: fail,
          output(chunk, metadata) {
            if (signal.aborted) return;
            try {
              // WebCodecs need not repeat the config on later output callbacks.
              if (metadata?.decoderConfig) {
                // A decoder config carries no bitrate or framerate; take them from the encoder config.
                const next: VideoTrackInfo = {
                  ...videoTrackFromDecoderConfig(fixAvcLevel(metadata.decoderConfig, config.codec)),
                  name: spec.track,
                  bitrate: config.bitrate,
                  framerate: config.framerate,
                  altGroup: VIDEO_ALT_GROUP,
                };
                const changed = !!e.video;
                e.video = next;
                if (changed || !catalog) publishCatalog();
              }
              if (!e.video?.initData) throw new Error('The first encoded chunk must include AVC decoder configuration');
              const frame = chunkToLocFrame(chunk, { videoConfig: e.video.initData });
              // WebCodecs does not await an output callback: the writer serves frames in order and bounds the backlog.
              e.writer
                .write(frame)
                .then((outcome) => {
                  check(outcome);
                  // The keyframe is out: the group is a place a viewer can seek to.
                  if (index === 0 && outcome.kind === 'sent' && frame.key && outcome.groupId !== undefined) {
                    timeline.update(mediaTimeline.add({ timestampUs: frame.timestampUs, group: outcome.groupId }));
                  }
                })
                .catch(rejected);
            } catch (error) {
              fail(error);
            }
          },
        }),
        forceKeyframe: false,
        lastKeyframeUs: Number.NEGATIVE_INFINITY,
        everyTicks: Math.max(1, Math.round(30 / spec.framerate)),
      };
      e.encoder.configure(config);
      encodings.push(e);
    }
    if (microphone && audioTrack && opus) {
      audioEncoding = encodeMicrophone(microphone, audioTrack, opus.config, {
        signal,
        onOutcome: check,
        onError: rejected,
      });
    }
    for (let tick = 0; !signal.aborted; tick++) {
      const timestamp = clock.now();
      for (const e of encodings) {
        if (tick % e.everyTicks !== 0) continue;
        // Bootstrap the catalog, then capture only with demand and space downstream.
        // Skipping raw capture preserves every encoded delta already waiting in the writer.
        if ((!catalog || e.track.hasDemand) && e.encoder.encodeQueueSize < 2 && e.writer.backlog === 0) {
          if (e.source !== canvas) {
            (e.source as OffscreenCanvas).getContext('2d')!.drawImage(canvas, 0, 0, e.spec.width, e.spec.height);
          }
          const keyFrame = e.forceKeyframe || timestamp - e.lastKeyframeUs >= e.spec.keyframeIntervalUs;
          const frame = new VideoFrame(e.source, { timestamp });
          try {
            if (keyFrame) {
              e.forceKeyframe = false;
              e.lastKeyframeUs = timestamp;
            }
            e.encoder.encode(frame, { keyFrame });
          } finally {
            frame.close();
          }
        }
      }
      await wait(1000 / 30, signal);
    }
    signal.throwIfAborted();
  } finally {
    lifetime.abort(new Error('Canvas publishing finished'));
    shutdown();
    signal.removeEventListener('abort', shutdown);
    await Promise.allSettled([...encodings.map((e) => e.writer.close()), audioEncoding?.close(), ...serving]);
  }
}
