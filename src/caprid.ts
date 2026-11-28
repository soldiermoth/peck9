// Live state over Caprid. The dealer publishes each game's public state on
//   <namespace>/games/<gameId>/state
// as a "document" track: every new subscriber immediately gets the latest state,
// and every update is pushed to everyone watching. Players only ever get read tokens.

import { SignJWT, base64url } from 'jose';

export interface CapridConfig { namespace: string; signingKey: { kid: string; k: string }; url?: string }

export function capridConfigFromEnv(): CapridConfig | null {
  const namespace = process.env.CAPRID_NAMESPACE;
  const raw = process.env.CAPRID_SIGNING_KEY;
  if (!namespace || !raw) return null;
  return { namespace, signingKey: JSON.parse(raw), url: process.env.CAPRID_RELAY_URL || undefined };
}

async function sign(cfg: CapridConfig, claims: { root: string; get?: string[]; put?: string[] }, ttl = '1h') {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'HS256', typ: 'JWT', kid: cfg.signingKey.kid })
    .setIssuedAt()
    .setExpirationTime(ttl)
    .sign(base64url.decode(cfg.signingKey.k));
}

/**
 * A token for one game, handed to browsers: read everything in the game (state + everyone's cameras),
 * and, for a verified player, publish only their own camera at <gameId>/cams/<playerId>.
 */
export function viewerToken(cfg: CapridConfig, gameId: string, playerId: string | null = null) {
  const claims: { root: string; get: string[]; put?: string[] } = { root: `${cfg.namespace}/games`, get: [gameId] };
  if (playerId) claims.put = [`${gameId}/cams/${playerId}`];
  return sign(cfg, claims);
}

interface Live { doc: { update(b: ArrayBufferView): void }; close(): Promise<void>; lastUsed: number }

export class CapridBroadcaster {
  private live = new Map<string, Promise<Live>>();
  private enc = new TextEncoder();

  constructor(private cfg: CapridConfig) {
    setInterval(() => this.sweep(), 10 * 60_000).unref();
  }

  async publish(gameId: string, state: unknown) {
    const bytes = this.enc.encode(JSON.stringify(state));
    let p = this.live.get(gameId);
    if (!p) {
      p = this.open(gameId, bytes);
      this.live.set(gameId, p);
      p.catch((e) => { console.error(`[caprid] ${gameId}:`, e); this.live.delete(gameId); });
    }
    const l = await p;
    l.lastUsed = Date.now();
    l.doc.update(bytes);
  }

  private async open(gameId: string, first: Uint8Array): Promise<Live> {
    // Loaded lazily so the server still runs (in fallback mode) without the native QUIC addon.
    // WebSocket (TCP 443) works on every host; set CAPRID_TRANSPORT=quic to use native QUIC where UDP is allowed.
    const quic = process.env.CAPRID_TRANSPORT === 'quic';
    const { connectSupervisedPublisher } = quic ? await import('@caprid/relay/node') : await import('@caprid/relay');
    const createTransport = quic ? undefined : (await import('@caprid/relay-websocket')).createWebSocketTransport();
    const { createDocumentService } = await import('@caprid/relay/media');
    const publisher = await connectSupervisedPublisher({
      url: this.cfg.url,
      namespace: ['games', gameId],
      ...(createTransport ? { createTransport } : {}),
      getToken: () => sign(this.cfg, { root: this.cfg.namespace, put: [''], get: [''] }),
      onStatus: (s, err) => console.log(`[caprid] ${gameId} publisher ${s}`, err ?? ''),
    });
    const doc = createDocumentService(publisher.registerTrack({ track: 'state' }), first);
    const stop = new AbortController();
    doc.serve({ signal: stop.signal }).catch((e) => { if (!stop.signal.aborted) console.error('[caprid] serve', e); });
    return { doc, lastUsed: Date.now(), close: async () => { stop.abort(); await publisher.close(); } };
  }

  /** Close publishers for games idle for 2 hours; they reopen on the next move. */
  private async sweep() {
    for (const [id, p] of this.live) {
      const l = await p.catch(() => null);
      if (l && Date.now() - l.lastUsed > 2 * 3600_000) { this.live.delete(id); await l.close().catch(() => {}); }
    }
  }
}
