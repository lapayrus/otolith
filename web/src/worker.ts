import { readCString as decodeWasmString } from "./cstring";
import { assetForFile, assetForLanguage, ModelCache } from "./model-cache";
import type { ModelAsset } from "./models";
import type { EngineEvent, WorkerRequest, WorkerResponse } from "./protocol";
import type { Word } from "./types";

const scope = self as unknown as DedicatedWorkerGlobalScope;
const encoder = new TextEncoder();
const SPIN = 2000;

interface WasmExports {
  memory: WebAssembly.Memory;
  tinyasr_alloc(n: number): number;
  tinyasr_dealloc(p: number, n: number): void;
  tinyasr_version(): number;
  tinyasr_load_streamed(
    asr_len: number,
    vad: number,
    vad_len: number,
    err: number,
    err_len: number,
  ): number;
  tinyasr_set_para(m: number, para: number, para_len: number, err: number, err_len: number): number;
  tinyasr_free(m: number): void;
  tinyasr_set_parallel_for(m: number, parallel_for: number, user: number, threads: number): void;
  tinyasr_web_parallel_for?: () => number;
  tinyasr_web_task?: (task: number, ctx: number, i: number) => void;
  tinyasr_clock(): number;
  tinyasr_session_new(
    m: number,
    lang: number,
    clock: number,
    beam: number,
    low_cpu: number,
    err: number,
    err_len: number,
  ): number;
  tinyasr_session_push(s: number, pcm: number, n: number): number;
  tinyasr_session_finish(s: number): number;
  tinyasr_session_free(s: number): void;
  tinyasr_file_new(m: number, lang: number, beam: number, err: number, err_len: number): number;
  tinyasr_file_push(f: number, pcm: number, n: number): void;
  tinyasr_file_finish(f: number): void;
  tinyasr_file_next(f: number): number;
  tinyasr_file_position(f: number): number;
  tinyasr_file_free(f: number): void;
}

interface MtExports extends WasmExports {
  __stack_pointer: WebAssembly.Global;
  __wasm_init_tls(tls: number): void;
  __tls_size: WebAssembly.Global | number;
  __tls_align: WebAssembly.Global | number;
}

let wasm: WasmExports | null = null;
let wasmMemory: WebAssembly.Memory | null = null;
let hostModel: Uint8Array | null = null;
let modelsPtr = 0;
let sessionPtr = 0;
let sessionToken = 0;
let currentLanguage: string | null = null;
let build: "simd" | "relaxed" = "simd";
let threads = 1;

let ctl: Int32Array | null = null;
let runTask: ((task: number, ctx: number, i: number) => void) | null = null;
let helperCount = 0;
let helpers: Worker[] = [];

function post(message: WorkerResponse): void {
  scope.postMessage(message);
}

function hostReadImport(offset: number, dst: number, len: number): number {
  if (!hostModel || !wasmMemory) return 0;
  const end = offset + len;
  if (offset < 0 || end > hostModel.length) return 0;
  if (len === 0) return 1;
  new Uint8Array(wasmMemory.buffer, dst, len).set(hostModel.subarray(offset, end));
  return 1;
}

function nowSeconds(): number {
  return performance.now() / 1000;
}

function parallelFor(n: number, task: number, ctx: number): void {
  if (!ctl || !runTask) throw new Error("parallel_for called without helpers");
  if (Atomics.load(ctl, 6) !== 0) throw new Error("threaded wasm helper failed");
  ctl[1] = n;
  ctl[4] = task;
  ctl[5] = ctx;
  Atomics.store(ctl, 2, 0);
  Atomics.store(ctl, 3, 0);
  Atomics.add(ctl, 0, 1);
  Atomics.notify(ctl, 0);
  let failure: unknown = null;
  for (;;) {
    const i = Atomics.add(ctl, 2, 1);
    if (i >= n) break;
    try {
      runTask(task, ctx, i);
    } catch (error) {
      failure = error;
      Atomics.store(ctl, 6, 1);
      break;
    }
    if (Atomics.load(ctl, 6) !== 0) break;
  }
  for (let k = 0, done = 0; (done = Atomics.load(ctl, 3)) < helperCount; k++) {
    if (k > SPIN) Atomics.wait(ctl, 3, done, 1);
  }
  if (failure) throw failure instanceof Error ? failure : new Error("threaded wasm task failed");
  if (Atomics.load(ctl, 6) !== 0) throw new Error("threaded wasm helper failed");
}

function readCString(ptr: number): string {
  if (!ptr || !wasmMemory) return "";
  return decodeWasmString(new Uint8Array(wasmMemory.buffer), ptr);
}

function withCString<T>(value: string, fn: (ptr: number) => T): T {
  if (!wasm || !wasmMemory) throw new Error("wasm is not loaded");
  const bytes = encoder.encode(value);
  const len = bytes.length + 1;
  const ptr = wasm.tinyasr_alloc(len);
  try {
    const view = new Uint8Array(wasmMemory.buffer, ptr, len);
    view.set(bytes);
    view[bytes.length] = 0;
    return fn(ptr);
  } finally {
    wasm.tinyasr_dealloc(ptr, len);
  }
}

function withSamples<T>(samples: Float32Array, fn: (ptr: number) => T): T {
  if (!wasm || !wasmMemory) throw new Error("wasm is not loaded");
  if (samples.length === 0) return fn(0);
  const bytes = samples.length * 4;
  const ptr = wasm.tinyasr_alloc(bytes);
  try {
    new Float32Array(wasmMemory.buffer, ptr, samples.length).set(samples);
    return fn(ptr);
  } finally {
    wasm.tinyasr_dealloc(ptr, bytes);
  }
}

function globalValue(value: WebAssembly.Global | number): number {
  return typeof value === "number" ? value : value.value;
}

function disposeEngine(): void {
  const currentWasm = wasm;
  if (currentWasm) {
    if (sessionPtr) currentWasm.tinyasr_session_free(sessionPtr);
    if (modelsPtr) currentWasm.tinyasr_free(modelsPtr);
  }
  sessionPtr = 0;
  sessionToken = 0;
  modelsPtr = 0;
  for (const helper of helpers) helper.terminate();
  helpers = [];
  helperCount = 0;
  ctl = null;
  runTask = null;
  wasm = null;
  wasmMemory = null;
  hostModel = null;
  currentLanguage = null;
  threads = 1;
}

async function spawnHelpers(
  module: WebAssembly.Module,
  memory: WebAssembly.Memory,
  exports: MtExports,
  requestedThreads: number,
): Promise<number> {
  const workerCtl = new Int32Array(new SharedArrayBuffer(64));
  ctl = workerCtl;
  runTask = exports.tinyasr_web_task ?? null;
  const helperUrl = new URL("./wasm-helper.js", import.meta.url);
  const count = requestedThreads - 1;
  const STACK = 1 << 20;
  const tlsSize = globalValue(exports.__tls_size);
  const alloc = exports.tinyasr_alloc;
  await new Promise<void>((resolve, reject) => {
    let up = 0;
    let finished = false;
    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(
      () => finish(new Error("threaded wasm helpers did not start in time")),
      10_000,
    );
    for (let k = 0; k < count; k++) {
      const helper = new Worker(helperUrl, { type: "module" });
      helpers.push(helper);
      const failError = (event: ErrorEvent) => {
        event.preventDefault?.();
        finish(new Error(event.message || "threaded wasm helper failed"));
      };
      const failMessage = (event: MessageEvent) => {
        event.preventDefault?.();
        finish(new Error("threaded wasm helper message failed"));
      };
      helper.onerror = failError;
      helper.onmessageerror = failMessage;
      helper.onmessage = () => {
        if (++up === count) finish();
      };
      helper.postMessage({
        module,
        memory,
        ctl: workerCtl,
        top: alloc(STACK) + STACK,
        tls: alloc(tlsSize),
        spin: SPIN,
      });
    }
    if (count === 0) finish();
  });
  for (const helper of helpers) {
    helper.onerror = null;
    helper.onmessageerror = null;
    helper.onmessage = null;
  }
  return helpers.length;
}

async function instantiate(requestedThreads: number): Promise<void> {
  const mt = requestedThreads > 1;
  if (mt) {
    const isolated =
      (scope as unknown as { crossOriginIsolated?: boolean }).crossOriginIsolated === true;
    if (!isolated || typeof SharedArrayBuffer === "undefined") {
      throw new Error(
        "threads require a cross-origin isolated page (COOP/COEP headers and SharedArrayBuffer)",
      );
    }
  }
  const candidates = mt
    ? ["otolith-mt-relaxed.wasm", "otolith-mt.wasm"]
    : ["otolith-relaxed.wasm", "otolith-simd.wasm"];
  let lastError: unknown = null;
  for (const file of candidates) {
    let bytes: ArrayBuffer;
    try {
      const response = await fetch(new URL(`./${file}`, import.meta.url));
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      bytes = await response.arrayBuffer();
    } catch (error) {
      lastError = error;
      continue;
    }
    try {
      const module = await WebAssembly.compile(bytes);
      if (mt) {
        const memory = new WebAssembly.Memory({ initial: 1024, maximum: 16384, shared: true });
        const instance = await WebAssembly.instantiate(module, {
          env: {
            memory,
            now: nowSeconds,
            host_read: hostReadImport,
            parallel_for: parallelFor,
          },
        });
        const exports = instance.exports as unknown as MtExports;
        if (!exports.tinyasr_web_task || !exports.tinyasr_web_parallel_for) {
          throw new Error("not a threaded wasm build");
        }
        helperCount = await spawnHelpers(module, memory, exports, requestedThreads);
        wasm = exports;
        wasmMemory = memory;
        build = file.includes("relaxed") ? "relaxed" : "simd";
        threads = requestedThreads;
        return;
      }
      const instance = await WebAssembly.instantiate(module, {
        env: { now: nowSeconds, host_read: hostReadImport },
      });
      const exports = instance.exports as unknown as WasmExports;
      wasm = exports;
      wasmMemory = exports.memory;
      build = file.includes("relaxed") ? "relaxed" : "simd";
      threads = 1;
      return;
    } catch (error) {
      lastError = error;
      for (const helper of helpers) helper.terminate();
      helpers = [];
      helperCount = 0;
      ctl = null;
      runTask = null;
      wasm = null;
      wasmMemory = null;
    }
  }
  const detail = lastError instanceof Error ? lastError.message : String(lastError);
  throw new Error(mt ? `could not load threaded wasm: ${detail}` : `could not load wasm: ${detail}`);
}

async function loadModelWithProgress(
  cache: ModelCache,
  asset: ModelAsset,
): Promise<Uint8Array> {
  let lastTime = 0;
  let lastLoaded = -1;
  return cache.load(asset, (loaded, total, cached) => {
    const now = performance.now();
    if (!cached && loaded < total && now - lastTime < 100 && loaded - lastLoaded < 1_000_000) {
      return;
    }
    lastTime = now;
    lastLoaded = loaded;
    post({ type: "progress", asset: asset.gzip, loaded, total, cached });
  });
}

async function initModels(
  language: string,
  requestedThreads: number,
  cacheName: string | undefined,
): Promise<void> {
  disposeEngine();
  try {
    const asrAsset = assetForLanguage(language);
    const vadAsset = assetForFile("silero_vad.onnx");
    const paraAsset = assetForFile("tinypar.tpar");
    const requested = Number.isFinite(requestedThreads) ? Math.trunc(requestedThreads) : 1;
    await instantiate(Math.max(1, Math.min(16, requested)));
    const cache = new ModelCache({ cacheName });
    const vadBytes = await loadModelWithProgress(cache, vadAsset);
    const paraBytes = await loadModelWithProgress(cache, paraAsset);
    let asrBytes: Uint8Array | null = await loadModelWithProgress(cache, asrAsset);
    const ex = wasm;
    if (!ex || !wasmMemory) throw new Error("wasm is not loaded");

    const vadPtr = ex.tinyasr_alloc(vadBytes.length);
    new Uint8Array(wasmMemory.buffer, vadPtr, vadBytes.length).set(vadBytes);
    const errPtr = ex.tinyasr_alloc(512);
    const modelBytes = asrBytes;
    hostModel = modelBytes;
    let loaded = 0;
    let reason = "";
    try {
      loaded = ex.tinyasr_load_streamed(
        modelBytes.length,
        vadPtr,
        vadBytes.length,
        errPtr,
        512,
      );
      if (!loaded) reason = readCString(errPtr);
    } finally {
      ex.tinyasr_dealloc(vadPtr, vadBytes.length);
      ex.tinyasr_dealloc(errPtr, 512);
      hostModel = null;
      asrBytes = null;
    }
    if (!loaded) throw new Error(reason || "could not load model");
    modelsPtr = loaded;

    if (paraBytes.length > 0) {
      const paraPtr = ex.tinyasr_alloc(paraBytes.length);
      new Uint8Array(wasmMemory.buffer, paraPtr, paraBytes.length).set(paraBytes);
      const paraErrPtr = ex.tinyasr_alloc(512);
      let ok = 0;
      let paraReason = "";
      try {
        ok = ex.tinyasr_set_para(modelsPtr, paraPtr, paraBytes.length, paraErrPtr, 512);
        if (!ok) paraReason = readCString(paraErrPtr);
      } finally {
        ex.tinyasr_dealloc(paraPtr, paraBytes.length);
        ex.tinyasr_dealloc(paraErrPtr, 512);
      }
      if (!ok) throw new Error(paraReason || "could not load paragraph model");
    }

    if (threads > 1) {
      const parallel = ex.tinyasr_web_parallel_for?.();
      if (parallel === undefined) throw new Error("threaded wasm has no parallel_for");
      ex.tinyasr_set_parallel_for(modelsPtr, parallel, 0, threads);
    }
    currentLanguage = language;
  } catch (error) {
    disposeEngine();
    throw error;
  }
}

function parseEvents(ptr: number): EngineEvent[] {
  const text = readCString(ptr);
  if (!text) return [];
  return JSON.parse(text) as EngineEvent[];
}

function startSession(language: string, beam: number): void {
  if (!wasm || !modelsPtr) throw new Error("model is not loaded");
  if (sessionPtr) {
    wasm.tinyasr_session_free(sessionPtr);
    sessionPtr = 0;
    sessionToken = 0;
  }
  const b = Math.max(1, Math.min(32, Math.trunc(beam) || 1));
  withCString(language, (langPtr) => {
    const errPtr = wasm!.tinyasr_alloc(512);
    let session = 0;
    let reason = "";
    try {
      session = wasm!.tinyasr_session_new(
        modelsPtr,
        langPtr,
        wasm!.tinyasr_clock(),
        b,
        0,
        errPtr,
        512,
      );
      if (!session) reason = readCString(errPtr);
    } finally {
      wasm!.tinyasr_dealloc(errPtr, 512);
    }
    if (!session) throw new Error(reason || "could not start recognition");
    sessionPtr = session;
  });
}

function pushSession(sessionId: number, samples: Float32Array): void {
  if (!wasm || !sessionPtr || sessionId !== sessionToken || samples.length === 0) return;
  withSamples(samples, (ptr) => {
    const events = parseEvents(wasm!.tinyasr_session_push(sessionPtr, ptr, samples.length));
    if (events.length) post({ type: "events", sessionId, events });
  });
}

function stopSession(id: number, sessionId: number): void {
  if (sessionId !== sessionToken) {
    post({ type: "finished", id, sessionId, events: [] });
    return;
  }
  if (!wasm || !sessionPtr) {
    sessionToken = 0;
    post({ type: "finished", id, sessionId, events: [] });
    return;
  }
  const session = sessionPtr;
  sessionPtr = 0;
  sessionToken = 0;
  let events: EngineEvent[] = [];
  try {
    events = parseEvents(wasm.tinyasr_session_finish(session));
  } finally {
    wasm.tinyasr_session_free(session);
  }
  post({ type: "finished", id, sessionId, events });
}

function transcribeFile(id: number, language: string, beam: number, samples: Float32Array): void {
  if (!wasm || !modelsPtr) throw new Error("model is not loaded");
  const b = Math.max(1, Math.min(32, Math.trunc(beam) || 1));
  const totalSeconds = samples.length / 16_000;
  let filePtr = 0;
  withCString(language, (langPtr) => {
    const errPtr = wasm!.tinyasr_alloc(512);
    let reason = "";
    try {
      filePtr = wasm!.tinyasr_file_new(modelsPtr, langPtr, b, errPtr, 512);
      if (!filePtr) reason = readCString(errPtr);
    } finally {
      wasm!.tinyasr_dealloc(errPtr, 512);
    }
    if (!filePtr) throw new Error(reason || "could not start recognition");
  });

  const words: Word[] = [];
  const drain = () => {
    for (;;) {
      const jsonPtr = wasm!.tinyasr_file_next(filePtr);
      if (!jsonPtr) break;
      const text = readCString(jsonPtr);
      if (!text) continue;
      const piece = JSON.parse(text) as Word[];
      words.push(...piece);
      const position = wasm!.tinyasr_file_position(filePtr);
      const progress =
        totalSeconds > 0 ? Math.max(0, Math.min(1, position / totalSeconds)) : 1;
      post({ type: "file-words", id, words: words.slice(), progress });
    }
  };

  try {
    const CHUNK = 64_000;
    for (let offset = 0; offset < samples.length; offset += CHUNK) {
      const end = Math.min(samples.length, offset + CHUNK);
      const chunk = samples.subarray(offset, end);
      withSamples(chunk, (ptr) => wasm!.tinyasr_file_push(filePtr, ptr, chunk.length));
      drain();
    }
    wasm.tinyasr_file_finish(filePtr);
    drain();
    post({ type: "file-done", id, words: words.slice() });
  } finally {
    wasm.tinyasr_file_free(filePtr);
  }
}

scope.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const message = ev.data;
  try {
    switch (message.type) {
      case "init": {
        try {
          await initModels(message.language, message.threads, message.cacheName);
          post({
            type: "ready",
            id: message.id,
            language: message.language,
            build,
            threads,
            memoryBytes: wasmMemory?.buffer.byteLength ?? 0,
          });
        } catch (error) {
          disposeEngine();
          throw error;
        }
        break;
      }
      case "session-start": {
        startSession(message.language, message.beam);
        sessionToken = message.id;
        currentLanguage = message.language;
        post({ type: "session-started", id: message.id });
        break;
      }
      case "session-push": {
        try {
          pushSession(message.sessionId, message.samples);
        } catch (error) {
          if (wasm && sessionPtr) {
            const session = sessionPtr;
            sessionPtr = 0;
            sessionToken = 0;
            try {
              wasm.tinyasr_session_free(session);
            } catch {}
          }
          throw error;
        }
        break;
      }
      case "session-stop": {
        stopSession(message.id, message.sessionId);
        break;
      }
      case "transcribe-file": {
        currentLanguage = message.language;
        transcribeFile(message.id, message.language, message.beam, message.samples);
        break;
      }
      case "stats": {
        post({
          type: "stats",
          id: message.id,
          language: currentLanguage ?? "",
          build,
          threads,
          memoryBytes: wasmMemory?.buffer.byteLength ?? 0,
        });
        break;
      }
    }
  } catch (error) {
    const messageText = error instanceof Error ? error.message : String(error);
    post({
      type: "error",
      id: "id" in message ? message.id : undefined,
      message: messageText,
    });
  }
};
