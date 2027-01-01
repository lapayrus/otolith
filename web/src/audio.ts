import type { Word } from "./types";

export const SAMPLE_RATE = 16_000;
export const DEFAULT_MAX_FILE_SECONDS = 3600;
export const DEFAULT_MAX_FILE_BYTES = 104_857_600;

/** Join words into text, keeping joined scripts (Chinese, Khmer) without spaces and paragraph newlines. */
export function formatWords(words: Word[]): string {
  let out = "";
  for (const word of words) {
    if (!word.text) continue;
    if (out && !word.join && !out.endsWith("\n")) out += " ";
    out += word.text;
  }
  return out;
}

function probeDuration(file: Blob): Promise<number | null> {
  const url = URL.createObjectURL(file);
  return new Promise((resolve) => {
    const audio = new Audio();
    let done = false;
    const finish = (value: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      audio.onloadedmetadata = null;
      audio.ondurationchange = null;
      audio.onerror = null;
      audio.removeAttribute("src");
      URL.revokeObjectURL(url);
      resolve(value);
    };
    const readDuration = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        finish(audio.duration);
      }
    };
    const timer = setTimeout(() => finish(null), 2000);
    audio.preload = "metadata";
    audio.onloadedmetadata = readDuration;
    audio.ondurationchange = readDuration;
    audio.onerror = () => finish(null);
    audio.src = url;
  });
}

/** Validate a file's byte size and probed duration before decoding or loading a model. */
export async function checkAudioFileLimits(
  file: Blob,
  maxSeconds = DEFAULT_MAX_FILE_SECONDS,
  maxBytes = DEFAULT_MAX_FILE_BYTES,
): Promise<void> {
  if (file.size > maxBytes) {
    throw new Error(`audio file is ${file.size} bytes, larger than the ${maxBytes} byte limit`);
  }
  const probed = await probeDuration(file);
  if (probed === null) {
    throw new Error("could not determine audio duration before decoding");
  }
  if (probed > maxSeconds) {
    throw new Error(
      `audio is ${probed.toFixed(1)} seconds, longer than the ${maxSeconds} second limit`,
    );
  }
}

/** Decode a file already checked by checkAudioFileLimits. */
export async function decodeAudioFileContents(
  file: Blob,
  maxSeconds = DEFAULT_MAX_FILE_SECONDS,
): Promise<Float32Array> {
  const context = new OfflineAudioContext(1, 1, SAMPLE_RATE);
  const decoded = await context.decodeAudioData(await file.arrayBuffer());
  if (decoded.duration > maxSeconds) {
    throw new Error(
      `audio is ${decoded.duration.toFixed(1)} seconds, longer than the ${maxSeconds} second limit`,
    );
  }
  const channels = decoded.numberOfChannels;
  if (!(decoded.length > 0) || channels <= 0) throw new Error("audio contains no samples");
  if (channels === 1) {
    const data = decoded.getChannelData(0);
    return data.byteOffset === 0 && data.byteLength === decoded.length * 4
      ? data
      : data.slice();
  }
  const out = new Float32Array(decoded.length);
  const gain = 1 / channels;
  for (let c = 0; c < channels; c++) {
    const data = decoded.getChannelData(c);
    for (let i = 0; i < decoded.length; i++) {
      out[i] = (out[i] ?? 0) + (data[i] ?? 0) * gain;
    }
  }
  return out;
}

/** Decode an audio file to mono 16 kHz float samples in [-1, 1] at the 16 kHz rate without a device-rate copy. */
export async function decodeAudioFile(
  file: Blob,
  maxSeconds = DEFAULT_MAX_FILE_SECONDS,
  maxBytes = DEFAULT_MAX_FILE_BYTES,
): Promise<Float32Array> {
  await checkAudioFileLimits(file, maxSeconds, maxBytes);
  return decodeAudioFileContents(file, maxSeconds);
}
