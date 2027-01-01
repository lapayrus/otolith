export { OtolithClient } from "./client";
export {
  assetForFile,
  assetForLanguage,
  assetUrl,
  DEFAULT_CACHE_NAME,
  engineLanguage,
  gunzip,
  ModelCache,
  normalizeLanguage,
  sha256Hex,
} from "./model-cache";
export { catalog, type ModelAsset, type ModelsCatalog } from "./models";
export { decodeAudioFile, formatWords, SAMPLE_RATE } from "./audio";
export {
  defineOtolithTranscriber,
  OtolithTranscriberElement,
} from "./widget";
export type {
  ClientOptions,
  ClientState,
  FileProgress,
  ModelProgress,
  Progress,
  Transcript,
  Word,
  WorkerStats,
} from "./types";

import { defineOtolithTranscriber } from "./widget";
defineOtolithTranscriber();
