export interface Word {
  text: string;
  start: number;
  end: number;
  join?: boolean;
}

export interface Transcript {
  text: string;
  words: Word[];
  partial: boolean;
  language: string;
}

export type ClientState =
  | "idle"
  | "preparing"
  | "ready"
  | "listening"
  | "transcribing"
  | "error";

export type ModelProgress = {
  kind: "download";
  asset: string;
  loaded: number;
  total: number;
  cached: boolean;
};

export type FileProgress = {
  kind: "transcribe";
  progress: number;
};

export type Progress = ModelProgress | FileProgress;

export interface WorkerStats {
  language: string;
  build: "simd" | "relaxed";
  threads: number;
  memoryBytes: number;
}

export interface ClientOptions {
  /** Milliseconds without work before the worker is closed to release its memory (default 30000; 0 keeps it open). */
  idleTimeoutMs?: number;
  /** Opt-in decoding threads; requires a threaded wasm build and COOP/COEP headers (default 1). */
  threads?: number;
  /** Beam width for full-context passes (1 is greedy and fastest; default 1). */
  beam?: number;
  /** Longest accepted audio file in seconds (default 3600). */
  maxFileSeconds?: number;
  /** Largest accepted audio file input in bytes (default 100 MiB). */
  maxFileBytes?: number;
  /** Cache Storage cache name for pinned model downloads (default otolith-models-v1). */
  cacheName?: string;
  onState?: (state: ClientState) => void;
  onTranscript?: (transcript: Transcript) => void;
  onProgress?: (progress: Progress) => void;
  onError?: (error: Error) => void;
}
