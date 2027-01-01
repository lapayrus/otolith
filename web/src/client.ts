import {
  checkAudioFileLimits,
  decodeAudioFileContents,
  DEFAULT_MAX_FILE_SECONDS,
  formatWords,
} from "./audio";
import { assetForLanguage, engineLanguage } from "./model-cache";
import type { EngineEvent, WorkerRequest, WorkerResponse } from "./protocol";
import type {
  ClientOptions,
  ClientState,
  Transcript,
  Word,
  WorkerStats,
} from "./types";

const DEFAULT_IDLE_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_FILE_BYTES = 104_857_600;
const MAX_PENDING_MIC_SAMPLES = 16_000 * 15;

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface MicStartSlot {
  released: boolean;
  closeToken: number;
}

interface OpenMic {
  context: AudioContext;
  stop(): Promise<void>;
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

async function openMicrophone(
  context: AudioContext,
  onChunk: (samples: Float32Array) => void,
): Promise<OpenMic> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  try {
    const workletUrl = new URL("./mic-worklet.js", import.meta.url);
    await context.audioWorklet.addModule(workletUrl.href);
    const source = context.createMediaStreamSource(stream);
    const node = new AudioWorkletNode(context, "otolith-mic");
    let flushResolve: (() => void) | null = null;
    node.port.onmessage = (event: MessageEvent<Float32Array | "flushed">) => {
      if (event.data === "flushed") {
        const resolve = flushResolve;
        flushResolve = null;
        resolve?.();
        return;
      }
      onChunk(event.data);
    };
    source.connect(node);
    node.connect(context.destination);
    if (context.state === "suspended") await context.resume();
    let stopPromise: Promise<void> | null = null;
    return {
      context,
      stop: () => {
        if (!stopPromise) {
          stopPromise = (async () => {
            try {
              source.disconnect();
            } catch {}
            const flushed = new Promise<void>((resolve) => {
              const timer = setTimeout(() => {
                flushResolve = null;
                resolve();
              }, 500);
              flushResolve = () => {
                clearTimeout(timer);
                resolve();
              };
            });
            node.port.postMessage("flush");
            await flushed;
            node.port.onmessage = null;
            try {
              node.disconnect();
            } catch {}
            for (const track of stream.getTracks()) track.stop();
            await context.close().catch(() => {});
          })();
        }
        return stopPromise;
      },
    };
  } catch (error) {
    for (const track of stream.getTracks()) track.stop();
    throw error;
  }
}

/**
 * Browser transcription client. It spawns the wasm engine in a Web Worker
 * (and terminates it after `idleTimeoutMs` without work to release memory),
 * decodes audio in the page, and streams 16 kHz mono samples to the worker.
 */
export class OtolithClient {
  private readonly options: ClientOptions;
  private readonly beam: number;
  private readonly threads: number;
  private readonly idleTimeoutMs: number;
  private readonly maxFileSeconds: number;
  private readonly maxFileBytes: number;
  private readonly cacheName: string | undefined;

  private worker: Worker | null = null;
  private workerLanguage: string | null = null;
  private workerReady = false;
  private workerStats: WorkerStats | null = null;
  private initPromise: Promise<WorkerStats> | null = null;
  private initLanguage: string | null = null;

  private readonly pending = new Map<number, Pending>();
  private nextId = 1;

  private mic: OpenMic | null = null;
  private micContext: AudioContext | null = null;
  private micActive = false;
  private micReady = false;
  private micGeneration = 0;
  private micStopPromise: Promise<Transcript> | null = null;
  private micStopCount = 0;
  private micDraining = false;
  private micStartSlot: MicStartSlot | null = null;
  private micSessionId: number | null = null;
  private pendingMicChunks: Float32Array[] = [];
  private pendingMicSamples = 0;

  private finalWords: Word[] = [];
  private openWords: Word[] = [];
  private tailWords: Word[] = [];
  private transcriptLanguage = "";
  private lastLanguage = "";
  private languageEpoch = 0;
  private lastReportedError: Error | null = null;
  private operationEpoch = 0;
  private operationError: Error | null = null;
  private state: ClientState = "idle";
  private transcribingFile = false;
  private closeCount = 0;

  private inFlight = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: ClientOptions = {}) {
    this.options = options;
    this.beam = options.beam ?? 1;
    const requestedThreads = options.threads ?? 1;
    const finiteThreads = Number.isFinite(requestedThreads) ? Math.trunc(requestedThreads) : 1;
    this.threads = Math.max(1, Math.min(16, finiteThreads));
    this.idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.maxFileSeconds = options.maxFileSeconds ?? DEFAULT_MAX_FILE_SECONDS;
    this.maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.cacheName = options.cacheName;
  }

  /** The current transcript, including any open partial words. */
  get transcript(): Transcript {
    return this.makeTranscript();
  }

  /** Load the model for `language` in the worker (from Cache Storage when cached). */
  async prepare(language: string): Promise<WorkerStats> {
    const closeToken = this.closeCount;
    if (this.micActive || this.mic) {
      throw new Error("stop the microphone before changing the model");
    }
    if (this.transcribingFile) {
      throw new Error("wait for the file transcription to finish before changing the model");
    }
    if (this.micStopPromise) await this.micStopPromise.catch(() => {});
    if (closeToken !== this.closeCount) throw new Error("client closed");
    if (this.micActive || this.mic) {
      throw new Error("stop the microphone before changing the model");
    }
    if (this.transcribingFile) {
      throw new Error("wait for the file transcription to finish before changing the model");
    }
    this.inFlight++;
    this.clearIdleTimer();
    try {
      const languageEpoch = this.languageEpoch;
      this.emitState("preparing");
      if (closeToken !== this.closeCount) throw new Error("client closed");
      const stats = await this.loadWorker(language, closeToken);
      if (closeToken !== this.closeCount) throw new Error("client closed");
      if (languageEpoch === this.languageEpoch) this.lastLanguage = language;
      if (this.inFlight === 1) this.emitState("ready");
      return stats;
    } catch (error) {
      const err = asError(error);
      if (closeToken === this.closeCount) this.reportFailure(err);
      throw err;
    } finally {
      this.finishOperation(closeToken);
    }
  }

  /** Start live microphone transcription. Call from a user gesture so the browser allows audio. */
  async startMicrophone(language: string): Promise<void> {
    if (this.micActive) throw new Error("microphone is already active");
    if (this.transcribingFile) {
      throw new Error("wait for the file transcription to finish before starting the microphone");
    }
    const closeToken = this.closeCount;
    const stopToken = this.micStopCount;
    const sessionLanguage = engineLanguage(language);
    // Create and resume the AudioContext inside the click gesture, before awaiting getUserMedia.
    const context = new AudioContext();
    if (context.state === "suspended") void context.resume().catch(() => {});
    const closeContext = async () => {
      if (this.micContext === context) this.micContext = null;
      await context.close().catch(() => {});
    };
    try {
      if (this.micStopPromise) await this.micStopPromise.catch(() => {});
      if (closeToken !== this.closeCount) throw new Error("client closed");
      if (stopToken !== this.micStopCount) {
        await closeContext();
        return;
      }
      if (this.micActive) throw new Error("microphone is already active");
      if (this.transcribingFile) {
        throw new Error("wait for the file transcription to finish before starting the microphone");
      }
    } catch (error) {
      await closeContext();
      throw error;
    }
    const generation = ++this.micGeneration;
    this.micContext = context;
    this.micActive = true;
    this.micReady = false;
    this.micSessionId = null;
    this.pendingMicChunks = [];
    this.pendingMicSamples = 0;
    const slot: MicStartSlot = { released: false, closeToken };
    this.micStartSlot = slot;
    this.inFlight++;
    this.clearIdleTimer();
    try {
      this.resetTranscript(language);
      if (closeToken !== this.closeCount) throw new Error("client closed");
      if (stopToken !== this.micStopCount) {
        await closeContext();
        return;
      }
      this.emitState("preparing");
      if (closeToken !== this.closeCount) throw new Error("client closed");
    } catch (error) {
      if (generation === this.micGeneration) {
        this.micActive = false;
        this.micReady = false;
      }
      await closeContext();
      this.releaseMicStartSlot(slot);
      throw error;
    }
    await this.runStartMicrophone(
      generation,
      language,
      sessionLanguage,
      context,
      closeToken,
      closeContext,
      slot,
    );
  }

  private async runStartMicrophone(
    generation: number,
    language: string,
    sessionLanguage: string,
    context: AudioContext,
    closeToken: number,
    closeContext: () => Promise<void>,
    slot: MicStartSlot,
  ): Promise<void> {
    const startEpoch = this.operationEpoch;
    let ownedMic: OpenMic | null = null;
    const stopOwned = async () => {
      if (!ownedMic) return;
      const mic = ownedMic;
      ownedMic = null;
      if (this.mic === mic) {
        this.mic = null;
        if (this.micContext === mic.context) this.micContext = null;
      }
      await mic.stop().catch(() => {});
    };
    try {
      await this.loadWorker(language, closeToken);
      if (generation !== this.micGeneration) {
        throw new Error("microphone start cancelled");
      }
      const mic = await openMicrophone(context, (samples) => this.onMicChunk(samples));
      ownedMic = mic;
      if (generation !== this.micGeneration) {
        throw new Error("microphone start cancelled");
      }
      this.mic = mic;
      const id = this.nextId++;
      this.micSessionId = id;
      const started = this.expect<boolean>(id);
      this.worker!.postMessage({
        type: "session-start",
        id,
        language: sessionLanguage,
        beam: this.beam,
      } satisfies WorkerRequest);
      await started;
      if (generation !== this.micGeneration) {
        throw new Error("microphone start cancelled");
      }
      this.micReady = true;
      const buffered = this.pendingMicChunks;
      this.pendingMicChunks = [];
      this.pendingMicSamples = 0;
      for (const chunk of buffered) this.postChunk(chunk);
      this.emitState("listening");
    } catch (error) {
      const err = asError(error);
      if (generation !== this.micGeneration) {
        if (ownedMic) await stopOwned();
        else await closeContext();
        if (closeToken !== this.closeCount) throw new Error("client closed");
        if (startEpoch !== this.operationEpoch) {
          throw this.operationError ?? new Error("worker failed");
        }
        return;
      }
      this.micActive = false;
      this.micReady = false;
      this.pendingMicChunks = [];
      this.pendingMicSamples = 0;
      if (ownedMic) await stopOwned();
      else await closeContext();
      if (generation !== this.micGeneration) {
        if (this.micStartSlot !== slot) this.releaseMicStartSlot(slot);
        if (closeToken !== this.closeCount) throw new Error("client closed");
        if (startEpoch !== this.operationEpoch) {
          throw this.operationError ?? new Error("worker failed");
        }
        return;
      }
      this.releaseMicStartSlot(slot, false);
      this.reportFailure(err);
      this.scheduleIdle();
      throw err;
    } finally {
      if (generation === this.micGeneration) this.releaseMicStartSlot(slot);
    }
  }

  /** Stop the microphone and return the final transcript. */
  stopMicrophone(): Promise<Transcript> {
    this.micStopCount++;
    if (this.micStopPromise) return this.micStopPromise;
    if (!this.micActive && !this.mic) return Promise.resolve(this.transcript);
    const promise = this.doStopMicrophone();
    const tracked = promise.finally(() => {
      if (this.micStopPromise === tracked) {
        this.micStopPromise = null;
        this.scheduleIdle();
      }
    });
    this.micStopPromise = tracked;
    this.clearIdleTimer();
    return tracked;
  }

  private async doStopMicrophone(): Promise<Transcript> {
    const generation = ++this.micGeneration;
    const sessionId = this.micSessionId;
    const startSlot = this.micStartSlot;
    const mic = this.mic;
    const pendingContext = this.micContext;
    this.mic = null;
    this.micActive = false;
    this.micReady = false;
    this.pendingMicChunks = [];
    this.pendingMicSamples = 0;
    try {
      let pendingClose: Promise<void> | null = null;
      if (pendingContext && (!mic || pendingContext !== mic.context)) {
        if (this.micContext === pendingContext) this.micContext = null;
        pendingClose = pendingContext.close().catch(() => {});
      }
      if (mic) {
        this.micDraining = true;
        await mic.stop().catch(() => {});
        this.micDraining = false;
        if (this.micContext === mic.context) this.micContext = null;
      }
      if (pendingClose) await pendingClose;
      if (generation !== this.micGeneration) return this.transcript;
      if (this.worker && this.workerReady) {
        const id = this.nextId++;
        const finished = this.expect<boolean>(id);
        this.worker.postMessage({
          type: "session-stop",
          id,
          sessionId: sessionId ?? 0,
        } satisfies WorkerRequest);
        try {
          await finished;
        } catch (error) {
          if (generation === this.micGeneration && this.state !== "error") {
            const err = asError(error);
            if (this.worker && this.workerReady) this.terminateWorker(err);
            this.reportFailure(err);
          }
        }
      }
    } finally {
      this.micDraining = false;
      if (startSlot) this.releaseMicStartSlot(startSlot);
      if (generation === this.micGeneration) {
        this.micActive = false;
        this.micReady = false;
        this.pendingMicChunks = [];
        this.pendingMicSamples = 0;
        this.micSessionId = null;
        if (
          this.state !== "error" &&
          this.state !== "ready" &&
          this.state !== "idle" &&
          (this.inFlight === 0 || this.state === "listening")
        ) {
          this.emitState(this.worker && this.workerReady ? "ready" : "idle");
        }
        this.scheduleIdle();
      }
    }
    return this.transcript;
  }

  /** Decode a file at 16 kHz mono and transcribe it with the worker's full-context pass. */
  async transcribeFile(file: Blob, language: string): Promise<Transcript> {
    if (this.transcribingFile) throw new Error("a file is already being transcribed");
    const closeToken = this.closeCount;
    const epoch = this.operationEpoch;
    const sessionLanguage = engineLanguage(language);
    this.transcribingFile = true;
    let fileFinished = false;
    let operationStarted = false;
    this.inFlight++;
    this.clearIdleTimer();
    try {
      await checkAudioFileLimits(file, this.maxFileSeconds, this.maxFileBytes);
      this.checkCancelled(closeToken, epoch);
      if (this.micActive || this.mic || this.micStopPromise) await this.stopMicrophone();
      this.checkCancelled(closeToken, epoch);
      this.resetTranscript(language);
      this.checkCancelled(closeToken, epoch);
      operationStarted = true;
      this.emitState("preparing");
      this.checkCancelled(closeToken, epoch);
      await this.loadWorker(language, closeToken);
      this.checkCancelled(closeToken, epoch);
      this.emitState("transcribing");
      this.checkCancelled(closeToken, epoch);
      const samples = await decodeAudioFileContents(file, this.maxFileSeconds);
      this.checkCancelled(closeToken, epoch);
      if (!this.worker || !this.workerReady) throw new Error("worker is not ready");
      const id = this.nextId++;
      const done = this.expect<Word[]>(id);
      this.worker.postMessage(
        {
          type: "transcribe-file",
          id,
          language: sessionLanguage,
          beam: this.beam,
          samples,
        } satisfies WorkerRequest,
        [samples.buffer],
      );
      try {
        await done;
      } catch (error) {
        if (this.worker && this.workerReady) this.terminateWorker(asError(error));
        throw error;
      }
      if (closeToken === this.closeCount && epoch === this.operationEpoch) {
        this.transcribingFile = false;
        fileFinished = true;
      }
      const transcript = this.transcript;
      this.emitState("ready");
      return transcript;
    } catch (error) {
      const err = asError(error);
      if (
        operationStarted &&
        closeToken === this.closeCount &&
        epoch === this.operationEpoch
      ) {
        this.transcribingFile = false;
        fileFinished = true;
        this.reportFailure(err);
      }
      throw err;
    } finally {
      this.finishOperation(closeToken);
      if (
        !fileFinished &&
        closeToken === this.closeCount &&
        epoch === this.operationEpoch
      ) {
        this.transcribingFile = false;
      }
    }
  }

  /** Ask the worker for its build, thread count and current linear memory size. */
  async getStats(): Promise<WorkerStats> {
    if (!this.worker || !this.workerReady) throw new Error("worker is not running");
    const closeToken = this.closeCount;
    const epoch = this.operationEpoch;
    this.inFlight++;
    this.clearIdleTimer();
    try {
      const id = this.nextId++;
      const response = this.expect<WorkerStats>(id);
      this.worker.postMessage({ type: "stats", id } satisfies WorkerRequest);
      let stats: WorkerStats;
      try {
        stats = await response;
      } catch (error) {
        const err = asError(error);
        if (closeToken === this.closeCount && epoch !== this.operationEpoch) {
          this.reportFailure(err);
        }
        throw err;
      }
      if (this.lastLanguage && stats.language !== this.lastLanguage) {
        return { ...stats, language: this.lastLanguage };
      }
      return stats;
    } finally {
      this.finishOperation(closeToken);
    }
  }

  /** Stop capture, terminate the worker and release its wasm memory. */
  async close(): Promise<void> {
    this.closeCount++;
    this.inFlight = 0;
    this.clearIdleTimer();
    this.micGeneration++;
    const startSlot = this.micStartSlot;
    this.micStartSlot = null;
    const mic = this.mic;
    this.mic = null;
    const pendingContext = this.micContext;
    this.micContext = null;
    this.micActive = false;
    this.micReady = false;
    this.micSessionId = null;
    this.transcribingFile = false;
    this.pendingMicChunks = [];
    this.pendingMicSamples = 0;
    this.terminateWorker(new Error("client closed"));
    if (startSlot) this.releaseMicStartSlot(startSlot);
    if (this.state !== "idle") this.emitState("idle");
    if (mic) await mic.stop().catch(() => {});
    if (pendingContext && (!mic || pendingContext !== mic.context)) {
      await pendingContext.close().catch(() => {});
    }
  }

  private async loadWorker(language: string, closeToken: number): Promise<WorkerStats> {
    const modelFile = assetForLanguage(language).file;
    for (;;) {
      if (closeToken !== this.closeCount) throw new Error("client closed");
      if (this.initPromise) {
        if (this.initLanguage === modelFile) {
          const stats = await this.initPromise;
          if (closeToken !== this.closeCount) throw new Error("client closed");
          return stats.language === language ? stats : { ...stats, language };
        }
        await this.initPromise.catch(() => {});
        continue;
      }
      if (this.worker && this.workerLanguage === modelFile && this.workerReady) {
        const stats = this.workerStats!;
        return stats.language === language ? stats : { ...stats, language };
      }
      if (this.worker) this.terminateWorker();

    const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    this.worker = worker;
    this.workerLanguage = modelFile;
    this.workerReady = false;
    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      if (this.worker === worker) this.onWorkerMessage(event.data);
    };
    worker.onerror = (event: ErrorEvent) => {
      event.preventDefault();
      if (this.worker !== worker) return;
      this.handleFatalError(new Error(event.message || "worker failed"));
    };
    worker.onmessageerror = () => {
      if (this.worker !== worker) return;
      this.handleFatalError(new Error("worker message failed"));
    };

    const id = this.nextId++;
    const ready = this.expect<WorkerStats>(id);
    worker.postMessage({
      type: "init",
      id,
      language,
      threads: this.threads,
      cacheName: this.cacheName,
    } satisfies WorkerRequest);
    const promise = ready
      .then((stats) => {
        if (this.worker === worker) {
          this.workerReady = true;
          this.workerStats = stats;
          this.scheduleIdle();
        }
        return stats;
      })
      .catch((error: unknown) => {
        if (this.worker === worker) this.terminateWorker(asError(error));
        throw asError(error);
      })
      .finally(() => {
        if (this.initPromise === promise) {
          this.initPromise = null;
          this.initLanguage = null;
        }
      });
    this.initPromise = promise;
    this.initLanguage = modelFile;
    return promise;
    }
  }

  private onWorkerMessage(message: WorkerResponse): void {
    switch (message.type) {
      case "ready": {
        const stats: WorkerStats = {
          language: message.language,
          build: message.build,
          threads: message.threads,
          memoryBytes: message.memoryBytes,
        };
        this.workerStats = stats;
        this.settle(message.id, stats);
        break;
      }
      case "progress":
        this.options.onProgress?.({
          kind: "download",
          asset: message.asset,
          loaded: message.loaded,
          total: message.total,
          cached: message.cached,
        });
        break;
      case "session-started":
        this.settle(message.id, true);
        break;
      case "events":
        if (message.sessionId === this.micSessionId) {
          this.applyEvents(message.events);
          this.emitTranscript();
        }
        break;
      case "finished":
        if (message.sessionId === this.micSessionId) {
          this.applyEvents(message.events);
          this.openWords = [];
          this.tailWords = [];
          this.emitTranscript();
        }
        this.settle(message.id, true);
        break;
      case "file-words":
        this.finalWords.push(...message.words);
        this.openWords = [];
        this.tailWords = [];
        this.emitTranscript();
        this.options.onProgress?.({ kind: "transcribe", progress: message.progress });
        break;
      case "file-done":
        this.finalWords = message.words.slice();
        this.openWords = [];
        this.tailWords = [];
        this.emitTranscript();
        this.settle(message.id, message.words.slice());
        break;
      case "stats": {
        const stats: WorkerStats = {
          language: message.language,
          build: message.build,
          threads: message.threads,
          memoryBytes: message.memoryBytes,
        };
        this.workerStats = stats;
        this.settle(message.id, stats);
        break;
      }
      case "error": {
        const error = new Error(message.message);
        if (message.id !== undefined && this.pending.has(message.id)) {
          this.settleError(message.id, error);
        } else {
          this.handleFatalError(error);
        }
        break;
      }
    }
  }

  /** A worker error without a request id (failed session-push) ends the whole session and worker. */
  private handleFatalError(error: Error): void {
    this.operationEpoch++;
    this.operationError = error;
    const mic = this.mic;
    const micContext = this.micContext;
    const startSlot = this.micStartSlot;
    this.micStartSlot = null;
    this.mic = null;
    this.micContext = null;
    this.micGeneration++;
    this.micActive = false;
    this.micReady = false;
    this.micSessionId = null;
    this.transcribingFile = false;
    this.pendingMicChunks = [];
    this.pendingMicSamples = 0;
    if (mic) void mic.stop().catch(() => {});
    if (micContext && (!mic || micContext !== mic.context)) {
      void micContext.close().catch(() => {});
    }
    this.terminateWorker(error);
    this.reportFailure(error);
    if (startSlot) this.releaseMicStartSlot(startSlot);
  }

  private applyEvents(events: EngineEvent[]): void {
    for (const event of events) {
      switch (event.type) {
        case "commit":
          this.finalWords.push(...event.words);
          this.openWords = [];
          this.tailWords = [];
          break;
        case "replace":
          this.finalWords = event.words.slice();
          this.openWords = [];
          this.tailWords = [];
          break;
        case "partial":
          this.openWords = event.open.slice();
          this.tailWords = event.tail.slice();
          break;
        case "eou":
          break;
      }
    }
  }

  private resetTranscript(language: string): void {
    this.transcriptLanguage = language;
    this.lastLanguage = language;
    this.languageEpoch++;
    this.finalWords = [];
    this.openWords = [];
    this.tailWords = [];
    this.emitTranscript();
  }

  private makeTranscript(): Transcript {
    const words = [...this.finalWords, ...this.openWords, ...this.tailWords];
    const realWords = words.filter(
      (word) => word.text && word.text !== "\n" && word.text !== "\n\n",
    );
    return {
      text: formatWords(words),
      words: realWords,
      partial: this.openWords.length > 0 || this.tailWords.length > 0,
      language: this.transcriptLanguage,
    };
  }

  private emitTranscript(): void {
    this.options.onTranscript?.(this.makeTranscript());
  }

  private onMicChunk(samples: Float32Array): void {
    if (!this.micActive) {
      if (this.micDraining && this.workerReady) this.postChunk(samples);
      return;
    }
    if (!this.micReady || !this.worker || !this.workerReady) {
      this.pendingMicChunks.push(samples);
      this.pendingMicSamples += samples.length;
      while (this.pendingMicSamples > MAX_PENDING_MIC_SAMPLES && this.pendingMicChunks.length) {
        const dropped = this.pendingMicChunks.shift()!;
        this.pendingMicSamples -= dropped.length;
      }
      return;
    }
    this.postChunk(samples);
  }

  private postChunk(samples: Float32Array): void {
    if (!this.worker || this.micSessionId === null) return;
    this.worker.postMessage(
      { type: "session-push", sessionId: this.micSessionId, samples } satisfies WorkerRequest,
      [samples.buffer],
    );
  }

  private expect<T>(id: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      });
    });
  }

  private settle(id: number, value: unknown): void {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    pending.resolve(value);
  }

  private settleError(id: number, error: Error): void {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    pending.reject(error);
  }

  private terminateWorker(error?: Error): void {
    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      this.worker.onmessageerror = null;
      this.worker.terminate();
      this.worker = null;
    }
    this.workerReady = false;
    this.workerLanguage = null;
    this.workerStats = null;
    this.initPromise = null;
    this.initLanguage = null;
    for (const [, pending] of this.pending) {
      pending.reject(error ?? new Error("worker closed"));
    }
    this.pending.clear();
  }

  private releaseMicStartSlot(slot: MicStartSlot, emitState = true): void {
    if (slot.released) return;
    slot.released = true;
    if (this.micStartSlot === slot) this.micStartSlot = null;
    if (emitState) {
      this.finishOperation(slot.closeToken);
      return;
    }
    if (slot.closeToken === this.closeCount) {
      this.inFlight = Math.max(0, this.inFlight - 1);
    }
    this.scheduleIdle();
  }

  private finishOperation(closeToken = this.closeCount): void {
    if (closeToken !== this.closeCount) return;
    this.inFlight = Math.max(0, this.inFlight - 1);
    if (this.inFlight === 0 && !this.micActive && this.state === "preparing") {
      this.emitState(this.worker && this.workerReady ? "ready" : "idle");
    }
    this.scheduleIdle();
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private scheduleIdle(): void {
    this.clearIdleTimer();
    if (this.inFlight > 0 || this.micActive || this.micStopPromise) return;
    if (!this.worker || !this.workerReady) return;
    if (this.idleTimeoutMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.inFlight > 0 || this.micActive || !this.worker) return;
      this.terminateWorker();
      if (this.state !== "idle") this.emitState("idle");
    }, this.idleTimeoutMs);
  }

  private emitState(state: ClientState): void {
    this.state = state;
    this.options.onState?.(state);
  }

  private checkCancelled(closeToken: number, epoch: number): void {
    if (closeToken !== this.closeCount) throw new Error("client closed");
    if (epoch !== this.operationEpoch) {
      throw this.operationError ?? new Error("worker failed");
    }
  }

  private reportFailure(error: Error): void {
    if (this.lastReportedError === error) return;
    this.lastReportedError = error;
    this.emitState("error");
    this.reportError(error);
  }

  private reportError(error: Error): void {
    this.options.onError?.(error);
  }
}
