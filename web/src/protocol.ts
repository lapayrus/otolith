import type { Word } from "./types";

export type EngineEvent =
  | { type: "commit"; words: Word[] }
  | { type: "replace"; words: Word[] }
  | { type: "partial"; open: Word[]; tail: Word[] }
  | { type: "eou"; at: number; p: number };

export type WorkerRequest =
  | { type: "init"; id: number; language: string; threads: number; cacheName?: string }
  | { type: "session-start"; id: number; language: string; beam: number }
  | { type: "session-push"; sessionId: number; samples: Float32Array }
  | { type: "session-stop"; id: number; sessionId: number }
  | { type: "transcribe-file"; id: number; language: string; beam: number; samples: Float32Array }
  | { type: "stats"; id: number };

export type WorkerResponse =
  | {
      type: "ready";
      id: number;
      language: string;
      build: "simd" | "relaxed";
      threads: number;
      memoryBytes: number;
    }
  | { type: "session-started"; id: number }
  | { type: "events"; sessionId: number; events: EngineEvent[] }
  | { type: "finished"; id: number; sessionId: number; events: EngineEvent[] }
  | { type: "file-words"; id: number; words: Word[]; progress: number }
  | { type: "file-done"; id: number; words: Word[] }
  | {
      type: "stats";
      id: number;
      language: string;
      build: "simd" | "relaxed";
      threads: number;
      memoryBytes: number;
    }
  | { type: "progress"; asset: string; loaded: number; total: number; cached: boolean }
  | { type: "error"; id?: number; message: string };
