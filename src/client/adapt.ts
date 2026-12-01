// Picks which video rendition to watch for each player (docs/video-adaptation.md, rollout steps 2 and 3).
// The device's own report picks where to start; live measurements of late frames, gaps and CPU load move it from there.
import type { RenditionName } from './av/renditions.ts';

/** `roomy`: watch everyone at hi. `constrained`: only the cart in the middle at hi. `minimal`: everyone at lo. */
export type DeviceTier = 'minimal' | 'constrained' | 'roomy';

/** From least to most video. */
export const TIERS: readonly DeviceTier[] = ['minimal', 'constrained', 'roomy'];
const isTier = (t: unknown): t is DeviceTier => TIERS.includes(t as DeviceTier);

export interface DeviceHints {
  /** `navigator.connection.saveData` */
  saveData?: boolean;
  /** `navigator.connection.effectiveType`: 'slow-2g' | '2g' | '3g' | '4g' */
  effectiveType?: string;
  /** `navigator.hardwareConcurrency` */
  cores?: number;
  /** `navigator.deviceMemory`, in GB (Chrome only, capped at 8) */
  memoryGb?: number;
  /** A manual override for testing (localStorage `p9:videoTier`). */
  override?: string | null;
}

export function deviceTier(h: DeviceHints): DeviceTier {
  if (isTier(h.override)) return h.override;
  if (h.saveData) return 'minimal';
  if (h.effectiveType === 'slow-2g' || h.effectiveType === '2g') return 'minimal';
  if (h.effectiveType === '3g') return 'constrained';
  if (h.cores !== undefined && h.cores <= 2) return 'constrained';
  if (h.memoryGb !== undefined && h.memoryGb <= 2) return 'constrained';
  return 'roomy';
}

/** Where measurements may move the tier: an override pins it, and Save-Data caps it where it starts. */
export function tierRange(h: DeviceHints): { start: DeviceTier; floor: DeviceTier; ceiling: DeviceTier } {
  const start = deviceTier(h);
  if (isTier(h.override)) return { start, floor: start, ceiling: start };
  return { start, floor: 'minimal', ceiling: h.saveData ? start : 'roomy' };
}

/** What this browser reports about itself. */
export function browserHints(): DeviceHints {
  const nav = navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string }; deviceMemory?: number };
  let override: string | null = null;
  try { override = localStorage.getItem('p9:videoTier'); } catch {}
  return {
    saveData: nav.connection?.saveData,
    effectiveType: nav.connection?.effectiveType,
    cores: nav.hardwareConcurrency,
    memoryGb: nav.deviceMemory,
    override,
  };
}

export interface Plan {
  renditions: Map<string, RenditionName>;
  /** When the plan changes by itself (a grace period ends), so the caller can plan again then. */
  recheckAt?: number;
}

/**
 * Remembers who was in the middle, so a player who just left it stays on hi for a grace period: that covers the cart's
 * drive back and avoids a pointless switch when turns go by quickly.
 */
export class RenditionPlanner {
  private center: string | null = null;
  private hiUntil = new Map<string, number>();

  constructor(private graceMs = 5000, private now: () => number = Date.now) {}

  /** Call whenever the player in the middle may have changed (null in the lobby, at tee-off and between holes). */
  setCenter(center: string | null) {
    if (center === this.center) return;
    if (this.center) this.hiUntil.set(this.center, this.now() + this.graceMs);
    if (center) this.hiUntil.delete(center);
    this.center = center;
  }

  plan(players: readonly string[], tier: DeviceTier): Plan {
    const now = this.now();
    const renditions = new Map<string, RenditionName>();
    let recheckAt: number | undefined;
    for (const id of players) {
      if (tier === 'minimal') { renditions.set(id, 'lo'); continue; }
      if (tier === 'roomy' || id === this.center) { renditions.set(id, 'hi'); continue; }
      const until = this.hiUntil.get(id);
      if (until !== undefined && until > now) {
        renditions.set(id, 'hi');
        recheckAt = Math.min(recheckAt ?? Infinity, until);
      } else {
        this.hiUntil.delete(id);
        renditions.set(id, 'lo');
      }
    }
    return recheckAt === undefined ? { renditions } : { renditions, recheckAt };
  }
}

/** One second of what the watchers and the page measured, summed over every video being watched. */
export interface HealthSample {
  /** Frames drawn. */
  shown: number;
  /** Frames decoded too late to draw (the clock had moved past them). */
  late: number;
  /** Gaps and catch-ups: objects that never came, or a subscription that fell so far behind it restarted. */
  gaps: number;
  /** Time the main thread spent in long tasks (over 50 ms each). */
  longTaskMs: number;
  /** How long the sample covers. */
  intervalMs: number;
  /** The Compute Pressure API's CPU state, where the browser has it. */
  pressure?: 'nominal' | 'fair' | 'serious' | 'critical';
}

/** Whether a sample says the device or its connection is falling behind, and why. */
export function judgeHealth(s: HealthSample): { bad: boolean; reason?: string } {
  if (s.pressure === 'serious' || s.pressure === 'critical') return { bad: true, reason: `CPU pressure ${s.pressure}` };
  if (s.longTaskMs > 0.3 * s.intervalMs) return { bad: true, reason: `main thread busy ${Math.round((100 * s.longTaskMs) / s.intervalMs)}%` };
  const decoded = s.shown + s.late;
  if (decoded >= 10 && s.late > 0.1 * decoded) return { bad: true, reason: `${s.late} of ${decoded} frames late` };
  if (s.gaps > 0) return { bad: true, reason: `${s.gaps} gap${s.gaps > 1 ? 's' : ''} or catch-up${s.gaps > 1 ? 's' : ''}` };
  return { bad: false };
}

export interface TierControllerOptions {
  floor?: DeviceTier;
  ceiling?: DeviceTier;
  /** How long things must stay bad before stepping down. */
  downAfterMs?: number;
  /** How long things must stay good before stepping up, at first. */
  upAfterMs?: number;
  /** The longest the wait to step up grows to. */
  maxUpAfterMs?: number;
  /** After a step, samples are ignored this long: the switch itself causes a gap and a burst of new keyframes. */
  settleMs?: number;
}

/**
 * Moves the tier from measurements: down one step after about 2 s of bad samples, up one step after 10 s of good ones.
 * A step up that is followed by a step down within the first wait doubles the wait (up to 2 minutes), so a device at
 * the edge doesn't flap.
 */
export class TierController {
  private badSince?: number;
  private goodSince?: number;
  private settleUntil = 0;
  private lastUpAt?: number;
  private readonly floor: number;
  private readonly ceiling: number;
  private readonly downAfterMs: number;
  private readonly baseUpAfterMs: number;
  private readonly maxUpAfterMs: number;
  private readonly settleMs: number;
  upAfterMs: number;

  constructor(public tier: DeviceTier, o: TierControllerOptions = {}) {
    this.floor = TIERS.indexOf(o.floor ?? 'minimal');
    this.ceiling = TIERS.indexOf(o.ceiling ?? 'roomy');
    this.downAfterMs = o.downAfterMs ?? 2000;
    this.upAfterMs = this.baseUpAfterMs = o.upAfterMs ?? 10_000;
    this.maxUpAfterMs = o.maxUpAfterMs ?? 120_000;
    this.settleMs = o.settleMs ?? 3000;
  }

  /** Nothing to measure (no video playing, or the page in the background): start the streaks again. */
  idle() { this.badSince = this.goodSince = undefined; }

  /** Feed one sample. Returns the new tier when it changes. */
  sample(bad: boolean, now: number): DeviceTier | undefined {
    if (now < this.settleUntil) return;
    const i = TIERS.indexOf(this.tier);
    if (bad) {
      this.goodSince = undefined;
      this.badSince ??= now;
      if (now - this.badSince < this.downAfterMs || i <= this.floor) return;
      if (this.lastUpAt !== undefined && now - this.lastUpAt < this.baseUpAfterMs) {
        this.upAfterMs = Math.min(this.upAfterMs * 2, this.maxUpAfterMs);
      }
      this.lastUpAt = undefined;
      return this.step(i - 1, now);
    }
    this.badSince = undefined;
    this.goodSince ??= now;
    if (now - this.goodSince < this.upAfterMs || i >= this.ceiling) return;
    this.lastUpAt = now;
    return this.step(i + 1, now);
  }

  private step(i: number, now: number) {
    this.tier = TIERS[i]!;
    this.badSince = this.goodSince = undefined;
    this.settleUntil = now + this.settleMs;
    return this.tier;
  }
}
