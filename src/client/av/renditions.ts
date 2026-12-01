// The video renditions each player publishes: alternate versions of one camera, sharing an MSF altGroup, of which a
// viewer subscribes to one at a time (docs/video-adaptation.md). Each is encoded only while someone subscribes to it.
import { VIDEO_TRACK } from '@caprid/moq-media';

export type RenditionName = 'hi' | 'lo';

export interface Rendition {
  name: RenditionName;
  /** Track name under the player's namespace. */
  track: string;
  width: number;
  height: number;
  framerate: number;
  bitrate: number;
  keyframeIntervalUs: number;
}

/** Shared by every rendition, so the catalog groups them as alternates. */
export const VIDEO_ALT_GROUP = 1;

export const RENDITIONS: readonly Rendition[] = [
  // The cart in the middle, and every cart on a device with room to spare.
  { name: 'hi', track: VIDEO_TRACK, width: 320, height: 240, framerate: 30, bitrate: 350_000, keyframeIntervalUs: 1_000_000 },
  // The carts around the circle on constrained devices.
  { name: 'lo', track: 'video-lo', width: 160, height: 120, framerate: 15, bitrate: 90_000, keyframeIntervalUs: 2_000_000 },
];

export const renditionTrack = (name: RenditionName) => RENDITIONS.find((r) => r.name === name)!.track;
