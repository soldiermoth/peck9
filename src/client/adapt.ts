// Picks which video rendition to watch for each player (docs/video-adaptation.md, rollout step 2).
// For now it goes by what the device reports at the start; live network and CPU measurements come later.
import type { RenditionName } from './av/renditions.ts';

/** `roomy`: watch everyone at hi. `constrained`: only the cart in the middle at hi. */
export type DeviceTier = 'roomy' | 'constrained';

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
  if (h.override === 'roomy' || h.override === 'constrained') return h.override;
  if (h.saveData) return 'constrained';
  if (h.effectiveType && ['slow-2g', '2g', '3g'].includes(h.effectiveType)) return 'constrained';
  if (h.cores !== undefined && h.cores <= 2) return 'constrained';
  if (h.memoryGb !== undefined && h.memoryGb <= 2) return 'constrained';
  return 'roomy';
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
