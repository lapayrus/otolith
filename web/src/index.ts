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
  defineOtolithComponents,
  defineOtolithTranscriber,
  OtolithFileElement,
  OtolithMicElement,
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

import { defineOtolithComponents, defineOtolithTranscriber } from "./widget";
defineOtolithTranscriber();
defineOtolithComponents();
