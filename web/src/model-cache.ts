import { catalog, type ModelAsset } from "./models";

export const DEFAULT_CACHE_NAME = "otolith-models-v1";

export function normalizeLanguage(language: string): string {
  return language.trim().replace(/_/g, "-").toLowerCase();
}

const LANGUAGE_ALIASES: Record<string, string> = {
  ckb: "ku-Sorani",
  kmr: "ku-Kurmanji",
  nn: "no-Nynorsk",
};

function acceptedByCodes(codes: string[], language: string): boolean {
  const wanted = normalizeLanguage(language);
  return codes.some((code) => {
    const normalized = normalizeLanguage(code);
    return normalized === wanted || normalized.split("-")[0] === wanted;
  });
}

function resolveLanguage(language: string): { asset: ModelAsset; engineLanguage: string } {
  const normalized = normalizeLanguage(language);
  let file: string | undefined;
  for (const [code, assetFile] of Object.entries(catalog.language_models)) {
    if (normalizeLanguage(code) === normalized) {
      file = assetFile;
      break;
    }
  }
  if (!file) {
    throw new Error(`language ${JSON.stringify(language)} is not supported by models.json`);
  }
  const asset = assetForFile(file);
  const engine = LANGUAGE_ALIASES[normalized] ?? normalized;
  if (!acceptedByCodes(asset.languages ?? [], engine)) {
    throw new Error(
      `language ${JSON.stringify(language)} is not accepted by model ${asset.file}`,
    );
  }
  return { asset, engineLanguage: engine };
}

/** Find the recognizer asset for a language code in the pinned catalog. */
export function assetForLanguage(language: string): ModelAsset {
  return resolveLanguage(language).asset;
}

/** The language code to pass to the engine for a catalog language code (aliases mapped). */
export function engineLanguage(language: string): string {
  return resolveLanguage(language).engineLanguage;
}

/** Find a pinned asset by its uncompressed file name (for example silero_vad.onnx). */
export function assetForFile(file: string): ModelAsset {
  for (const asset of Object.values(catalog.assets)) {
    if (asset.file === file) return asset;
  }
  throw new Error(`model asset ${JSON.stringify(file)} is missing from models.json`);
}

/** Pinned download URL for an asset's compressed archive. */
export function assetUrl(asset: ModelAsset): string {
  return `${catalog.source.replace(/\/$/, "")}/resolve/${catalog.revision}/models/${asset.gzip}`;
}

export async function sha256Hex(data: Uint8Array, subtle = globalThis.crypto.subtle): Promise<string> {
  const digest = await subtle.digest("SHA-256", data as unknown as BufferSource);
  let hex = "";
  for (const byte of new Uint8Array(digest)) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

export async function gunzip(compressed: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([compressed as unknown as BlobPart])
    .stream()
    .pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export interface ModelCacheOptions {
  cacheName?: string;
  cacheStorage?: CacheStorage | null;
  fetcher?: typeof fetch;
}

export type CacheProgress = (loaded: number, total: number, cached: boolean) => void;

/**
 * Downloads pinned model archives from the Hugging Face CDN, verifies their exact
 * size and SHA-256, caches the verified compressed bytes in Cache Storage (once
 * per asset/language), and decompresses them for the worker.
 */
export class ModelCache {
  readonly cacheName: string;
  private readonly cacheStorage: CacheStorage | null;
  private readonly fetcher: typeof fetch;

  constructor(options: ModelCacheOptions = {}) {
    this.cacheName = options.cacheName ?? DEFAULT_CACHE_NAME;
    this.cacheStorage =
      options.cacheStorage === undefined ? (globalThis.caches ?? null) : options.cacheStorage;
    this.fetcher = options.fetcher ?? globalThis.fetch.bind(globalThis);
  }

  async load(asset: ModelAsset, onProgress?: CacheProgress): Promise<Uint8Array> {
    const url = assetUrl(asset);
    let cache: Cache | null = null;
    if (this.cacheStorage) {
      try {
        cache = await this.cacheStorage.open(this.cacheName);
      } catch {
        // Blocked storage is best effort: a verified download still works without the cache.
        cache = null;
      }
    }
    let compressed: Uint8Array | undefined;

    if (cache) {
      let hit: Response | undefined;
      try {
        hit = await cache.match(url);
      } catch {
        hit = undefined;
      }
      if (hit) {
        let bytes: Uint8Array | undefined;
        try {
          bytes = new Uint8Array(await hit.arrayBuffer());
        } catch {
          bytes = undefined;
        }
        if (bytes) {
          if (bytes.length !== asset.compressed_size) {
            throw new Error(
              `cached model ${asset.gzip}: size ${bytes.length} does not match pinned ${asset.compressed_size}; refusing tampered or corrupt model`,
            );
          }
          const digest = await sha256Hex(bytes);
          if (digest !== asset.sha256) {
            throw new Error(
              `cached model ${asset.gzip}: SHA-256 ${digest} does not match pinned ${asset.sha256}; refusing tampered or corrupt model`,
            );
          }
          onProgress?.(asset.compressed_size, asset.compressed_size, true);
          compressed = bytes;
        }
      }
    }

    if (!compressed) {
      const response = await this.fetcher(url);
      if (!response.ok) {
        throw new Error(`download ${url}: HTTP ${response.status}`);
      }
      const length = response.headers.get("content-length");
      if (length !== null && Number(length) !== asset.compressed_size) {
        throw new Error(
          `download ${url}: size ${length} does not match pinned ${asset.compressed_size}; refusing tampered model`,
        );
      }
      compressed = await readExact(response, asset.compressed_size, (loaded) => {
        onProgress?.(loaded, asset.compressed_size, false);
      });
      const digest = await sha256Hex(compressed);
      if (digest !== asset.sha256) {
        throw new Error(
          `download ${url}: SHA-256 ${digest} does not match pinned ${asset.sha256}; refusing tampered model`,
        );
      }
      onProgress?.(asset.compressed_size, asset.compressed_size, false);
      if (cache) {
        try {
          await cache.put(
            url,
            new Response(compressed as unknown as BodyInit, {
              headers: { "content-type": "application/gzip" },
            }),
          );
        } catch {
          // Full or blocked Cache Storage is best effort; the verified bytes are used anyway.
        }
      }
    }

    return gunzip(compressed);
  }
}

async function readExact(
  response: Response,
  expected: number,
  progress: (loaded: number) => void,
): Promise<Uint8Array> {
  const out = new Uint8Array(expected);
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length !== expected) {
      throw new Error(`download size ${bytes.length} does not match pinned ${expected}`);
    }
    progress(bytes.length);
    return bytes;
  }
  const reader = response.body.getReader();
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (loaded + value.length > expected) {
      await reader.cancel();
      throw new Error(`download is larger than pinned size ${expected}`);
    }
    out.set(value, loaded);
    loaded += value.length;
    progress(loaded);
  }
  if (loaded !== expected) {
    throw new Error(`download size ${loaded} does not match pinned ${expected}`);
  }
  return out;
}
