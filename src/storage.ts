// Where games are saved between turns.
// - Upstash Redis (free tier) when UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN are set. Use this on hosts
//   whose disk is wiped on restart, like Render's free plan.
// - Otherwise JSON files in DATA_DIR.

import { readFile, writeFile, mkdir, rename, readdir } from 'node:fs/promises';
import path from 'node:path';

export interface Store {
  name: string;
  loadAll(): Promise<string[]>; // raw JSON documents
  save(id: string, json: string): Promise<void>;
}

const KEEP_SECONDS = 120 * 24 * 3600; // games untouched for ~4 months are forgotten

export function upstashStore(url: string, token: string): Store {
  const call = async (...cmd: (string | number)[]) => {
    const res = await fetch(url.replace(/\/$/, ''), {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(cmd),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.error) throw new Error(`Upstash ${cmd[0]} failed: ${body.error ?? res.status}`);
    return body.result;
  };
  return {
    name: 'Upstash Redis',
    async loadAll() {
      const ids: string[] = await call('SMEMBERS', 'p9:games');
      if (!ids.length) return [];
      const docs: (string | null)[] = await call('MGET', ...ids.map((id) => `p9:game:${id}`));
      const gone = ids.filter((_, i) => docs[i] === null);
      if (gone.length) await call('SREM', 'p9:games', ...gone); // expired
      return docs.filter((d): d is string => d !== null);
    },
    async save(id, json) {
      await call('SET', `p9:game:${id}`, json, 'EX', KEEP_SECONDS);
      await call('SADD', 'p9:games', id);
    },
  };
}

export function fileStore(dir: string): Store {
  return {
    name: `files in ${dir}`,
    async loadAll() {
      await mkdir(dir, { recursive: true });
      const out: string[] = [];
      for (const f of await readdir(dir)) if (f.endsWith('.json')) out.push(await readFile(path.join(dir, f), 'utf8'));
      return out;
    },
    async save(id, json) {
      await mkdir(dir, { recursive: true });
      const file = path.join(dir, `${id}.json`);
      await writeFile(file + '.tmp', json);
      await rename(file + '.tmp', file);
    },
  };
}

export function storeFromEnv(defaultDir: string): Store {
  const url = process.env.UPSTASH_REDIS_REST_URL, token = process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? upstashStore(url, token) : fileStore(process.env.DATA_DIR || defaultDir);
}
