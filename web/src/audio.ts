import type { Word } from "./types";

export const SAMPLE_RATE = 16_000;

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

/** Decode an audio file to mono 16 kHz float samples in [-1, 1] using the browser's decoder and resampler. */
export async function decodeAudioFile(file: Blob): Promise<Float32Array> {
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(await file.arrayBuffer());
    const frames = Math.ceil(decoded.duration * SAMPLE_RATE);
    if (!(frames > 0)) throw new Error("audio contains no samples");
    const offline = new OfflineAudioContext(1, frames, SAMPLE_RATE);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    const rendered = await offline.startRendering();
    const channel = rendered.getChannelData(0);
    if (!channel.length) throw new Error("audio contains no samples");
    return channel.slice();
  } finally {
    await context.close().catch(() => {});
  }
}
