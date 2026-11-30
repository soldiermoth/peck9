const BASE = process.argv[2] ?? 'https://play-nine-9osr.onrender.com';
const post = async (p: string, b: unknown) => { const r = await fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); const j = await r.json(); if (!r.ok) throw new Error(p + ' ' + JSON.stringify(j)); return j; };
const get = async (p: string) => (await fetch(BASE + p)).json();
const a = await post('/api/games', { name: 'ProbeA', rules: { holes: 3 } });
const b = await post(`/api/games/${a.gameId}/join`, { name: 'ProbeB' });
const live = await get(`/api/games/${a.gameId}/live?playerId=${b.playerId}&secret=${b.secret}`);
console.log('mode', live.mode);
const { connectSupervisedSubscriber, readJSON } = await import('@caprid/relay');
const { withWebSocketFallback } = await import('@caprid/relay-websocket');
const seen: number[] = []; const t0 = Date.now(); let tMove = 0;
const sub = await connectSupervisedSubscriber({ url: live.url, createTransport: withWebSocketFallback(), getToken: async () => live.token });
sub.want('state', { namespace: live.namespace, track: live.track, generations: true }, {
  onObject: (o: any) => { if (o.status === 'normal') { const v = readJSON(o) as any; seen.push(v.version); console.log(`caprid v${v.version} phase=${v.phase} +${Date.now() - (tMove || t0)}ms`); } },
});
await new Promise((r) => setTimeout(r, 2000));
tMove = Date.now();
await post(`/api/games/${a.gameId}/start`, a);
await new Promise((r) => setTimeout(r, 2000));
const s = await get(`/api/games/${a.gameId}/state`);
tMove = Date.now();
await post(`/api/games/${a.gameId}/move`, { ...a, v: s.version, move: { t: 'flip', idx: 0 } });
await new Promise((r) => setTimeout(r, 2500));
console.log('versions over caprid:', seen.join(','));
sub.close(); process.exit(seen.length >= 2 ? 0 : 1);
