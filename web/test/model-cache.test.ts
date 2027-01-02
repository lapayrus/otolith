import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";

import { gunzip, ModelCache, sha256Hex, type ModelAsset } from "../dist/index.js";

class FakeCache {
  readonly entries = new Map<string, Response>();
  async match(url: string): Promise<Response | undefined> {
    return this.entries.get(String(url))?.clone();
  }
  async put(url: string, response: Response): Promise<void> {
    this.entries.set(String(url), response.clone());
  }
  async delete(url: string): Promise<boolean> {
    return this.entries.delete(String(url));
  }
}

class FakeCacheStorage {
  readonly cache = new FakeCache();
  async open(): Promise<FakeCache> {
    return this.cache;
  }
}

async function pinnedAsset(payload: string): Promise<{ asset: ModelAsset; gzip: Uint8Array }> {
  const gzip = new Uint8Array(gzipSync(Buffer.from(payload)));
  return {
    asset: {
      file: "sample.tzf",
      gzip: "sample.tzf.gz",
      compressed_size: gzip.length,
      sha256: await sha256Hex(gzip),
    },
    gzip,
  };
}

function responseFor(body: Uint8Array, status = 200): Response {
  return new Response(body as unknown as BodyInit, {
    status,
    headers: { "content-type": "application/gzip" },
  });
}

test("gunzip decompresses pinned archives", async () => {
  const text = "hello model bytes";
  const gzip = new Uint8Array(gzipSync(Buffer.from(text)));
  assert.equal(new TextDecoder().decode(await gunzip(gzip)), text);
});

test("model cache downloads once, verifies, caches compressed bytes and decompresses", async () => {
  const { asset, gzip } = await pinnedAsset("recognizer");
  const storage = new FakeCacheStorage();
  let fetches = 0;
  const fetcher = async () => {
    fetches++;
    return responseFor(gzip);
  };
  const cache = new ModelCache({
    cacheStorage: storage as unknown as CacheStorage,
    fetcher: fetcher as typeof fetch,
  });

  const progress: [number, number, boolean][] = [];
  const first = await cache.load(asset, (loaded, total, cached) => {
    progress.push([loaded, total, cached]);
  });
  assert.equal(new TextDecoder().decode(first), "recognizer");
  assert.equal(fetches, 1);
  assert.equal(storage.cache.entries.size, 1);
  assert.equal(progress.at(-1)?.[2], false);

  const second = await cache.load(asset, (loaded, total, cached) => {
    progress.push([loaded, total, cached]);
  });
  assert.equal(new TextDecoder().decode(second), "recognizer");
  assert.equal(fetches, 1);
  assert.equal(progress.at(-1)?.[2], true);
  assert.equal(progress.at(-1)?.[0], asset.compressed_size);
});

test("tampered downloads are refused and a tampered cached model is replaced", async () => {
  const { asset, gzip } = await pinnedAsset("recognizer");
  const storage = new FakeCacheStorage();
  const baseOptions = {
    cacheStorage: storage as unknown as CacheStorage,
    fetcher: (async () => responseFor(gzip)) as typeof fetch,
  };

  const badSize = new ModelCache({
    cacheStorage: null,
    fetcher: (async () => responseFor(new Uint8Array(asset.compressed_size - 1))) as typeof fetch,
  });
  await assert.rejects(badSize.load(asset), /size/);

  const badHash = new ModelCache({
    cacheStorage: null,
    fetcher: (async () => responseFor(gzip.map((byte) => byte ^ 0xff))) as typeof fetch,
  });
  await assert.rejects(badHash.load(asset), /SHA-256/);

  const good = new ModelCache(baseOptions);
  await good.load(asset);
  const key = [...storage.cache.entries.keys()][0]!;
  const corrupted = new Uint8Array(asset.compressed_size);
  storage.cache.entries.set(key, responseFor(corrupted));
  assert.deepEqual(await good.load(asset), await gunzip(gzip));
  const stored = new Uint8Array(await storage.cache.entries.get(key)!.clone().arrayBuffer());
  assert.deepEqual(stored, new Uint8Array(gzip), "the damaged copy was replaced");

  storage.cache.entries.set(key, responseFor(corrupted));
  const offline = new ModelCache({
    ...baseOptions,
    fetcher: (async () => responseFor(corrupted)) as typeof fetch,
  });
  await assert.rejects(offline.load(asset), /SHA-256/, "damaged bytes are never returned");
});

test("blocked or full Cache Storage falls back to the verified download", async () => {
  const { asset, gzip } = await pinnedAsset("recognizer");
  const blockedOpen = {
    open: async () => {
      throw new Error("SecurityError: storage blocked");
    },
  } as unknown as CacheStorage;
  const blocked = new ModelCache({
    cacheStorage: blockedOpen,
    fetcher: (async () => responseFor(gzip)) as typeof fetch,
  });
  assert.equal(new TextDecoder().decode(await blocked.load(asset)), "recognizer");

  const failingCache = {
    async match() {
      throw new Error("storage read failed");
    },
    async put() {
      throw new Error("QuotaExceededError");
    },
  };
  const full = new ModelCache({
    cacheStorage: {
      open: async () => failingCache,
    } as unknown as CacheStorage,
    fetcher: (async () => responseFor(gzip)) as typeof fetch,
  });
  assert.equal(new TextDecoder().decode(await full.load(asset)), "recognizer");
});
