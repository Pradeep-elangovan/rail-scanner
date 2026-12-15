'use strict';

// Small cache with a TTL. Uses Upstash Redis (REST API, no dependency) when
// UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN are set, otherwise memory.
// Memory only helps within one warm serverless instance, so on Vercel use Redis.

const DEFAULT_TTL_SECONDS = 10 * 60;

function memoryCache(ttl = DEFAULT_TTL_SECONDS) {
  const store = new Map();
  return {
    kind: 'memory',
    async get(key) {
      const hit = store.get(key);
      if (!hit) return undefined;
      if (hit.expires < Date.now()) {
        store.delete(key);
        return undefined;
      }
      return hit.value;
    },
    async set(key, value, ttlSeconds = ttl) {
      store.set(key, { value, expires: Date.now() + ttlSeconds * 1000 });
      if (store.size > 20000) store.delete(store.keys().next().value);
    },
  };
}

function upstashCache(url, token, ttl = DEFAULT_TTL_SECONDS) {
  async function call(command) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(command),
    });
    if (!res.ok) throw new Error(`Upstash responded ${res.status}`);
    return (await res.json()).result;
  }
  return {
    kind: 'upstash',
    async get(key) {
      try {
        const raw = await call(['GET', key]);
        return raw == null ? undefined : JSON.parse(raw);
      } catch {
        return undefined; // a cache failure should never fail a search
      }
    },
    async set(key, value, ttlSeconds = ttl) {
      try {
        await call(['SET', key, JSON.stringify(value), 'EX', String(ttlSeconds)]);
      } catch {
        /* ignore */
      }
    },
  };
}

function createCache(env = process.env) {
  if (env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN) {
    return upstashCache(env.UPSTASH_REDIS_REST_URL, env.UPSTASH_REDIS_REST_TOKEN);
  }
  return memoryCache();
}

module.exports = { createCache, memoryCache, upstashCache };
