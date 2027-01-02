import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test, { after, before, type TestContext } from "node:test";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";

import { assetForFile, assetForLanguage, assetUrl } from "../dist/index.js";

const web = path.resolve(import.meta.dirname, "..");
const root = path.resolve(web, "..");
const dist = path.join(web, "dist");
const modelDir = process.env.OTOLITH_MODEL_DIR || path.join(os.homedir(), ".cache/otolith/models");
const fixture = path.join(root, "fixtures/fleurs/en/12952903060751652532.wav");

const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json",
  ".map": "application/json",
};

let server: http.Server;
let baseUrl = "";
let browser: Browser;
let failingHelperSource = "";
let longWav: Buffer;

function requireModel(name: string): string {
  const file = path.join(modelDir, name);
  if (!fs.existsSync(file)) {
    throw new Error(
      `missing ${file}; fetch pinned models first: python3 scripts/fetch-models.py ${modelDir} en-ru-uk.tzf.gz ar.tzf.gz silero_vad.onnx.gz tinypar.tpar.gz`,
    );
  }
  return file;
}

interface ContextOptions {
  delayModelMs?: number;
  failFirstModelMs?: number;
  trackMicrophones?: boolean;
}

async function newContext(
  options: ContextOptions = {},
): Promise<{ context: BrowserContext; requests: string[] }> {
  const context = await browser.newContext();
  await context.grantPermissions(["microphone"], { origin: baseUrl });
  if (options.trackMicrophones) {
    await context.addInitScript(() => {
      const md = navigator.mediaDevices;
      if (!md) return;
      const original = md.getUserMedia.bind(md);
      globalThis.__micStreams = [];
      md.getUserMedia = async (constraints) => {
        const stream = await original(constraints);
        globalThis.__micStreams.push(stream);
        return stream;
      };
    });
  }
  const requests: string[] = [];
  let failedModel = false;
  await context.route("https://huggingface.co/**", async (route) => {
    const url = route.request().url();
    requests.push(url);
    const name = path.posix.basename(new URL(url).pathname);
    const file = path.join(modelDir, name);
    if (!fs.existsSync(file)) {
      await route.fulfill({ status: 404 });
      return;
    }
    if (options.delayModelMs && name.endsWith(".tzf.gz")) {
      await new Promise((resolve) => setTimeout(resolve, options.delayModelMs));
    }
    if (options.failFirstModelMs && name.endsWith(".tzf.gz") && !failedModel) {
      failedModel = true;
      await new Promise((resolve) => setTimeout(resolve, options.failFirstModelMs));
      await route.fulfill({ status: 500 });
      return;
    }
    await route.fulfill({
      status: 200,
      headers: {
        "content-type": "application/gzip",
        "access-control-allow-origin": "*",
        "cross-origin-resource-policy": "cross-origin",
      },
      body: fs.readFileSync(file),
    });
  });
  return { context, requests };
}

async function waitForTranscript(page: Page, pattern: RegExp, timeout = 60_000): Promise<void> {
  await page.waitForFunction(
    (source) => {
      const text = document.querySelector("[data-transcript]")?.textContent ?? "";
      return new RegExp(source, "i").test(text);
    },
    pattern.source,
    { timeout },
  );
}

async function useFailingHelper(context: BrowserContext): Promise<void> {
  await context.route("**/worker.js", async (route) => {
    const source = fs
      .readFileSync(path.join(dist, "worker.js"), "utf8")
      .replace('"./wasm-helper.js"', '"./wasm-helper-fail.js"');
    assert.match(source, /wasm-helper-fail/);
    await route.fulfill({
      status: 200,
      headers: {
        "content-type": "text/javascript",
        "cross-origin-resource-policy": "same-origin",
        "cross-origin-opener-policy": "same-origin",
        "cross-origin-embedder-policy": "require-corp",
      },
      body: source,
    });
  });
}

function wavPcm(buffer: Buffer): Buffer {
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("ascii", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (id === "data") return buffer.subarray(offset + 8, offset + 8 + Math.min(size, buffer.length - offset - 8));
    offset += 8 + size + (size % 2);
  }
  throw new Error("WAV data chunk not found");
}

function concatenateWav(files: string[]): Buffer {
  const parts = files.map((file) => wavPcm(fs.readFileSync(file)));
  const pcm = Buffer.concat(parts);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

before(async () => {
  longWav = concatenateWav([
    path.join(root, "fixtures/fleurs/en/15158676295442294624.wav"),
    path.join(root, "fixtures/fleurs/en/16131823300806444840.wav"),
  ]);
  failingHelperSource = fs
    .readFileSync(path.join(dist, "wasm-helper.js"), "utf8")
    .replace("runTask(task, ctx, i);", 'throw new Error("helper boom");');
  assert.match(failingHelperSource, /helper boom/);
  requireModel(assetForLanguage("en").gzip);
  requireModel(assetForLanguage("ar").gzip);
  requireModel(assetForFile("silero_vad.onnx").gzip);
  requireModel(assetForFile("tinypar.tpar").gzip);

  server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/fixture.wav") {
      response.writeHead(200, { "content-type": "audio/wav" });
      fs.createReadStream(fixture).pipe(response);
      return;
    }
    if (url.pathname === "/long.wav") {
      response.writeHead(200, { "content-type": "audio/wav" });
      response.end(longWav);
      return;
    }
    if (url.pathname === "/wasm-helper-fail.js") {
      response.writeHead(200, {
        "content-type": "text/javascript; charset=utf-8",
        "cross-origin-opener-policy": "same-origin",
        "cross-origin-embedder-policy": "require-corp",
      });
      response.end(failingHelperSource);
      return;
    }
    const pathname = url.pathname === "/" ? "/index.html" : url.pathname;
    const file = path.join(dist, pathname === "/no-coi.html" ? "/index.html" : pathname);
    if (!file.startsWith(dist) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      response.writeHead(404);
      response.end();
      return;
    }
    const headers: Record<string, string> = {
      "content-type": mime[path.extname(file)] ?? "application/octet-stream",
    };
    if (pathname !== "/no-coi.html") {
      headers["cross-origin-opener-policy"] = "same-origin";
      headers["cross-origin-embedder-policy"] = "require-corp";
    }
    response.writeHead(200, headers);
    fs.createReadStream(file).pipe(response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("test server did not listen");
  baseUrl = `http://127.0.0.1:${address.port}`;

  const launch = {
    headless: true,
    args: [
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      `--use-file-for-fake-audio-capture=${fixture}`,
    ],
  };
  browser = process.env.CHROME_PATH
    ? await chromium.launch({ ...launch, executablePath: process.env.CHROME_PATH })
    : await chromium.launch({ ...launch, channel: "chrome" });
});

after(async () => {
  await browser?.close();
  await new Promise<void>((resolve, reject) =>
    server ? server.close((error) => (error ? reject(error) : resolve())) : resolve(),
  );
});

test("Blade microphone element updates its bound value and emits the transcript shape", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    await page.waitForFunction(() => Boolean(customElements.get("otolith-mic")));
    await page.evaluate(() => {
      document.body.innerHTML = `
        <otolith-mic language="en">
          <button type="button" data-mic aria-pressed="false">Start microphone</button>
          <p role="status" data-status>Ready.</p>
          <section aria-label="Transcript">
            <p data-transcript aria-live="polite" aria-atomic="true"></p>
          </section>
          <input type="hidden" data-otolith-value name="notes" wire:model="notes">
        </otolith-mic>
      `;
      const events = { input: 0, bubbledInput: 0, change: 0, transcripts: [] as unknown[] };
      (globalThis as unknown as { __events: typeof events }).__events = events;
      const value = document.querySelector<HTMLInputElement>("[data-otolith-value]")!;
      value.addEventListener("input", () => events.input++);
      value.addEventListener("change", () => events.change++);
      document.addEventListener("input", (event) => {
        if (event.target === value) events.bubbledInput++;
      });
      document.querySelector("otolith-mic")!.addEventListener("otolith-transcript", (event) => {
        events.transcripts.push((event as CustomEvent).detail);
      });
    });

    assert.equal(await page.getByRole("button", { name: "Start microphone" }).count(), 1);
    assert.equal(await page.getByRole("status").count(), 1);
    assert.equal(await page.locator("[data-transcript]").getAttribute("aria-live"), "polite");
    assert.equal(await page.locator("otolith-mic [style]").count(), 0);
    assert.equal(await page.locator("[data-otolith-value]").getAttribute("wire:model"), "notes");

    await page.locator("[data-mic]").click();
    await page.waitForFunction(
      () => document.querySelector("[data-mic]")?.textContent === "Stop microphone",
      undefined,
      { timeout: 60_000 },
    );
    assert.equal(await page.locator("[data-status]").textContent(), "Listening…");
    await waitForTranscript(page, /beer/i, 45_000);
    const live = await page.evaluate(() => {
      const value = document.querySelector<HTMLInputElement>("[data-otolith-value]")!;
      const transcript = document.querySelector("[data-transcript]")!.textContent ?? "";
      const events = (globalThis as unknown as { __events: { input: number; bubbledInput: number; transcripts: Array<{ partial: boolean }> } }).__events;
      return {
        value: value.value,
        transcript,
        input: events.input,
        bubbledInput: events.bubbledInput,
        sawPartial: events.transcripts.some((detail) => detail.partial),
      };
    });
    assert.ok(live.transcript.length > 0, "live partial text was shown");
    assert.equal(live.value, live.transcript);
    assert.ok(live.input > 0 && live.bubbledInput > 0, "input events reached the bound field");
    assert.equal(live.sawPartial, true);

    await page.locator("[data-mic]").click();
    await page.waitForFunction(
      () =>
        document.querySelector("[data-mic]")?.textContent === "Start microphone" &&
        document.querySelector("[data-status]")?.textContent === "Ready.",
      undefined,
      { timeout: 30_000 },
    );
    const final = await page.evaluate(() => {
      const value = document.querySelector<HTMLInputElement>("[data-otolith-value]")!;
      const transcript = document.querySelector("[data-transcript]")!.textContent ?? "";
      const events = (globalThis as unknown as { __events: { change: number; transcripts: Array<Record<string, unknown>> } }).__events;
      return {
        value: value.value,
        transcript,
        change: events.change,
        last: events.transcripts[events.transcripts.length - 1],
        partial: document.querySelector("[data-transcript]")!.getAttribute("data-partial"),
        pressed: document.querySelector("[data-mic]")!.getAttribute("aria-pressed"),
      };
    });
    assert.match(final.transcript, /beer/i);
    assert.equal(final.value, final.transcript);
    assert.ok(final.change > 0, "final transcript fired change for Livewire");
    assert.equal(final.partial, "false");
    assert.equal(final.pressed, "false");
    assert.deepEqual(Object.keys(final.last ?? {}).sort(), ["language", "partial", "text", "words"]);
    assert.equal(final.last?.language, "en");
    assert.equal(final.last?.partial, false);
    assert.ok(Array.isArray(final.last?.words) && (final.last!.words as unknown[]).length > 0);
  } finally {
    await context.close();
  }
});

test("Blade file element transcribes, shows live text and updates its bound value", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    await page.waitForFunction(() => Boolean(customElements.get("otolith-file")));
    await page.evaluate(() => {
      document.body.innerHTML = `
        <otolith-file language="en">
          <label>
            Audio file
            <input type="file" data-file accept="audio/*,.wav,.mp3,.m4a,.flac,.ogg,.webm,.opus">
          </label>
          <p role="status" data-status>Ready.</p>
          <section aria-label="Transcript">
            <p data-transcript aria-live="polite" aria-atomic="true"></p>
          </section>
          <input type="hidden" data-otolith-value name="notes">
        </otolith-file>
      `;
      const events = { input: 0, change: 0, transcripts: [] as unknown[] };
      (globalThis as unknown as { __events: typeof events }).__events = events;
      const value = document.querySelector<HTMLInputElement>("[data-otolith-value]")!;
      value.addEventListener("input", () => events.input++);
      value.addEventListener("change", () => events.change++);
      document.querySelector("otolith-file")!.addEventListener("otolith-transcript", (event) => {
        events.transcripts.push((event as CustomEvent).detail);
      });
    });

    assert.equal(await page.getByLabel("Audio file").count(), 1);
    assert.equal(await page.locator("[data-mic]").count(), 0);
    assert.equal(await page.locator("[data-transcript]").getAttribute("aria-live"), "polite");
    assert.equal(await page.locator("otolith-file [style]").count(), 0);

    await page.getByLabel("Audio file").setInputFiles(fixture);
    await waitForTranscript(page, /local beer/i, 60_000);
    await page.waitForFunction(
      () =>
        document.querySelector("[data-status]")?.textContent === "Ready." &&
        !(document.querySelector("[data-file]") as HTMLInputElement).disabled,
      undefined,
      { timeout: 60_000 },
    );
    const result = await page.evaluate(() => {
      const value = document.querySelector<HTMLInputElement>("[data-otolith-value]")!;
      const transcript = document.querySelector("[data-transcript]")!.textContent ?? "";
      const events = (globalThis as unknown as { __events: { input: number; change: number; transcripts: Array<Record<string, unknown>> } }).__events;
      return {
        value: value.value,
        transcript,
        input: events.input,
        change: events.change,
        last: events.transcripts[events.transcripts.length - 1],
      };
    });
    assert.match(result.transcript, /local beer/i);
    assert.equal(result.value, result.transcript);
    assert.ok(result.input > 0 && result.change > 0);
    assert.deepEqual(Object.keys(result.last ?? {}).sort(), ["language", "partial", "text", "words"]);
    assert.equal(result.last?.language, "en");
    assert.equal(result.last?.partial, false);
  } finally {
    await context.close();
  }
});

test("reconnecting a Blade microphone element clears the old hidden value and resets the bound model", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    await page.waitForFunction(() => Boolean(customElements.get("otolith-mic")));
    const result = await page.evaluate(() => {
      document.body.innerHTML = `<div id="first"></div><div id="second"></div>`;
      const element = document.createElement("otolith-mic");
      element.setAttribute("language", "en");
      element.innerHTML = `
        <button type="button" data-mic aria-pressed="false">Start microphone</button>
        <p role="status" data-status>Ready.</p>
        <section aria-label="Transcript">
          <p data-transcript aria-live="polite" aria-atomic="true"></p>
        </section>
        <input type="hidden" data-otolith-value name="notes" value="initial transcript">
      `;
      const value = element.querySelector<HTMLInputElement>("[data-otolith-value]")!;
      let inputs = 0;
      value.addEventListener("input", () => inputs++);
      document.querySelector("#first")!.append(element);
      const first = { value: value.value, inputs };
      value.value = "old transcript";
      element.querySelector("[data-transcript]")!.textContent = "old transcript";
      document.querySelector("#second")!.append(element);
      return {
        first,
        value: value.value,
        transcript: element.querySelector("[data-transcript]")!.textContent,
        status: element.querySelector("[data-status]")!.textContent,
        inputs,
        statusState: element.querySelector("[data-status]")!.getAttribute("data-state"),
      };
    });
    assert.deepEqual(result.first, { value: "initial transcript", inputs: 0 });
    assert.equal(result.value, "");
    assert.equal(result.transcript, "");
    assert.equal(result.status, "Ready.");
    assert.equal(result.inputs, 1);
    assert.equal(result.statusState, "idle");
  } finally {
    await context.close();
  }
});

test("a Livewire attribute morph during recording does not suppress the final change event", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      document.body.innerHTML = `
        <otolith-mic language="en">
          <button type="button" data-mic aria-pressed="false">Start microphone</button>
          <p role="status" data-status>Ready.</p>
          <section aria-label="Transcript">
            <p data-transcript aria-live="polite" aria-atomic="true"></p>
          </section>
          <input type="hidden" data-otolith-value wire:model="notes">
        </otolith-mic>
      `;
      class FakeWorker {
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        postMessage(message: { type: string; id?: number; language?: string; sessionId?: number }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "session-start") {
            send({ type: "session-started", id: message.id });
          } else if (message.type === "session-push") {
            send({
              type: "events",
              sessionId: message.sessionId,
              events: [{ type: "partial", open: [{ text: "hello", start: 0, end: 1 }], tail: [] }],
            });
          } else if (message.type === "session-stop") {
            send({
              type: "finished",
              id: message.id,
              sessionId: message.sessionId,
              events: [{ type: "replace", words: [{ text: "hello", start: 0, end: 1 }] }],
            });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const element = document.querySelector("otolith-mic")!;
      const value = element.querySelector<HTMLInputElement>("[data-otolith-value]")!;
      let changes = 0;
      value.addEventListener("change", () => changes++);
      element.querySelector<HTMLButtonElement>("[data-mic]")!.click();
      for (let i = 0; i < 200 && element.querySelector("[data-status]")?.textContent !== "Listening…"; i++) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      // Livewire morphs the host attributes and removes runtime-only attributes.
      element.removeAttribute("data-state");
      element.querySelector("[data-status]")!.removeAttribute("data-state");
      element.querySelector<HTMLButtonElement>("[data-mic]")!.click();
      for (let i = 0; i < 200 && element.querySelector("[data-status]")?.textContent !== "Ready."; i++) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return {
        changes,
        value: value.value,
        transcript: element.querySelector("[data-transcript]")!.textContent,
        clientReady: typeof OtolithClient === "function",
        state: element.querySelector("[data-status]")!.getAttribute("data-state"),
      };
    });
    assert.equal(result.clientReady, true);
    assert.equal(result.changes, 1);
    assert.equal(result.value, "hello");
    assert.equal(result.transcript, "hello");
    assert.equal(result.state, "ready");
  } finally {
    await context.close();
  }
});

test("accessible unstyled file transcription caches models and closes idle workers", async (t: TestContext) => {
  t.diagnostic("loading demo page");
  const { context, requests } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);

    assert.equal(await page.getByRole("combobox", { name: "Language" }).count(), 1);
    assert.equal(await page.getByLabel("Audio file").count(), 1);
    assert.equal(await page.getByRole("button", { name: "Start microphone" }).count(), 1);
    assert.equal(await page.getByRole("status").count(), 1);
    assert.equal(
      await page.locator("[data-transcript]").getAttribute("aria-live"),
      "polite",
    );
    assert.equal(await page.locator("style").count(), 0);
    assert.equal(await page.locator("otolith-transcriber [style]").count(), 0);

    await page.getByLabel("Language").selectOption("en");
    await page.getByLabel("Audio file").setInputFiles(fixture);
    await waitForTranscript(page, /local beer/i);
    await page.waitForFunction(
      () =>
        document.querySelector("[data-status]")?.textContent === "Ready." &&
        !(document.querySelector("[data-file]") as HTMLInputElement).disabled,
      undefined,
      { timeout: 60_000 },
    );

    const transcript = await page.locator("[data-transcript]").textContent();
    assert.match(transcript ?? "", /manta/i);

    // Picking the same file again must fire change and transcribe again.
    await page.evaluate(() => {
      const element = document.querySelector("[data-transcript]")!;
      element.setAttribute("data-test-changes", "0");
      new MutationObserver(() => {
        const changes = Number(element.getAttribute("data-test-changes"));
        element.setAttribute("data-test-changes", String(changes + 1));
      }).observe(element, { childList: true, characterData: true, subtree: true });
    });
    await page.getByLabel("Audio file").setInputFiles(fixture);
    await page.waitForFunction(
      () => Number(document.querySelector("[data-transcript]")?.getAttribute("data-test-changes")) > 0,
      undefined,
      { timeout: 60_000 },
    );
    await waitForTranscript(page, /local beer/i);
    await page.waitForFunction(
      () =>
        document.querySelector("[data-status]")?.textContent === "Ready." &&
        !(document.querySelector("[data-file]") as HTMLInputElement).disabled,
      undefined,
      { timeout: 60_000 },
    );

    const expected = [
      assetUrl(assetForFile("silero_vad.onnx")),
      assetUrl(assetForFile("tinypar.tpar")),
      assetUrl(assetForLanguage("en")),
    ].sort();
    assert.deepEqual(requests.slice().sort(), expected);

    const result = await page.evaluate(async () => {
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const progress: unknown[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 150,
        onState: (state) => states.push(state),
        onProgress: (event) => progress.push(event),
      });
      await client.prepare("en");
      const first = await client.getStats();
      await new Promise((resolve) => setTimeout(resolve, 600));
      let closedError = "";
      try {
        await client.getStats();
      } catch (error) {
        closedError = error instanceof Error ? error.message : String(error);
      }
      await client.prepare("en");
      const second = await client.getStats();
      await client.close();
      const { decodeAudioFile } = await import("/index.js");
      const blob = await (await fetch("/fixture.wav")).blob();
      let longError = "";
      try {
        await decodeAudioFile(blob, 1);
      } catch (error) {
        longError = error instanceof Error ? error.message : String(error);
      }
      let byteError = "";
      try {
        await decodeAudioFile(blob, 3600, 100);
      } catch (error) {
        byteError = error instanceof Error ? error.message : String(error);
      }
      return { states, progress, first, second, closedError, longError, byteError };
    });

    assert.deepEqual(result.states, [
      "preparing",
      "ready",
      "idle",
      "preparing",
      "ready",
      "idle",
    ]);
    assert.match(result.longError, /longer than the 1 second limit/);
    assert.match(result.byteError, /larger than the 100 byte limit/);
    assert.equal(result.closedError, "worker is not running");
    assert.equal(result.first.language, "en");
    assert.equal(result.first.threads, 1);
    assert.equal(result.first.build, "relaxed");
    assert.ok(result.first.memoryBytes < 80 * 1024 * 1024, `${result.first.memoryBytes} bytes`);
    assert.equal(result.second.threads, 1);
    assert.ok(result.second.memoryBytes < 80 * 1024 * 1024);
    assert.ok(
      result.progress.some((event) => (event as { kind?: string }).kind === "download"),
      "progress events were emitted",
    );
    assert.deepEqual(requests.slice().sort(), expected, "second worker used Cache Storage");
  } finally {
    await context.close();
  }
});

test("opt-in threads need cross-origin isolation and run when enabled", async (t: TestContext) => {
  const threaded = ["otolith-mt.wasm", "otolith-mt-relaxed.wasm"].every((name) =>
    fs.existsSync(path.join(dist, name)),
  );
  if (!threaded) {
    t.skip("threaded wasm not built; run npm run build:threads");
    return;
  }
  const blocked = (await newContext()).context;
  try {
    const page = await blocked.newPage();
    await page.goto(`${baseUrl}/no-coi.html`);
    const message = await page.evaluate(async () => {
      const { OtolithClient } = await import("/index.js");
      const client = new OtolithClient({ threads: 2 });
      try {
        await client.prepare("en");
        return "unexpected success";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      } finally {
        await client.close();
      }
    });
    assert.match(message, /cross-origin isolated|COOP\/COEP/);
  } finally {
    await blocked.close();
  }

  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    assert.equal(await page.evaluate(() => crossOriginIsolated), true);
    const result = await page.evaluate(async () => {
      const { OtolithClient } = await import("/index.js");
      const client = new OtolithClient({ threads: 2 });
      try {
        await client.prepare("en");
        const stats = await client.getStats();
        const blob = await (await fetch("/fixture.wav")).blob();
        const transcript = await client.transcribeFile(blob, "en");
        return { stats, transcript };
      } finally {
        await client.close();
      }
    });
    assert.equal(result.stats.threads, 2);
    assert.equal(result.stats.build, "relaxed");
    assert.match(result.transcript.text, /local beer/i);
    assert.match(result.transcript.text, /manta/i);
  } finally {
    await context.close();
  }
});

test("a failing threaded helper rejects instead of hanging", async (t: TestContext) => {
  const threaded = ["otolith-mt.wasm", "otolith-mt-relaxed.wasm"].every((name) =>
    fs.existsSync(path.join(dist, name)),
  );
  if (!threaded) {
    t.skip("threaded wasm not built; run npm run build:threads");
    return;
  }
  const { context } = await newContext();
  try {
    await useFailingHelper(context);
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const { OtolithClient } = await import("/index.js");
      const client = new OtolithClient({ threads: 2, idleTimeoutMs: 0 });
      let message = "";
      try {
        await client.prepare("en");
        const blob = await (await fetch("/fixture.wav")).blob();
        await client.transcribeFile(blob, "en");
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      } finally {
        await client.close();
      }
      return { message };
    });
    assert.match(result.message, /threaded wasm helper failed|helper boom/);
  } finally {
    await context.close();
  }
});

test("a failed threaded file transcription lets a retry succeed with a fresh worker", async (t: TestContext) => {
  const threaded = ["otolith-mt.wasm", "otolith-mt-relaxed.wasm"].every((name) =>
    fs.existsSync(path.join(dist, name)),
  );
  if (!threaded) {
    t.skip("threaded wasm not built; run npm run build:threads");
    return;
  }
  const { context } = await newContext();
  try {
    let workerRequests = 0;
    await context.route("**/worker.js", async (route) => {
      workerRequests++;
      if (workerRequests > 1) {
        await route.continue();
        return;
      }
      const source = fs
        .readFileSync(path.join(dist, "worker.js"), "utf8")
        .replace('"./wasm-helper.js"', '"./wasm-helper-fail.js"');
      assert.match(source, /wasm-helper-fail/);
      await route.fulfill({
        status: 200,
        headers: {
          "content-type": "text/javascript",
          "cross-origin-resource-policy": "same-origin",
          "cross-origin-opener-policy": "same-origin",
          "cross-origin-embedder-policy": "require-corp",
        },
        body: source,
      });
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const { OtolithClient } = await import("/index.js");
      const client = new OtolithClient({ threads: 2, idleTimeoutMs: 0 });
      const blob = await (await fetch("/fixture.wav")).blob();
      let firstError = "";
      try {
        await client.transcribeFile(blob, "en");
      } catch (error) {
        firstError = error instanceof Error ? error.message : String(error);
      }
      const retry = await client.transcribeFile(blob, "en");
      await client.close();
      return { firstError, text: retry.text };
    });
    assert.match(result.firstError, /threaded wasm helper failed|helper boom/);
    assert.match(result.text, /local beer/i);
  } finally {
    await context.close();
  }
});

test("a helper failure during live microphone stops capture and reports once", async (t: TestContext) => {
  const threaded = ["otolith-mt.wasm", "otolith-mt-relaxed.wasm"].every((name) =>
    fs.existsSync(path.join(dist, name)),
  );
  if (!threaded) {
    t.skip("threaded wasm not built; run npm run build:threads");
    return;
  }
  const { context } = await newContext({ trackMicrophones: true });
  try {
    await useFailingHelper(context);
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      const client = new OtolithClient({
        threads: 2,
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
        onError: (error) => errors.push(error.message),
      });
      await client.startMicrophone("en");
      for (let i = 0; i < 200 && !states.includes("error"); i++) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      // Capture ends after the worklet flushes, at most 500 ms after the error.
      const readTracks = () =>
        globalThis.__micStreams.flatMap((stream) =>
          stream.getTracks().map((track) => track.readyState),
        );
      for (let i = 0; i < 80 && readTracks().includes("live"); i++) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      const trackStates = readTracks();
      const transcript = await client.stopMicrophone();
      await client.close();
      return { states, errors, trackStates, text: transcript.text };
    });
    assert.equal(result.states.includes("listening"), true, result.states.join(","));
    assert.equal(result.states.includes("error"), true, result.states.join(","));
    assert.equal(result.errors.length, 1, JSON.stringify(result.errors));
    assert.match(result.errors[0] ?? "", /threaded wasm helper failed|helper boom/);
    assert.ok(result.trackStates.length > 0);
    assert.ok(result.trackStates.every((state) => state === "ended"), result.trackStates.join(","));
  } finally {
    await context.close();
  }
});

test("decodeAudioFile resamples 48 kHz stereo to mono 16 kHz and averages channels", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const { decodeAudioFile } = await import("/index.js");
      const frames = 4800;
      const buffer = new ArrayBuffer(44 + frames * 4);
      const view = new DataView(buffer);
      const text = (offset: number, value: string) => {
        for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i));
      };
      text(0, "RIFF");
      view.setUint32(4, 36 + frames * 4, true);
      text(8, "WAVEfmt ");
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 2, true);
      view.setUint32(24, 48000, true);
      view.setUint32(28, 48000 * 4, true);
      view.setUint16(32, 4, true);
      view.setUint16(34, 16, true);
      text(36, "data");
      view.setUint32(40, frames * 4, true);
      for (let i = 0; i < frames; i++) {
        view.setInt16(44 + i * 4, 16384, true);
        view.setInt16(46 + i * 4, 0, true);
      }
      const samples = await decodeAudioFile(new Blob([buffer], { type: "audio/wav" }));
      const start = Math.floor(samples.length * 0.25);
      const end = Math.floor(samples.length * 0.75);
      let sum = 0;
      for (let i = start; i < end; i++) sum += samples[i] ?? 0;
      return { length: samples.length, middle: sum / (end - start) };
    });
    assert.ok(Math.abs(result.length - 1600) <= 2, `decoded ${result.length} samples`);
    assert.ok(Math.abs(result.middle - 0.25) < 0.01, `mixed channel value ${result.middle}`);
  } finally {
    await context.close();
  }
});

test("prepare rejects while a file transcription is active", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const { OtolithClient } = await import("/index.js");
      const client = new OtolithClient({ idleTimeoutMs: 0 });
      try {
        const blob = await (await fetch("/fixture.wav")).blob();
        const file = client.transcribeFile(blob, "en");
        await new Promise((resolve) => setTimeout(resolve, 100));
        let message = "";
        try {
          await client.prepare("ru");
        } catch (error) {
          message = error instanceof Error ? error.message : String(error);
        }
        const transcript = await file;
        return { message, text: transcript.text };
      } finally {
        await client.close();
      }
    });
    assert.match(result.message, /wait for the file transcription/);
    assert.match(result.text, /local beer/i);
  } finally {
    await context.close();
  }
});

test("old session events queued during a restart are ignored", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static instance: FakeWorker | null = null;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        pushes = 0;
        pendingOldEvents: unknown[] = [];
        constructor() {
          FakeWorker.instance = this;
        }
        postMessage(message: { type: string; id?: number; sessionId?: number; language?: string }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "session-start") {
            for (const event of this.pendingOldEvents) send(event);
            this.pendingOldEvents = [];
            send({ type: "session-started", id: message.id });
          } else if (message.type === "session-push") {
            this.pushes++;
            this.pendingOldEvents.push({
              type: "events",
              sessionId: message.sessionId,
              events: [{ type: "commit", words: [{ text: "OLD", start: 0, end: 1 }] }],
            });
          } else if (message.type === "session-stop") {
            send({ type: "finished", id: message.id, sessionId: message.sessionId, events: [] });
          } else if (message.type === "stats") {
            send({
              type: "stats",
              id: message.id,
              language: "en",
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const client = new OtolithClient({ idleTimeoutMs: 0 });
      try {
        await client.startMicrophone("en");
        for (let i = 0; i < 100 && (FakeWorker.instance?.pushes ?? 0) === 0; i++) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const stop = client.stopMicrophone();
        const start = client.startMicrophone("en");
        await Promise.all([stop, start]);
        return { text: client.transcript.text, pushes: FakeWorker.instance?.pushes ?? 0 };
      } finally {
        await client.stopMicrophone();
        await client.close();
      }
    });
    assert.ok(result.pushes > 0, "old session pushed audio");
    assert.equal(result.text.includes("OLD"), false, result.text);
  } finally {
    await context.close();
  }
});

test("two overlapping file transcriptions while microphone is live reject one", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const { OtolithClient } = await import("/index.js");
      const client = new OtolithClient({ idleTimeoutMs: 0 });
      try {
        await client.startMicrophone("en");
        const blob = await (await fetch("/fixture.wav")).blob();
        const first = client.transcribeFile(blob, "en");
        const second = client.transcribeFile(blob, "en");
        const settled = await Promise.allSettled([first, second]);
        const rejected = settled.find((item) => item.status === "rejected");
        const fulfilled = settled.find((item) => item.status === "fulfilled");
        return {
          reason:
            rejected && rejected.status === "rejected"
              ? rejected.reason instanceof Error
                ? rejected.reason.message
                : String(rejected.reason)
              : "",
          text: fulfilled && fulfilled.status === "fulfilled" ? fulfilled.value.text : "",
        };
      } finally {
        await client.close();
      }
    });
    assert.match(result.reason, /already being transcribed/);
    assert.match(result.text, /local beer/i);
  } finally {
    await context.close();
  }
});

test("prepare waits for a pending microphone stop before changing the model", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
      });
      try {
        await client.startMicrophone("en");
        const stop = client.stopMicrophone();
        const prepared = client.prepare("ru");
        await Promise.all([stop, prepared]);
        const lastPreparing = states.lastIndexOf("preparing");
        return { tail: states.slice(lastPreparing) };
      } finally {
        await client.close();
      }
    });
    assert.deepEqual(result.tail, ["preparing", "ready"]);
  } finally {
    await context.close();
  }
});

test("a failing worker script reports one error", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    await context.route("**/worker.js", async (route) => {
      await route.fulfill({ status: 404 });
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
        onError: (error) => errors.push(error.message),
      });
      let message = "";
      try {
        await client.prepare("en");
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      const errorStates = states.filter((state) => state === "error").length;
      await client.close();
      return { errors, message, errorStates };
    });
    assert.equal(result.errors.length, 1, JSON.stringify(result.errors));
    assert.equal(result.errorStates, 1, result.message);
    assert.match(result.message, /worker|failed/i);
  } finally {
    await context.close();
  }
});

test("a failed session-stop terminates the worker so a retry starts fresh", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static instances = 0;
        static failNextStop = true;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        constructor() {
          FakeWorker.instances++;
        }
        postMessage(message: { type: string; id?: number; language?: string }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "session-start") {
            send({ type: "session-started", id: message.id });
          } else if (message.type === "session-stop") {
            if (FakeWorker.failNextStop) {
              FakeWorker.failNextStop = false;
              send({ type: "error", id: message.id, message: "threaded wasm helper failed" });
            } else {
              send({ type: "finished", id: message.id, sessionId: 0, events: [] });
            }
          } else if (message.type === "stats") {
            send({
              type: "stats",
              id: message.id,
              language: "en",
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
        onError: (error) => errors.push(error.message),
      });
      try {
        await client.startMicrophone("en");
        await client.stopMicrophone();
        const errorsBeforeRetry = errors.length;
        await client.startMicrophone("en");
        return {
          instances: FakeWorker.instances,
          errors,
          errorsBeforeRetry,
          lastState: states[states.length - 1],
        };
      } finally {
        await client.stopMicrophone();
        await client.close();
      }
    });
    assert.equal(result.errorsBeforeRetry, 1, JSON.stringify(result.errors));
    assert.equal(result.instances, 2);
    assert.equal(result.lastState, "listening");
  } finally {
    await context.close();
  }
});

test("closing during a pending prepare ends idle without reporting an error", async (t: TestContext) => {
  const { context } = await newContext({ delayModelMs: 800 });
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
        onError: (error) => errors.push(error.message),
      });
      const prepare = client.prepare("en");
      await new Promise((resolve) => setTimeout(resolve, 80));
      await client.close();
      let message = "";
      try {
        await prepare;
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      return { states, errors, message };
    });
    assert.deepEqual(result.states, ["preparing", "idle"]);
    assert.deepEqual(result.errors, []);
    assert.match(result.message, /closed/);
  } finally {
    await context.close();
  }
});

test("switching languages in the same model file reuses the worker", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const OriginalWorker = globalThis.Worker;
      let workers = 0;
      globalThis.Worker = class extends OriginalWorker {
        constructor(...args: ConstructorParameters<typeof Worker>) {
          super(...args);
          workers++;
        }
      };
      const { OtolithClient } = await import("/index.js");
      const client = new OtolithClient({ idleTimeoutMs: 0 });
      try {
        const en = await client.prepare("en");
        const ru = await client.prepare("ru");
        const afterRu = await client.getStats();
        const en2 = await client.prepare("EN");
        const afterEn = await client.getStats();
        await client.startMicrophone("ru");
        const live = await client.getStats();
        await client.stopMicrophone();
        return {
          workers,
          threads: live.threads,
          languages: [en.language, ru.language, en2.language],
          statsLanguages: [afterRu.language, afterEn.language],
          liveLanguage: live.language,
        };
      } finally {
        await client.close();
      }
    });
    assert.equal(result.workers, 1);
    assert.equal(result.threads, 1);
    assert.deepEqual(result.languages, ["en", "ru", "EN"]);
    assert.deepEqual(result.statsLanguages, ["ru", "EN"]);
    assert.equal(result.liveLanguage, "ru");
  } finally {
    await context.close();
  }
});

test("AudioContext is created before getUserMedia and a constructor failure leaks no stream", async (t: TestContext) => {
  const { context } = await newContext({ trackMicrophones: true });
  try {
    await context.addInitScript(() => {
      globalThis.__audioOrder = [];
      const OriginalAudioContext = globalThis.AudioContext;
      globalThis.AudioContext = class extends OriginalAudioContext {
        constructor(...args: ConstructorParameters<typeof AudioContext>) {
          super(...args);
          globalThis.__audioOrder.push("context");
        }
      };
      const md = navigator.mediaDevices;
      const original = md.getUserMedia.bind(md);
      md.getUserMedia = async (constraints) => {
        globalThis.__audioOrder.push("gum");
        return original(constraints);
      };
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const { OtolithClient } = await import("/index.js");
      const client = new OtolithClient({ idleTimeoutMs: 0 });
      try {
        await client.startMicrophone("en");
        const order = globalThis.__audioOrder.slice(0, 2);
        await client.stopMicrophone();
        const streamCount = globalThis.__micStreams.length;
        const GoodAudioContext = globalThis.AudioContext;
        globalThis.AudioContext = function () {
          throw new Error("no audio device");
        } as unknown as typeof AudioContext;
        let message = "";
        const failing = new OtolithClient({ idleTimeoutMs: 0 });
        try {
          await failing.startMicrophone("en");
        } catch (error) {
          message = error instanceof Error ? error.message : String(error);
        } finally {
          await failing.close();
          globalThis.AudioContext = GoodAudioContext;
        }
        const tracks = globalThis.__micStreams.flatMap((stream) =>
          stream.getTracks().map((track) => track.readyState),
        );
        return { order, message, streamCount, finalCount: globalThis.__micStreams.length, tracks };
      } finally {
        await client.close();
      }
    });
    assert.deepEqual(result.order, ["context", "gum"]);
    assert.match(result.message, /no audio device/);
    assert.equal(result.finalCount, result.streamCount);
    assert.ok(result.tracks.every((state) => state === "ended"));
  } finally {
    await context.close();
  }
});

test("close cancels queued start and prepare work waiting behind a stop", async (t: TestContext) => {
  const { context } = await newContext({ trackMicrophones: true });
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static instances = 0;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        constructor() {
          FakeWorker.instances++;
        }
        postMessage(message: { type: string; id?: number; language?: string; sessionId?: number }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "session-start") {
            send({ type: "session-started", id: message.id });
          } else if (message.type === "session-stop") {
            send({
              type: "finished",
              id: message.id,
              sessionId: message.sessionId,
              events: [],
            });
          } else if (message.type === "stats") {
            send({
              type: "stats",
              id: message.id,
              language: "en",
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const blob = await (await fetch("/fixture.wav")).blob();
      const results: unknown[] = [];
      for (const mode of ["start", "prepare", "file"]) {
        FakeWorker.instances = 0;
        const states: string[] = [];
        const client = new OtolithClient({
          idleTimeoutMs: 0,
          onState: (state) => states.push(state),
        });
        try {
          await client.startMicrophone("en");
          const stop = client.stopMicrophone();
          const queued =
            mode === "start"
              ? client.startMicrophone("en").then(
                  () => "ok",
                  (error) => (error instanceof Error ? error.message : String(error)),
                )
              : mode === "prepare"
                ? client.prepare("ru").then(
                    () => "ok",
                    (error) => (error instanceof Error ? error.message : String(error)),
                  )
                : client.transcribeFile(blob, "en").then(
                    () => "ok",
                    (error) => (error instanceof Error ? error.message : String(error)),
                  );
          await client.close();
          const queuedResult = await queued;
          await stop.catch(() => {});
          const liveTracks = globalThis.__micStreams.flatMap((stream) =>
            stream.getTracks().filter((track) => track.readyState === "live"),
          ).length;
          results.push({
            mode,
            queuedResult,
            liveTracks,
            instances: FakeWorker.instances,
            lastState: states[states.length - 1],
          });
        } finally {
          await client.close();
        }
      }
      return results;
    });
    for (const item of result as Array<Record<string, unknown>>) {
      assert.match(String(item.queuedResult), /client closed/);
      assert.equal(item.liveTracks, 0, JSON.stringify(item));
      assert.equal(item.instances, 1, JSON.stringify(item));
      assert.equal(item.lastState, "idle", JSON.stringify(item));
    }
  } finally {
    await context.close();
  }
});

test("a second stop cancels a queued microphone start", async (t: TestContext) => {
  const { context } = await newContext({ trackMicrophones: true });
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static instances = 0;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        constructor() {
          FakeWorker.instances++;
        }
        postMessage(message: { type: string; id?: number; language?: string; sessionId?: number }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "session-start") {
            send({ type: "session-started", id: message.id });
          } else if (message.type === "session-stop") {
            send({
              type: "finished",
              id: message.id,
              sessionId: message.sessionId,
              events: [],
            });
          } else if (message.type === "stats") {
            send({
              type: "stats",
              id: message.id,
              language: "en",
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
      });
      try {
        await client.startMicrophone("en");
        const stop1 = client.stopMicrophone();
        const start = client.startMicrophone("en");
        const stop2 = client.stopMicrophone();
        await Promise.all([stop1, stop2, start]);
        const liveTracks = globalThis.__micStreams.flatMap((stream) =>
          stream.getTracks().filter((track) => track.readyState === "live"),
        ).length;
        return {
          states,
          liveTracks,
          instances: FakeWorker.instances,
          lastState: states[states.length - 1],
        };
      } finally {
        await client.close();
      }
    });
    assert.equal(result.liveTracks, 0);
    assert.equal(result.instances, 1);
    assert.notEqual(result.lastState, "listening", result.states.join(","));
  } finally {
    await context.close();
  }
});

test("closing during a file transcription load ends idle without reporting an error", async (t: TestContext) => {
  const { context } = await newContext({ delayModelMs: 600 });
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const OriginalWorker = globalThis.Worker;
      let workers = 0;
      let terminated = 0;
      globalThis.Worker = class extends OriginalWorker {
        constructor(...args: ConstructorParameters<typeof Worker>) {
          super(...args);
          workers++;
        }
        terminate() {
          terminated++;
          super.terminate();
        }
      };
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
        onError: (error) => errors.push(error.message),
      });
      const blob = await (await fetch("/fixture.wav")).blob();
      const file = client.transcribeFile(blob, "en").then(
        () => "ok",
        (error) => (error instanceof Error ? error.message : String(error)),
      );
      await new Promise((resolve) => setTimeout(resolve, 80));
      await client.close();
      const message = await file;
      return { states, errors, message, workers, terminated };
    });
    assert.deepEqual(result.states, ["preparing", "idle"]);
    assert.deepEqual(result.errors, []);
    assert.match(result.message, /client closed/);
    assert.equal(result.workers, 1);
    assert.equal(result.terminated, 1);
  } finally {
    await context.close();
  }
});

test("closing while a second prepare waits on another model init cancels it", async (t: TestContext) => {
  const { context } = await newContext({ delayModelMs: 600 });
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const OriginalWorker = globalThis.Worker;
      let workers = 0;
      globalThis.Worker = class extends OriginalWorker {
        constructor(...args: ConstructorParameters<typeof Worker>) {
          super(...args);
          workers++;
        }
      };
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
        onError: (error) => errors.push(error.message),
      });
      const first = client.prepare("en").then(
        () => "ok",
        (error) => (error instanceof Error ? error.message : String(error)),
      );
      await new Promise((resolve) => setTimeout(resolve, 80));
      const second = client.prepare("ar").then(
        () => "ok",
        (error) => (error instanceof Error ? error.message : String(error)),
      );
      await new Promise((resolve) => setTimeout(resolve, 80));
      await client.close();
      const results = await Promise.all([first, second]);
      return { results, states, errors, workers };
    });
    assert.deepEqual(result.results, ["client closed", "client closed"]);
    assert.deepEqual(result.states, ["preparing", "preparing", "idle"]);
    assert.deepEqual(result.errors, []);
    assert.equal(result.workers, 1);
  } finally {
    await context.close();
  }
});

test("reconnecting the widget ignores stale errors from a closed client", async (t: TestContext) => {
  const { context } = await newContext({ delayModelMs: 600 });
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    await page.getByLabel("Audio file").setInputFiles(fixture);
    await page.waitForFunction(
      () => document.querySelector("otolith-transcriber")?.dataset.state === "preparing",
      undefined,
      { timeout: 30_000 },
    );
    await page.evaluate(() => {
      const element = document.querySelector("otolith-transcriber")!;
      element.remove();
      document.body.append(element);
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(await page.locator("[data-status]").textContent(), "Ready.");
    assert.notEqual(
      await page.locator("otolith-transcriber").getAttribute("data-state"),
      "error",
    );
  } finally {
    await context.close();
  }
});

test("reconnecting the widget resets a pending microphone startup", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    await context.addInitScript(() => {
      globalThis.__gumCalls = 0;
      const md = navigator.mediaDevices;
      const original = md.getUserMedia.bind(md);
      md.getUserMedia = async (constraints) => {
        globalThis.__gumCalls++;
        await new Promise((resolve) => setTimeout(resolve, 250));
        return original(constraints);
      };
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    await page.evaluate(() => {
      document.querySelector("otolith-transcriber")?.remove();
      class FakeWorker {
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        postMessage(message: { type: string; id?: number; language?: string; sessionId?: number }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "session-start") {
            send({ type: "session-started", id: message.id });
          } else if (message.type === "session-stop") {
            send({
              type: "finished",
              id: message.id,
              sessionId: message.sessionId,
              events: [],
            });
          } else if (message.type === "stats") {
            send({
              type: "stats",
              id: message.id,
              language: "en",
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const element = document.createElement("otolith-transcriber");
      element.setAttribute("language", "en");
      document.body.append(element);
    });
    const element = page.locator("otolith-transcriber");
    await element.locator("[data-mic]").click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    await page.evaluate(() => {
      const el = document.querySelector("otolith-transcriber")!;
      el.remove();
      document.body.append(el);
    });
    await element.locator("[data-mic]").click();
    await page.waitForFunction(
      () =>
        document.querySelector("[data-status]")?.textContent === "Listening…" &&
        globalThis.__gumCalls >= 2,
      undefined,
      { timeout: 10_000 },
    );
    const result = await page.evaluate(() => ({
      calls: globalThis.__gumCalls,
      status: document.querySelector("[data-status]")?.textContent,
    }));
    assert.ok(result.calls >= 2, JSON.stringify(result));
    assert.equal(result.status, "Listening…");
    await page.evaluate(() => document.querySelector("otolith-transcriber")?.remove());
  } finally {
    await context.close();
  }
});

test("close right after prepare or transcribeFile on a ready worker cancels them", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static instances = 0;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        constructor() {
          FakeWorker.instances++;
        }
        postMessage(message: { type: string; id?: number; language?: string }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "stats") {
            send({
              type: "stats",
              id: message.id,
              language: "en",
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const blob = await (await fetch("/fixture.wav")).blob();
      const results: unknown[] = [];
      for (const mode of ["prepare", "file"]) {
        FakeWorker.instances = 0;
        const states: string[] = [];
        const errors: string[] = [];
        const client = new OtolithClient({
          idleTimeoutMs: 0,
          onState: (state) => states.push(state),
          onError: (error) => errors.push(error.message),
        });
        try {
          await client.prepare("en");
          const before = states.length;
          const operation =
            mode === "prepare"
              ? client.prepare("ru").then(
                  () => "ok",
                  (error) => (error instanceof Error ? error.message : String(error)),
                )
              : client.transcribeFile(blob, "en").then(
                  () => "ok",
                  (error) => (error instanceof Error ? error.message : String(error)),
                );
          await client.close();
          const operationResult = await operation;
          results.push({
            mode,
            operationResult,
            afterStates: states.slice(before),
            errors,
            instances: FakeWorker.instances,
          });
        } finally {
          await client.close();
        }
      }
      return results;
    });
    for (const item of result as Array<Record<string, unknown>>) {
      assert.equal(item.operationResult, "client closed", JSON.stringify(item));
      const afterStates = item.afterStates as string[];
      assert.equal(afterStates[afterStates.length - 1], "idle", JSON.stringify(item));
      assert.equal(afterStates.includes("ready"), false, JSON.stringify(item));
      assert.equal(afterStates.includes("transcribing"), false, JSON.stringify(item));
      if (item.mode === "prepare") assert.deepEqual(afterStates, ["preparing", "idle"]);
      assert.deepEqual(item.errors, []);
      assert.equal(item.instances, 1);
    }
  } finally {
    await context.close();
  }
});

test("close called from the preparing callback starts no worker", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static instances = 0;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        constructor() {
          FakeWorker.instances++;
        }
        postMessage() {}
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const blob = await (await fetch("/fixture.wav")).blob();
      const results: unknown[] = [];
      for (const mode of ["prepare", "file", "start"]) {
        FakeWorker.instances = 0;
        const states: string[] = [];
        const errors: string[] = [];
        const holder: { client: OtolithClient | null } = { client: null };
        const client = new OtolithClient({
          idleTimeoutMs: 0,
          onState: (state) => {
            states.push(state);
            if (state === "preparing") void holder.client?.close();
          },
          onError: (error) => errors.push(error.message),
        });
        holder.client = client;
        try {
          const operation =
            mode === "prepare"
              ? client.prepare("en")
              : mode === "file"
                ? client.transcribeFile(blob, "en")
                : client.startMicrophone("en");
          const operationResult = await operation.then(
            () => "ok",
            (error) => (error instanceof Error ? error.message : String(error)),
          );
          results.push({
            mode,
            operationResult,
            states,
            errors,
            instances: FakeWorker.instances,
          });
        } finally {
          await client.close();
        }
      }
      return results;
    });
    for (const item of result as Array<Record<string, unknown>>) {
      assert.equal(item.operationResult, "client closed", JSON.stringify(item));
      assert.deepEqual(item.states, ["preparing", "idle"]);
      assert.deepEqual(item.errors, []);
      assert.equal(item.instances, 0);
    }
  } finally {
    await context.close();
  }
});

test("concurrent prepares stay preparing until the last model is ready", async (t: TestContext) => {
  const { context } = await newContext({ delayModelMs: 300 });
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
        onError: (error) => errors.push(error.message),
      });
      try {
        const first = client.prepare("ar");
        await new Promise((resolve) => setTimeout(resolve, 50));
        const second = client.prepare("en");
        await new Promise((resolve) => setTimeout(resolve, 50));
        const third = client.prepare("ru");
        const stats = await Promise.all([first, second, third]);
        const statesBeforeClose = states.slice();
        return {
          statesBeforeClose,
          languages: stats.map((item) => item.language),
          errors,
        };
      } finally {
        await client.close();
      }
    });
    assert.deepEqual(result.statesBeforeClose, [
      "preparing",
      "preparing",
      "preparing",
      "ready",
    ]);
    assert.deepEqual(result.languages, ["ar", "en", "ru"]);
    assert.deepEqual(result.errors, []);
  } finally {
    await context.close();
  }
});

test("closing during file decoding rejects with client closed", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        postMessage(message: { type: string; id?: number; language?: string }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "transcribe-file") {
            send({ type: "file-done", id: message.id, words: [] });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const originalDecode = OfflineAudioContext.prototype.decodeAudioData;
      let decodeStarted = false;
      OfflineAudioContext.prototype.decodeAudioData = function (...args) {
        decodeStarted = true;
        return new Promise((resolve, reject) =>
          setTimeout(() => {
            originalDecode.apply(this, args).then(resolve, reject);
          }, 200),
        );
      };
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
        onError: (error) => errors.push(error.message),
      });
      try {
        await client.prepare("en");
        states.length = 0;
        const blob = await (await fetch("/fixture.wav")).blob();
        const file = client.transcribeFile(blob, "en").then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        for (let i = 0; i < 100 && !states.includes("transcribing"); i++) {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        await new Promise((resolve) => setTimeout(resolve, 40));
        await client.close();
        const statesAfterClose = states.slice();
        const prepared = await client.prepare("en").then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        const nextFile = await client.transcribeFile(blob, "en").then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        const message = await file;
        return { message, statesAfterClose, prepared, nextFile, errors, decodeStarted };
      } finally {
        await client.close();
      }
    });
    assert.equal(result.decodeStarted, true);
    assert.equal(result.message, "client closed");
    assert.deepEqual(result.statesAfterClose, ["preparing", "transcribing", "idle"]);
    assert.equal(result.prepared, "ok");
    assert.equal(result.nextFile, "ok");
    assert.deepEqual(result.errors, []);
  } finally {
    await context.close();
  }
});

test("two concurrent prepares of the same failing model report one error", async (t: TestContext) => {
  const { context } = await newContext({ failFirstModelMs: 200 });
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
        onError: (error) => errors.push(error.message),
      });
      try {
        const first = client.prepare("en").then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        await new Promise((resolve) => setTimeout(resolve, 40));
        const second = client.prepare("en").then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        const results = await Promise.all([first, second]);
        const statesBeforeClose = states.slice();
        return { results, statesBeforeClose, errors };
      } finally {
        await client.close();
      }
    });
    assert.deepEqual(result.results[0], result.results[1]);
    assert.match(result.results[0] ?? "", /HTTP 500/);
    assert.deepEqual(result.statesBeforeClose, ["preparing", "preparing", "error"]);
    assert.equal(result.errors.length, 1, JSON.stringify(result.errors));
    assert.equal(result.errors[0], result.results[0]);
  } finally {
    await context.close();
  }
});

test("concurrent prepare and file transcription on a failing model report one error", async (t: TestContext) => {
  const { context } = await newContext({ failFirstModelMs: 200 });
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
        onError: (error) => errors.push(error.message),
      });
      try {
        const blob = await (await fetch("/fixture.wav")).blob();
        const first = client.prepare("en").then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        await new Promise((resolve) => setTimeout(resolve, 40));
        const second = client.transcribeFile(blob, "en").then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        const results = await Promise.all([first, second]);
        const statesBeforeClose = states.slice();
        return { results, statesBeforeClose, errors };
      } finally {
        await client.close();
      }
    });
    assert.deepEqual(result.results[0], result.results[1]);
    assert.match(result.results[0] ?? "", /HTTP 500/);
    assert.deepEqual(result.statesBeforeClose, ["preparing", "preparing", "error"]);
    assert.equal(result.errors.length, 1, JSON.stringify(result.errors));
    assert.equal(result.errors[0], result.results[0]);
  } finally {
    await context.close();
  }
});

test("stop and close settle with a pending permission prompt and close the context", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        postMessage(message: { type: string; id?: number; language?: string; sessionId?: number }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "session-stop") {
            send({
              type: "finished",
              id: message.id,
              sessionId: message.sessionId,
              events: [],
            });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const OriginalAudioContext = globalThis.AudioContext;
      let contexts = 0;
      let closed = 0;
      globalThis.AudioContext = class extends OriginalAudioContext {
        constructor(...args: ConstructorParameters<typeof AudioContext>) {
          super(...args);
          contexts++;
        }
        close() {
          closed++;
          return super.close();
        }
      };
      navigator.mediaDevices.getUserMedia = () => new Promise(() => {});
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
        onError: (error) => errors.push(error.message),
      });
      const start = client.startMicrophone("en");
      start.catch(() => {});
      for (let i = 0; i < 100 && states[states.length - 1] !== "preparing"; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
      const before = performance.now();
      await client.stopMicrophone();
      const stopElapsed = performance.now() - before;
      const afterStopState = states[states.length - 1];
      const beforeClose = performance.now();
      await client.close();
      const closeElapsed = performance.now() - beforeClose;
      const finalState = states[states.length - 1];
      const prepared = await client.prepare("en").then(
        () => "ok",
        (error) => (error instanceof Error ? error.message : String(error)),
      );
      const afterPrepareState = states[states.length - 1];
      return {
        stopElapsed,
        closeElapsed,
        afterStopState,
        finalState,
        prepared,
        afterPrepareState,
        contexts,
        closed,
        errors,
      };
    });
    assert.ok(result.stopElapsed < 500, `stop took ${result.stopElapsed} ms`);
    assert.ok(result.closeElapsed < 500, `close took ${result.closeElapsed} ms`);
    assert.equal(result.contexts, 1);
    assert.ok(result.closed >= 1);
    assert.match(result.afterStopState, /^(ready|idle)$/);
    assert.equal(result.finalState, "idle");
    assert.equal(result.prepared, "ok");
    assert.equal(result.afterPrepareState, "ready");
    assert.deepEqual(result.errors, []);
  } finally {
    await context.close();
  }
});

test("a fatal worker error during file decoding cancels the old file and reports once", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static instance: FakeWorker | null = null;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        constructor() {
          FakeWorker.instance = this;
        }
        postMessage(message: { type: string; id?: number; language?: string; sessionId?: number }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "transcribe-file") {
            send({ type: "file-done", id: message.id, words: [] });
          }
        }
        terminate() {}
        crash(message: string) {
          this.onerror?.({ preventDefault() {}, message });
        }
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const originalDecode = OfflineAudioContext.prototype.decodeAudioData;
      OfflineAudioContext.prototype.decodeAudioData = function (...args) {
        return new Promise((resolve, reject) =>
          setTimeout(() => {
            originalDecode.apply(this, args).then(resolve, reject);
          }, 200),
        );
      };
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
        onError: (error) => errors.push(error.message),
      });
      try {
        await client.prepare("en");
        const stats = client.getStats().then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        const blob = await (await fetch("/fixture.wav")).blob();
        const oldFile = client.transcribeFile(blob, "en").then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        for (let i = 0; i < 100 && !states.includes("transcribing"); i++) {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        await new Promise((resolve) => setTimeout(resolve, 40));
        FakeWorker.instance?.crash("worker crashed");
        await new Promise((resolve) => setTimeout(resolve, 20));
        const newFile = client.transcribeFile(blob, "en").then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        const oldMessage = await oldFile;
        const newMessage = await newFile;
        const statsMessage = await stats;
        const statesBeforeClose = states.slice();
        return { oldMessage, newMessage, statsMessage, statesBeforeClose, errors };
      } finally {
        await client.close();
      }
    });
    assert.equal(result.oldMessage, "worker crashed");
    assert.equal(result.newMessage, "ok");
    assert.equal(result.statsMessage, "worker crashed");
    assert.equal(result.errors.length, 1, JSON.stringify(result.errors));
    assert.equal(result.errors[0], "worker crashed");
    assert.equal(
      result.statesBeforeClose.filter((state) => state === "error").length,
      1,
      result.statesBeforeClose.join(","),
    );
  } finally {
    await context.close();
  }
});

test("a worker crash while getStats is pending reports one error", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static instance: FakeWorker | null = null;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        constructor() {
          FakeWorker.instance = this;
        }
        postMessage(message: { type: string; id?: number; language?: string }) {
          if (message.type === "init") {
            const data = {
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            };
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          }
        }
        terminate() {}
        crash(message: string) {
          this.onerror?.({ preventDefault() {}, message });
        }
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
        onError: (error) => errors.push(error.message),
      });
      try {
        await client.prepare("en");
        const stats = client.getStats().then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        await new Promise((resolve) => setTimeout(resolve, 20));
        FakeWorker.instance?.crash("worker crashed");
        const message = await stats;
        const statesBeforeClose = states.slice();
        return { message, statesBeforeClose, errors };
      } finally {
        await client.close();
      }
    });
    assert.equal(result.message, "worker crashed");
    assert.deepEqual(result.statesBeforeClose, ["preparing", "ready", "error"]);
    assert.deepEqual(result.errors, ["worker crashed"]);
  } finally {
    await context.close();
  }
});

test("a worker crash while listening with pending getStats stops capture and reports once", async (t: TestContext) => {
  const { context } = await newContext({ trackMicrophones: true });
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static instance: FakeWorker | null = null;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        constructor() {
          FakeWorker.instance = this;
        }
        postMessage(message: { type: string; id?: number; language?: string }) {
          if (message.type === "init") {
            const data = {
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            };
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          } else if (message.type === "session-start") {
            const data = { type: "session-started", id: message.id };
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          }
        }
        terminate() {}
        crash(message: string) {
          this.onerror?.({ preventDefault() {}, message });
        }
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const OriginalAudioContext = globalThis.AudioContext;
      let closed = 0;
      globalThis.AudioContext = class extends OriginalAudioContext {
        close() {
          closed++;
          return super.close();
        }
      };
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
        onError: (error) => errors.push(error.message),
      });
      try {
        await client.startMicrophone("en");
        const stats = client.getStats().then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        await new Promise((resolve) => setTimeout(resolve, 20));
        FakeWorker.instance?.crash("worker crashed");
        const statsMessage = await stats;
        await new Promise((resolve) => setTimeout(resolve, 50));
        const tracks = globalThis.__micStreams.flatMap((stream) =>
          stream.getTracks().map((track) => track.readyState),
        );
        const statesBeforeClose = states.slice();
        return { statsMessage, tracks, closed, statesBeforeClose, errors };
      } finally {
        await client.close();
      }
    });
    assert.equal(result.statsMessage, "worker crashed");
    assert.ok(result.tracks.length > 0 && result.tracks.every((state) => state === "ended"));
    assert.ok(result.closed >= 1);
    assert.equal(
      result.statesBeforeClose.filter((state) => state === "error").length,
      1,
      result.statesBeforeClose.join(","),
    );
    assert.deepEqual(result.errors, ["worker crashed"]);
  } finally {
    await context.close();
  }
});

test("a worker message error without id while getStats is pending reports once", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static instance: FakeWorker | null = null;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        constructor() {
          FakeWorker.instance = this;
        }
        postMessage(message: { type: string; id?: number; language?: string }) {
          if (message.type === "init") {
            const data = {
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            };
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          }
        }
        terminate() {}
        fatal(message: string) {
          this.onmessage?.({ data: { type: "error", message } });
        }
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
        onError: (error) => errors.push(error.message),
      });
      try {
        await client.prepare("en");
        const stats = client.getStats().then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        await new Promise((resolve) => setTimeout(resolve, 20));
        FakeWorker.instance?.fatal("worker crashed");
        const statsMessage = await stats;
        const statesBeforeClose = states.slice();
        return { statsMessage, statesBeforeClose, errors };
      } finally {
        await client.close();
      }
    });
    assert.equal(result.statsMessage, "worker crashed");
    assert.equal(
      result.statesBeforeClose.filter((state) => state === "error").length,
      1,
      result.statesBeforeClose.join(","),
    );
    assert.deepEqual(result.errors, ["worker crashed"]);
  } finally {
    await context.close();
  }
});

test("getStats pending during a model switch rejects without an error state", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        postMessage(message: { type: string; id?: number; language?: string }) {
          if (message.type === "init") {
            const data = {
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            };
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
        onError: (error) => errors.push(error.message),
      });
      try {
        await client.prepare("en");
        const stats = client.getStats().then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        await new Promise((resolve) => setTimeout(resolve, 20));
        const prepared = await client.prepare("ar");
        const statsMessage = await stats;
        const statesBeforeClose = states.slice();
        return { statsMessage, language: prepared.language, statesBeforeClose, errors };
      } finally {
        await client.close();
      }
    });
    assert.match(result.statsMessage, /worker closed/);
    assert.equal(result.language, "ar");
    assert.equal(result.statesBeforeClose.includes("error"), false, result.statesBeforeClose.join(","));
    assert.deepEqual(result.errors, []);
  } finally {
    await context.close();
  }
});

test("cancelling microphone startup during a concurrent prepare ends ready", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        postMessage(message: { type: string; id?: number; language?: string }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            setTimeout(() => {
              send({
                type: "ready",
                id: message.id,
                language: message.language,
                build: "simd",
                threads: 1,
                memoryBytes: 1024,
              });
            }, 300);
          } else if (message.type === "stats") {
            send({
              type: "stats",
              id: message.id,
              language: "en",
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
      });
      try {
        const prepare = client.prepare("en");
        const start = client.startMicrophone("en").catch(
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        await client.stopMicrophone();
        await Promise.all([prepare, start]);
        const stats = await client.getStats();
        const statesBeforeClose = states.slice();
        return { stats, statesBeforeClose };
      } finally {
        await client.close();
      }
    });
    assert.equal(result.stats.language, "en");
    assert.equal(result.statesBeforeClose.includes("idle"), false, result.statesBeforeClose.join(","));
    assert.equal(result.statesBeforeClose[result.statesBeforeClose.length - 1], "ready");
  } finally {
    await context.close();
  }
});

test("overlapping starts after a stop close all AudioContexts", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        postMessage(message: { type: string; id?: number; language?: string; sessionId?: number }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "session-start") {
            send({ type: "session-started", id: message.id });
          } else if (message.type === "session-stop") {
            send({
              type: "finished",
              id: message.id,
              sessionId: message.sessionId,
              events: [],
            });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const OriginalAudioContext = globalThis.AudioContext;
      let contexts = 0;
      let closed = 0;
      globalThis.AudioContext = class extends OriginalAudioContext {
        constructor(...args: ConstructorParameters<typeof AudioContext>) {
          super(...args);
          contexts++;
        }
        close() {
          closed++;
          return super.close();
        }
      };
      let gumCalls = 0;
      const md = navigator.mediaDevices;
      const originalGetUserMedia = md.getUserMedia.bind(md);
      md.getUserMedia = (constraints) => {
        gumCalls++;
        if (gumCalls === 1) return originalGetUserMedia(constraints);
        return new Promise(() => {});
      };
      const { OtolithClient } = await import("/index.js");
      const client = new OtolithClient({ idleTimeoutMs: 0 });
      try {
        await client.startMicrophone("en");
        const stop1 = client.stopMicrophone();
        const start1 = client.startMicrophone("en");
        start1.catch(() => {});
        const start2 = client.startMicrophone("en").then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        await stop1;
        const start2Result = await start2;
        await new Promise((resolve) => setTimeout(resolve, 50));
        await client.stopMicrophone();
        await client.close();
        await new Promise((resolve) => setTimeout(resolve, 50));
        return { start2Result, contexts, closed, gumCalls };
      } finally {
        await client.close();
      }
    });
    assert.match(result.start2Result, /already active/);
    assert.equal(result.contexts, 3);
    assert.equal(result.closed, 3);
  } finally {
    await context.close();
  }
});

test("a worker crash during microphone startup closes the pending AudioContext", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static instance: FakeWorker | null = null;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        constructor() {
          FakeWorker.instance = this;
        }
        postMessage(message: { type: string; id?: number; language?: string }) {
          if (message.type === "init") {
            const data = {
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            };
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          }
        }
        terminate() {}
        crash(message: string) {
          this.onerror?.({ preventDefault() {}, message });
        }
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const OriginalAudioContext = globalThis.AudioContext;
      let contexts = 0;
      let closed = 0;
      globalThis.AudioContext = class extends OriginalAudioContext {
        constructor(...args: ConstructorParameters<typeof AudioContext>) {
          super(...args);
          contexts++;
        }
        close() {
          closed++;
          return super.close();
        }
      };
      navigator.mediaDevices.getUserMedia = () => new Promise(() => {});
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
        onError: (error) => errors.push(error.message),
      });
      const start = client.startMicrophone("en");
      start.catch(() => {});
      for (let i = 0; i < 100 && states[states.length - 1] !== "preparing"; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
      const stats = client.getStats().then(
        () => "ok",
        (error) => (error instanceof Error ? error.message : String(error)),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      FakeWorker.instance?.crash("worker crashed");
      const statsMessage = await stats;
      const statesBeforeClose = states.slice();
      await new Promise((resolve) => setTimeout(resolve, 50));
      await client.stopMicrophone();
      await client.close();
      return { statsMessage, statesBeforeClose, contexts, closed, errors };
    });
    assert.equal(result.statsMessage, "worker crashed");
    assert.deepEqual(result.statesBeforeClose, ["preparing", "error"]);
    assert.equal(result.contexts, 1);
    assert.ok(result.closed >= 1);
    assert.deepEqual(result.errors, ["worker crashed"]);
  } finally {
    await context.close();
  }
});

test("a worker that becomes ready after a cancelled start still hits the idle timeout", async (t: TestContext) => {
  const { context } = await newContext({ delayModelMs: 400 });
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const OriginalWorker = globalThis.Worker;
      let created = 0;
      let terminated = 0;
      globalThis.Worker = class extends OriginalWorker {
        constructor(...args: ConstructorParameters<typeof Worker>) {
          super(...args);
          created++;
        }
        terminate() {
          terminated++;
          super.terminate();
        }
      };
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 150,
        onState: (state) => states.push(state),
      });
      const start = client.startMicrophone("en");
      start.catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 100));
      await client.stopMicrophone();
      for (let i = 0; i < 100 && terminated === 0; i++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return { created, terminated, states };
    });
    assert.equal(result.created, 1);
    assert.ok(result.terminated >= 1, JSON.stringify(result));
    assert.deepEqual(result.states, ["preparing", "idle"]);
  } finally {
    await context.close();
  }
});

test("stopping while getStats is pending still leaves ready or idle state", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        postMessage(message: { type: string; id?: number; language?: string; sessionId?: number }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "session-start") {
            send({ type: "session-started", id: message.id });
          } else if (message.type === "session-stop") {
            send({
              type: "finished",
              id: message.id,
              sessionId: message.sessionId,
              events: [],
            });
          } else if (message.type === "stats") {
            setTimeout(() => {
              send({
                type: "stats",
                id: message.id,
                language: "en",
                build: "simd",
                threads: 1,
                memoryBytes: 1024,
              });
            }, 200);
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
      });
      try {
        await client.startMicrophone("en");
        const stats = client.getStats().then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        await new Promise((resolve) => setTimeout(resolve, 20));
        await client.stopMicrophone();
        const stateAfterStop = states[states.length - 1];
        const statsResult = await stats;
        await new Promise((resolve) => setTimeout(resolve, 20));
        const finalState = states[states.length - 1];
        return { stateAfterStop, statsResult, finalState };
      } finally {
        await client.close();
      }
    });
    assert.match(result.stateAfterStop ?? "", /^(ready|idle)$/);
    assert.equal(result.statsResult, "ok");
    assert.match(result.finalState ?? "", /^(ready|idle)$/);
  } finally {
    await context.close();
  }
});

test("an oversized file is rejected before stopping the microphone", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static instance: FakeWorker | null = null;
        sessionStops = 0;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        constructor() {
          FakeWorker.instance = this;
        }
        postMessage(message: { type: string; id?: number; language?: string; sessionId?: number }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "session-start") {
            send({ type: "session-started", id: message.id });
          } else if (message.type === "session-stop") {
            this.sessionStops++;
            send({
              type: "finished",
              id: message.id,
              sessionId: message.sessionId,
              events: [],
            });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        maxFileBytes: 100,
        onState: (state) => states.push(state),
      });
      try {
        await client.startMicrophone("en");
        const blob = await (await fetch("/fixture.wav")).blob();
        const message = await client.transcribeFile(blob, "ru").then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        return {
          message,
          language: client.transcript.language,
          lastState: states[states.length - 1],
          sessionStops: FakeWorker.instance?.sessionStops ?? 0,
        };
      } finally {
        await client.close();
      }
    });
    assert.match(result.message, /larger than the 100 byte limit/);
    assert.equal(result.language, "en");
    assert.equal(result.lastState, "listening");
    assert.equal(result.sessionStops, 0);
  } finally {
    await context.close();
  }
});

test("a too-long file rejects before a worker is created", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static created = 0;
        static messages = 0;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        constructor() {
          FakeWorker.created++;
        }
        postMessage() {
          FakeWorker.messages++;
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        maxFileSeconds: 1,
        onState: (state) => states.push(state),
        onError: (error) => errors.push(error.message),
      });
      try {
        const blob = await (await fetch("/fixture.wav")).blob();
        const message = await client.transcribeFile(blob, "en").then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        return {
          message,
          states,
          errors,
          created: FakeWorker.created,
          messages: FakeWorker.messages,
        };
      } finally {
        await client.close();
      }
    });
    assert.match(result.message, /longer than the 1 second limit/);
    assert.equal(result.created, 0);
    assert.equal(result.messages, 0);
    assert.deepEqual(result.errors, []);
  } finally {
    await context.close();
  }
});

test("language aliases are sent to the engine as their model language codes", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static instance: FakeWorker | null = null;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        startLanguage = "";
        constructor() {
          FakeWorker.instance = this;
        }
        postMessage(message: {
          type: string;
          id?: number;
          language?: string;
          sessionId?: number;
        }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "session-start") {
            this.startLanguage = message.language ?? "";
            send({ type: "session-started", id: message.id });
          } else if (message.type === "session-stop") {
            send({
              type: "finished",
              id: message.id,
              sessionId: message.sessionId,
              events: [],
            });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const client = new OtolithClient({ idleTimeoutMs: 0 });
      try {
        await client.startMicrophone("ckb");
        return {
          startLanguage: FakeWorker.instance?.startLanguage,
          transcriptLanguage: client.transcript.language,
        };
      } finally {
        await client.stopMicrophone();
        await client.close();
      }
    });
    assert.deepEqual(result, { startLanguage: "ku-Sorani", transcriptLanguage: "ckb" });
  } finally {
    await context.close();
  }
});

test("file validation probes metadata once per transcription", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        postMessage(message: { type: string; id?: number; language?: string }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "transcribe-file") {
            send({ type: "file-done", id: message.id, words: [] });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const OriginalAudio = globalThis.Audio;
      let probes = 0;
      globalThis.Audio = class extends OriginalAudio {
        constructor(...args: ConstructorParameters<typeof Audio>) {
          super(...args);
          probes++;
        }
      };
      const { OtolithClient } = await import("/index.js");
      const client = new OtolithClient({ idleTimeoutMs: 0 });
      try {
        const blob = await (await fetch("/fixture.wav")).blob();
        await client.transcribeFile(blob, "en");
        return { probes };
      } finally {
        await client.close();
      }
    });
    assert.equal(result.probes, 1);
  } finally {
    await context.close();
  }
});

test("file-words messages append incremental pieces into the transcript", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        postMessage(message: { type: string; id?: number; language?: string }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "transcribe-file") {
            send({
              type: "file-words",
              id: message.id,
              words: [{ text: "First", start: 0, end: 1 }],
              progress: 0.5,
            });
            setTimeout(() => {
              send({
                type: "file-words",
                id: message.id,
                words: [{ text: "Second", start: 1, end: 2 }],
                progress: 1,
              });
              send({
                type: "file-done",
                id: message.id,
                words: [
                  { text: "First", start: 0, end: 1 },
                  { text: "Second", start: 1, end: 2 },
                ],
              });
            }, 20);
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const updates: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onTranscript: (transcript) => updates.push(transcript.text),
      });
      try {
        const blob = await (await fetch("/fixture.wav")).blob();
        const transcript = await client.transcribeFile(blob, "en");
        return { text: transcript.text, updates };
      } finally {
        await client.close();
      }
    });
    assert.equal(result.text, "First Second");
    assert.ok(result.updates.includes("First"), JSON.stringify(result.updates));
    assert.ok(result.updates.includes("First Second"), JSON.stringify(result.updates));
  } finally {
    await context.close();
  }
});

test("files with unknown duration are rejected before decoding", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeAudio {
        onloadedmetadata: (() => void) | null = null;
        ondurationchange: (() => void) | null = null;
        onerror: (() => void) | null = null;
        preload = "";
        duration = Infinity;
        set src(_value: string) {
          queueMicrotask(() => this.onloadedmetadata?.());
        }
        removeAttribute() {}
      }
      globalThis.Audio = FakeAudio as unknown as typeof Audio;
      let decodeCalls = 0;
      const originalDecode = OfflineAudioContext.prototype.decodeAudioData;
      OfflineAudioContext.prototype.decodeAudioData = function (...args) {
        decodeCalls++;
        return originalDecode.apply(this, args);
      };
      const { decodeAudioFile } = await import("/index.js");
      const blob = new Blob([new Uint8Array(100)], { type: "audio/wav" });
      const message = await decodeAudioFile(blob).then(
        () => "ok",
        (error) => (error instanceof Error ? error.message : String(error)),
      );
      return { message, decodeCalls };
    });
    assert.match(result.message, /determine audio duration/);
    assert.equal(result.decodeCalls, 0);
  } finally {
    await context.close();
  }
});

test("real worker sends incremental multi-piece file words without duplicates", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const { OtolithClient } = await import("/index.js");
      const updates: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onTranscript: (transcript) => updates.push(transcript.text),
      });
      try {
        const blob = await (await fetch("/long.wav")).blob();
        const transcript = await client.transcribeFile(blob, "en");
        return { text: transcript.text, updates };
      } finally {
        await client.close();
      }
    });
    const text = result.text;
    assert.match(text, /local beer/i);
    assert.match(text, /insects/i);
    const localBeer = text.match(/local beer/gi)?.length ?? 0;
    const insects = text.match(/insects/gi)?.length ?? 0;
    assert.equal(localBeer, 2, text);
    assert.equal(insects, 1, text);
    assert.ok(
      result.updates.some((update) => update.length > 0 && update.length < text.length),
      JSON.stringify(result.updates),
    );
  } finally {
    await context.close();
  }
});

test("close called from onTranscript during reset does not emit preparing", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const { OtolithClient } = await import("/index.js");
      const blob = await (await fetch("/fixture.wav")).blob();
      const results: unknown[] = [];
      for (const mode of ["file", "start"]) {
        const states: string[] = [];
        const errors: string[] = [];
        let closed = false;
        const holder: { client: OtolithClient | null } = { client: null };
        const client = new OtolithClient({
          idleTimeoutMs: 0,
          onState: (state) => states.push(state),
          onError: (error) => errors.push(error.message),
          onTranscript: () => {
            if (!closed) {
              closed = true;
              void holder.client?.close();
            }
          },
        });
        holder.client = client;
        const operation =
          mode === "file" ? client.transcribeFile(blob, "en") : client.startMicrophone("en");
        const message = await operation.then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        results.push({ mode, message, states, errors });
      }
      return results;
    });
    for (const item of result as Array<Record<string, unknown>>) {
      assert.equal(item.message, "client closed", JSON.stringify(item));
      assert.equal(
        (item.states as string[]).includes("preparing"),
        false,
        JSON.stringify(item),
      );
      assert.deepEqual(item.errors, []);
    }
  } finally {
    await context.close();
  }
});

test("a cancelled startup rejects startMicrophone when closed or crashed", async (t: TestContext) => {
  const { context } = await newContext({ delayModelMs: 400 });
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const { OtolithClient } = await import("/index.js");
      const closedStates: string[] = [];
      const closedErrors: string[] = [];
      const closing = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => closedStates.push(state),
        onError: (error) => closedErrors.push(error.message),
      });
      const closedStart = closing.startMicrophone("en").then(
        () => "ok",
        (error) => (error instanceof Error ? error.message : String(error)),
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      await closing.close();
      const closedMessage = await closedStart;

      class FakeWorker {
        static instance: FakeWorker | null = null;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        constructor() {
          FakeWorker.instance = this;
        }
        postMessage(message: { type: string; id?: number; language?: string }) {
          if (message.type === "init") {
            setTimeout(() => {
              if (this.onmessage) {
                this.onmessage({
                  data: {
                    type: "ready",
                    id: message.id,
                    language: message.language,
                    build: "simd",
                    threads: 1,
                    memoryBytes: 1024,
                  },
                });
              }
            }, 400);
          }
        }
        terminate() {}
        crash(message: string) {
          this.onerror?.({ preventDefault() {}, message });
        }
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const crashedStates: string[] = [];
      const crashedErrors: string[] = [];
      const crashing = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => crashedStates.push(state),
        onError: (error) => crashedErrors.push(error.message),
      });
      const crashedStart = crashing.startMicrophone("en").then(
        () => "ok",
        (error) => (error instanceof Error ? error.message : String(error)),
      );
      await new Promise((resolve) => setTimeout(resolve, 50));
      FakeWorker.instance?.crash("worker crashed");
      const crashedMessage = await crashedStart;
      const crashedStatesBeforeClose = crashedStates.slice();
      await crashing.close();
      return {
        closedMessage,
        closedStates,
        closedErrors,
        crashedMessage,
        crashedStates: crashedStatesBeforeClose,
        crashedErrors,
      };
    });
    assert.equal(result.closedMessage, "client closed");
    assert.deepEqual(result.closedStates, ["preparing", "idle"]);
    assert.deepEqual(result.closedErrors, []);
    assert.equal(result.crashedMessage, "worker crashed");
    assert.equal(result.crashedStates.includes("listening"), false, result.crashedStates.join(","));
    assert.equal(result.crashedStates[result.crashedStates.length - 1], "error");
    assert.deepEqual(result.crashedErrors, ["worker crashed"]);
  } finally {
    await context.close();
  }
});

test("prepare can start from the ready state callback of a finished file transcription", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        postMessage(message: { type: string; id?: number; language?: string }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "transcribe-file") {
            send({ type: "file-done", id: message.id, words: [] });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      let nextPrepare: Promise<string> | null = null;
      const holder: { client: OtolithClient | null } = { client: null };
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => {
          if (state === "ready" && nextPrepare === null && holder.client) {
            nextPrepare = holder.client.prepare("en").then(
              (stats) => stats.language,
              (error) => (error instanceof Error ? error.message : String(error)),
            );
          }
        },
      });
      holder.client = client;
      try {
        const blob = await (await fetch("/fixture.wav")).blob();
        await client.transcribeFile(blob, "en");
        const prepareResult = await nextPrepare;
        return { prepareResult };
      } finally {
        await client.close();
      }
    });
    assert.equal(result.prepareResult, "en");
  } finally {
    await context.close();
  }
});

test("the file transcript survives a microphone start from the ready callback", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        postMessage(message: { type: string; id?: number; language?: string; sessionId?: number }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "transcribe-file") {
            const words = [{ text: "Hello", start: 0, end: 1 }];
            send({ type: "file-words", id: message.id, words, progress: 1 });
            send({ type: "file-done", id: message.id, words });
          } else if (message.type === "session-start") {
            send({ type: "session-started", id: message.id });
          } else if (message.type === "session-stop") {
            send({
              type: "finished",
              id: message.id,
              sessionId: message.sessionId,
              events: [],
            });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      let microphoneStart: Promise<string> | null = null;
      const holder: { client: OtolithClient | null } = { client: null };
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => {
          if (state === "ready" && microphoneStart === null && holder.client) {
            microphoneStart = holder.client.startMicrophone("en").then(
              () => "ok",
              (error) => (error instanceof Error ? error.message : String(error)),
            );
          }
        },
      });
      holder.client = client;
      try {
        const blob = await (await fetch("/fixture.wav")).blob();
        const transcript = await client.transcribeFile(blob, "en");
        const microphoneResult = await microphoneStart;
        await client.stopMicrophone();
        return { text: transcript.text, microphoneResult };
      } finally {
        await client.stopMicrophone();
        await client.close();
      }
    });
    assert.equal(result.text, "Hello");
    assert.equal(result.microphoneResult, "ok");
  } finally {
    await context.close();
  }
});

test("stopping a startup with a slow session-stop does not trigger the idle timeout mid-stop", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        postMessage(message: { type: string; id?: number; language?: string; sessionId?: number }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "session-start") {
            send({ type: "session-started", id: message.id });
          } else if (message.type === "session-stop") {
            setTimeout(() => {
              send({
                type: "finished",
                id: message.id,
                sessionId: message.sessionId,
                events: [],
              });
            }, 200);
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 50,
        onState: (state) => states.push(state),
        onError: (error) => errors.push(error.message),
      });
      await client.prepare("en");
      const start = client.startMicrophone("en").catch(
        (error) => (error instanceof Error ? error.message : String(error)),
      );
      const stop = client.stopMicrophone();
      await Promise.all([start, stop]);
      await new Promise((resolve) => setTimeout(resolve, 350));
      return { states, errors };
    });
    assert.deepEqual(result.errors, []);
    assert.equal(result.states.includes("error"), false, result.states.join(","));
    assert.match(result.states[result.states.length - 1] ?? "", /^(ready|idle)$/);
  } finally {
    await context.close();
  }
});

test("retrying a failed microphone start from onError releases the busy slot and idles", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static failInit = true;
        static created = 0;
        static terminated = 0;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        constructor() {
          FakeWorker.created++;
        }
        postMessage(message: { type: string; id?: number; language?: string; sessionId?: number }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            if (FakeWorker.failInit) {
              FakeWorker.failInit = false;
              setTimeout(() => send({ type: "error", id: message.id, message: "HTTP 500" }), 50);
            } else {
              send({
                type: "ready",
                id: message.id,
                language: message.language,
                build: "simd",
                threads: 1,
                memoryBytes: 1024,
              });
            }
          } else if (message.type === "session-start") {
            send({ type: "session-started", id: message.id });
          } else if (message.type === "session-stop") {
            send({
              type: "finished",
              id: message.id,
              sessionId: message.sessionId,
              events: [],
            });
          }
        }
        terminate() {
          FakeWorker.terminated++;
        }
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      let retry: Promise<string> | null = null;
      const holder: { client: OtolithClient | null } = { client: null };
      const client = new OtolithClient({
        idleTimeoutMs: 50,
        onState: (state) => states.push(state),
        onError: (error) => {
          errors.push(error.message);
          if (retry === null && holder.client) {
            retry = holder.client.startMicrophone("en").then(
              () => "ok",
              (err) => (err instanceof Error ? err.message : String(err)),
            );
          }
        },
      });
      holder.client = client;
      try {
        const firstMessage = await client.startMicrophone("en").then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        const retryMessage = await retry;
        await client.stopMicrophone();
        const terminatedBeforeIdle = FakeWorker.terminated;
        for (let i = 0; i < 100 && FakeWorker.terminated < 2; i++) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const prepared = await client.prepare("en");
        const stateAfterPrepare = states[states.length - 1];
        return {
          firstMessage,
          retryMessage,
          errors,
          terminatedBeforeIdle,
          terminatedAfterIdle: FakeWorker.terminated,
          preparedLanguage: prepared.language,
          stateAfterPrepare,
        };
      } finally {
        await client.close();
      }
    });
    assert.equal(result.firstMessage, "HTTP 500");
    assert.equal(result.retryMessage, "ok");
    assert.deepEqual(result.errors, ["HTTP 500"]);
    assert.ok(result.terminatedBeforeIdle >= 1);
    assert.ok(result.terminatedAfterIdle >= 2, JSON.stringify(result));
    assert.equal(result.preparedLanguage, "en");
    assert.equal(result.stateAfterPrepare, "ready");
  } finally {
    await context.close();
  }
});

test("prepare can start from the error callback of a failed file transcription", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        postMessage(message: { type: string; id?: number; language?: string }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "transcribe-file") {
            send({ type: "error", id: message.id, message: "decode failed" });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const errors: string[] = [];
      let retry: Promise<string> | null = null;
      const holder: { client: OtolithClient | null } = { client: null };
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onError: (error) => {
          errors.push(error.message);
          if (retry === null && holder.client) {
            retry = holder.client.prepare("en").then(
              (stats) => stats.language,
              (err) => (err instanceof Error ? err.message : String(err)),
            );
          }
        },
      });
      holder.client = client;
      try {
        const blob = await (await fetch("/fixture.wav")).blob();
        const message = await client.transcribeFile(blob, "en").then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        const retryResult = await retry;
        return { message, retryResult, errors };
      } finally {
        await client.close();
      }
    });
    assert.equal(result.message, "decode failed");
    assert.equal(result.retryResult, "en");
    assert.deepEqual(result.errors, ["decode failed"]);
  } finally {
    await context.close();
  }
});

test("closing during a decode releases the in-flight slot for a new prepare and its idle timer", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static created = 0;
        static terminated = 0;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        constructor() {
          FakeWorker.created++;
        }
        postMessage(message: { type: string; id?: number; language?: string }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          }
        }
        terminate() {
          FakeWorker.terminated++;
        }
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const originalDecode = OfflineAudioContext.prototype.decodeAudioData;
      OfflineAudioContext.prototype.decodeAudioData = function (...args) {
        return new Promise((resolve, reject) =>
          setTimeout(() => {
            originalDecode.apply(this, args).then(resolve, reject);
          }, 300),
        );
      };
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 50,
        onState: (state) => states.push(state),
        onError: (error) => errors.push(error.message),
      });
      try {
        await client.prepare("en");
        const blob = await (await fetch("/fixture.wav")).blob();
        const oldFile = client.transcribeFile(blob, "en").then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        for (let i = 0; i < 100 && !states.includes("transcribing"); i++) {
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        await client.close();
        const prepared = await client.prepare("en");
        const stateAfterPrepare = states[states.length - 1];
        const oldMessage = await oldFile;
        const stateAfterOldDecode = states[states.length - 1];
        for (let i = 0; i < 100 && FakeWorker.terminated < 2; i++) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        return {
          preparedLanguage: prepared.language,
          stateAfterPrepare,
          oldMessage,
          stateAfterOldDecode,
          terminated: FakeWorker.terminated,
          errors,
          states,
        };
      } finally {
        await client.close();
      }
    });
    assert.equal(result.preparedLanguage, "en");
    assert.equal(result.stateAfterPrepare, "ready");
    assert.equal(result.oldMessage, "client closed");
    assert.ok(result.terminated >= 2, JSON.stringify(result));
    assert.deepEqual(result.errors, []);
  } finally {
    await context.close();
  }
});

test("closing from the start reset callback leaves a reusable client", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static created = 0;
        static terminated = 0;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        constructor() {
          FakeWorker.created++;
        }
        postMessage(message: { type: string; id?: number; language?: string }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          }
        }
        terminate() {
          FakeWorker.terminated++;
        }
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      let closed = false;
      const holder: { client: OtolithClient | null } = { client: null };
      const client = new OtolithClient({
        idleTimeoutMs: 50,
        onState: (state) => states.push(state),
        onError: (error) => errors.push(error.message),
        onTranscript: () => {
          if (!closed) {
            closed = true;
            void holder.client?.close();
          }
        },
      });
      holder.client = client;
      try {
        const closedMessage = await client.startMicrophone("en").then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        const prepared = await client.prepare("en");
        const stateAfterPrepare = states[states.length - 1];
        for (let i = 0; i < 100 && FakeWorker.terminated === 0; i++) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        return {
          closedMessage,
          preparedLanguage: prepared.language,
          stateAfterPrepare,
          created: FakeWorker.created,
          terminated: FakeWorker.terminated,
          errors,
        };
      } finally {
        await client.close();
      }
    });
    assert.equal(result.closedMessage, "client closed");
    assert.equal(result.preparedLanguage, "en");
    assert.equal(result.stateAfterPrepare, "ready");
    assert.equal(result.created, 1);
    assert.ok(result.terminated >= 1, JSON.stringify(result));
    assert.deepEqual(result.errors, []);
  } finally {
    await context.close();
  }
});

test("transcribeFile near the idle timeout clears the timer during metadata probing", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static created = 0;
        static terminated = 0;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        constructor() {
          FakeWorker.created++;
        }
        postMessage(message: { type: string; id?: number; language?: string }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "transcribe-file") {
            send({ type: "file-done", id: message.id, words: [] });
          }
        }
        terminate() {
          FakeWorker.terminated++;
        }
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      class FakeAudio {
        onloadedmetadata: (() => void) | null = null;
        ondurationchange: (() => void) | null = null;
        onerror: (() => void) | null = null;
        preload = "";
        duration = 10;
        set src(_value: string) {
          setTimeout(() => this.onloadedmetadata?.(), 200);
        }
        removeAttribute() {}
      }
      globalThis.Audio = FakeAudio as unknown as typeof Audio;
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 50,
        onState: (state) => states.push(state),
      });
      try {
        await client.prepare("en");
        states.length = 0;
        const blob = await (await fetch("/fixture.wav")).blob();
        await client.transcribeFile(blob, "en");
        const statesBeforeClose = states.slice();
        return {
          states: statesBeforeClose,
          created: FakeWorker.created,
          terminated: FakeWorker.terminated,
        };
      } finally {
        await client.close();
      }
    });
    assert.deepEqual(result.states, ["preparing", "transcribing", "ready"]);
    assert.equal(result.created, 1);
    assert.equal(result.terminated, 0);
  } finally {
    await context.close();
  }
});

test("a crash during startup rejects the old start even when onError retries prepare", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static instance: FakeWorker | null = null;
        static created = 0;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        constructor() {
          FakeWorker.created++;
          FakeWorker.instance = this;
        }
        postMessage(message: { type: string; id?: number; language?: string }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            const reply = () =>
              send({
                type: "ready",
                id: message.id,
                language: message.language,
                build: "simd",
                threads: 1,
                memoryBytes: 1024,
              });
            if (FakeWorker.created === 1) setTimeout(reply, 400);
            else reply();
          }
        }
        terminate() {}
        crash(message: string) {
          this.onerror?.({ preventDefault() {}, message });
        }
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      let retry: Promise<string> | null = null;
      const holder: { client: OtolithClient | null } = { client: null };
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
        onError: (error) => {
          errors.push(error.message);
          if (retry === null && holder.client) {
            retry = holder.client.prepare("en").then(
              (stats) => stats.language,
              (err) => (err instanceof Error ? err.message : String(err)),
            );
          }
        },
      });
      holder.client = client;
      try {
        const startMessage = client.startMicrophone("en").then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        await new Promise((resolve) => setTimeout(resolve, 50));
        FakeWorker.instance?.crash("worker crashed");
        const message = await startMessage;
        const retryResult = await retry;
        const statesBeforeClose = states.slice();
        return { message, retryResult, errors, statesBeforeClose };
      } finally {
        await client.close();
      }
    });
    assert.equal(result.message, "worker crashed");
    assert.equal(result.retryResult, "en");
    assert.deepEqual(result.errors, ["worker crashed"]);
    assert.equal(result.statesBeforeClose.includes("listening"), false, result.statesBeforeClose.join(","));
    assert.equal(result.statesBeforeClose[result.statesBeforeClose.length - 1], "ready");
  } finally {
    await context.close();
  }
});

test("a microphone restarted from the reset callback delivers audio", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static pushes = 0;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        postMessage(message: {
          type: string;
          id?: number;
          language?: string;
          sessionId?: number;
        }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "session-start") {
            send({ type: "session-started", id: message.id });
          } else if (message.type === "session-push") {
            FakeWorker.pushes++;
            if (FakeWorker.pushes === 1) {
              send({
                type: "events",
                sessionId: message.sessionId,
                events: [{ type: "commit", words: [{ text: "Hello", start: 0, end: 1 }] }],
              });
            }
          } else if (message.type === "session-stop") {
            send({
              type: "finished",
              id: message.id,
              sessionId: message.sessionId,
              events: [],
            });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const errors: string[] = [];
      let triggered = false;
      let retry: Promise<string> | null = null;
      const holder: { client: OtolithClient | null } = { client: null };
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onError: (error) => errors.push(error.message),
        onTranscript: () => {
          if (!triggered && holder.client) {
            triggered = true;
            const active = holder.client;
            void active.close();
            retry = active.startMicrophone("en").then(
              () => "ok",
              (error) => (error instanceof Error ? error.message : String(error)),
            );
          }
        },
      });
      holder.client = client;
      try {
        const firstMessage = await client.startMicrophone("en").then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        const retryMessage = await retry;
        for (let i = 0; i < 200 && !client.transcript.text.includes("Hello"); i++) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const text = client.transcript.text;
        await client.stopMicrophone();
        return { firstMessage, retryMessage, text, pushes: FakeWorker.pushes, errors };
      } finally {
        await client.stopMicrophone();
        await client.close();
      }
    });
    assert.equal(result.firstMessage, "client closed");
    assert.equal(result.retryMessage, "ok");
    assert.equal(result.text, "Hello");
    assert.ok(result.pushes > 0);
    assert.deepEqual(result.errors, []);
  } finally {
    await context.close();
  }
});

test("a fire-and-forget close does not close or silence an immediate new microphone", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static pushes = 0;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        postMessage(message: {
          type: string;
          id?: number;
          language?: string;
          sessionId?: number;
        }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "session-start") {
            send({ type: "session-started", id: message.id });
          } else if (message.type === "session-push") {
            FakeWorker.pushes++;
            if (FakeWorker.pushes === 1) {
              send({
                type: "events",
                sessionId: message.sessionId,
                events: [{ type: "commit", words: [{ text: "Hello", start: 0, end: 1 }] }],
              });
            }
          } else if (message.type === "session-stop") {
            send({
              type: "finished",
              id: message.id,
              sessionId: message.sessionId,
              events: [],
            });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const OriginalAudioContext = globalThis.AudioContext;
      let closes = 0;
      globalThis.AudioContext = class extends OriginalAudioContext {
        close() {
          closes++;
          const result = super.close();
          return new Promise((resolve) => setTimeout(() => result.then(resolve, resolve), 100));
        }
      };
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
        onError: (error) => errors.push(error.message),
      });
      try {
        await client.startMicrophone("en");
        const closing = client.close();
        const retry = client.startMicrophone("en").then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        const retryMessage = await retry;
        const stateAfterRetry = states[states.length - 1];
        await closing;
        const stateAfterClosing = states[states.length - 1];
        for (let i = 0; i < 200 && !client.transcript.text.includes("Hello"); i++) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const text = client.transcript.text;
        return { retryMessage, stateAfterRetry, stateAfterClosing, text, pushes: FakeWorker.pushes, closes, errors };
      } finally {
        await client.stopMicrophone();
        await client.close();
      }
    });
    assert.equal(result.retryMessage, "ok");
    assert.equal(result.stateAfterRetry, "listening");
    assert.equal(result.stateAfterClosing, "listening");
    assert.equal(result.text, "Hello");
    assert.ok(result.pushes > 0);
    assert.deepEqual(result.errors, []);
  } finally {
    await context.close();
  }
});

test("a failed start overlapping a fast new start and stop still reaches ready", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static created = 0;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        constructor() {
          FakeWorker.created++;
        }
        postMessage(message: { type: string; id?: number; language?: string; sessionId?: number }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            if (FakeWorker.created === 1) {
              send({ type: "error", id: message.id, message: "HTTP 500" });
            } else {
              send({
                type: "ready",
                id: message.id,
                language: message.language,
                build: "simd",
                threads: 1,
                memoryBytes: 1024,
              });
            }
          } else if (message.type === "session-start") {
            send({ type: "session-started", id: message.id });
          } else if (message.type === "session-stop") {
            send({
              type: "finished",
              id: message.id,
              sessionId: message.sessionId,
              events: [],
            });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const OriginalAudioContext = globalThis.AudioContext;
      globalThis.AudioContext = class extends OriginalAudioContext {
        close() {
          const result = super.close();
          result.catch(() => {});
          return new Promise((resolve) => setTimeout(resolve, 200));
        }
      };
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
        onError: (error) => errors.push(error.message),
      });
      try {
        const first = client.startMicrophone("en").catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 40));
        const second = client.startMicrophone("en").catch(() => {});
        const stop = client.stopMicrophone();
        await Promise.allSettled([first, second, stop]);
        const statesBeforeClose = states.slice();
        return { statesBeforeClose, errors };
      } finally {
        await client.close();
      }
    });
    assert.equal(
      ["preparing"].includes(result.statesBeforeClose[result.statesBeforeClose.length - 1] ?? ""),
      false,
      result.statesBeforeClose.join(","),
    );
    assert.match(
      result.statesBeforeClose[result.statesBeforeClose.length - 1] ?? "",
      /^(ready|idle)$/,
    );
  } finally {
    await context.close();
  }
});

test("stopping a newer pending start closes its AudioContext despite an older failed mic", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static sessionStarts = 0;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        postMessage(message: { type: string; id?: number; language?: string; sessionId?: number }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "session-start") {
            FakeWorker.sessionStarts++;
            if (FakeWorker.sessionStarts === 1) {
              send({ type: "error", id: message.id, message: "start failed" });
            } else {
              send({ type: "session-started", id: message.id });
            }
          } else if (message.type === "session-stop") {
            send({
              type: "finished",
              id: message.id,
              sessionId: message.sessionId,
              events: [],
            });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const OriginalAudioContext = globalThis.AudioContext;
      let contexts = 0;
      let closed = 0;
      globalThis.AudioContext = class extends OriginalAudioContext {
        constructor(...args: ConstructorParameters<typeof AudioContext>) {
          super(...args);
          contexts++;
        }
        close() {
          closed++;
          const result = super.close();
          result.catch(() => {});
          return new Promise((resolve) => setTimeout(resolve, 200));
        }
      };
      let gumCalls = 0;
      const md = navigator.mediaDevices;
      const originalGetUserMedia = md.getUserMedia.bind(md);
      md.getUserMedia = (constraints) => {
        gumCalls++;
        if (gumCalls === 1) return originalGetUserMedia(constraints);
        return new Promise(() => {});
      };
      const { OtolithClient } = await import("/index.js");
      const errors: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onError: (error) => errors.push(error.message),
      });
      try {
        const first = client.startMicrophone("en").catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 50));
        const second = client.startMicrophone("en").catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, 50));
        await client.stopMicrophone();
        const afterStop = { contexts, closed };
        await new Promise((resolve) => setTimeout(resolve, 250));
        await first;
        return { afterStop, final: { contexts, closed }, errors };
      } finally {
        await client.close();
      }
    });
    assert.equal(result.afterStop.contexts, 2);
    assert.equal(result.afterStop.closed, 2);
    assert.equal(result.final.closed, 2);
    assert.deepEqual(result.errors, []);
  } finally {
    await context.close();
  }
});

test("one failed shared init reports once when onError retries", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static failInit = true;
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        postMessage(message: { type: string; id?: number; language?: string }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            if (FakeWorker.failInit) {
              FakeWorker.failInit = false;
              setTimeout(() => send({ type: "error", id: message.id, message: "HTTP 500" }), 50);
            } else {
              send({
                type: "ready",
                id: message.id,
                language: message.language,
                build: "simd",
                threads: 1,
                memoryBytes: 1024,
              });
            }
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      let retry: Promise<string> | null = null;
      const holder: { client: OtolithClient | null } = { client: null };
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
        onError: (error) => {
          errors.push(error.message);
          if (retry === null && holder.client) {
            retry = holder.client.prepare("en").then(
              (stats) => stats.language,
              (err) => (err instanceof Error ? err.message : String(err)),
            );
          }
        },
      });
      holder.client = client;
      try {
        const first = client.prepare("en").then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        await new Promise((resolve) => setTimeout(resolve, 20));
        const second = client.prepare("en").then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        const results = await Promise.all([first, second]);
        const retryResult = await retry;
        const statesBeforeClose = states.slice();
        return { results, retryResult, errors, statesBeforeClose };
      } finally {
        await client.close();
      }
    });
    assert.deepEqual(result.results, ["HTTP 500", "HTTP 500"]);
    assert.equal(result.retryResult, "en");
    assert.equal(result.errors.length, 1, JSON.stringify(result.errors));
    assert.equal(result.errors[0], "HTTP 500");
    assert.equal(
      result.statesBeforeClose.filter((state) => state === "error").length,
      1,
      result.statesBeforeClose.join(","),
    );
  } finally {
    await context.close();
  }
});

test("a pending getStats finishing during stopMicrophone does not trigger the idle timeout", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        postMessage(message: { type: string; id?: number; language?: string; sessionId?: number }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "session-start") {
            send({ type: "session-started", id: message.id });
          } else if (message.type === "session-stop") {
            setTimeout(() => {
              send({
                type: "finished",
                id: message.id,
                sessionId: message.sessionId,
                events: [],
              });
            }, 200);
          } else if (message.type === "stats") {
            setTimeout(() => {
              send({
                type: "stats",
                id: message.id,
                language: "en",
                build: "simd",
                threads: 1,
                memoryBytes: 1024,
              });
            }, 80);
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 50,
        onState: (state) => states.push(state),
        onError: (error) => errors.push(error.message),
      });
      try {
        await client.startMicrophone("en");
        const stats = client.getStats().then(
          (value) => value.language,
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        const stop = client.stopMicrophone();
        const statsResult = await stats;
        await stop;
        const stateAfterStop = states[states.length - 1];
        const errorsAfterStop = errors.slice();
        await new Promise((resolve) => setTimeout(resolve, 80));
        return {
          statsResult,
          stateAfterStop,
          errors: errorsAfterStop,
          finalState: states[states.length - 1],
          allStates: states,
        };
      } finally {
        await client.close();
      }
    });
    assert.equal(result.statsResult, "en");
    assert.match(result.stateAfterStop ?? "", /^(ready|idle)$/);
    assert.deepEqual(result.errors, []);
    assert.equal(result.allStates.includes("error"), false, result.allStates.join(","));
  } finally {
    await context.close();
  }
});

test("paragraph markers format text but stay out of transcript words", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        postMessage(message: { type: string; id?: number; language?: string }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "transcribe-file") {
            send({
              type: "file-done",
              id: message.id,
              words: [
                { text: "First", start: 0, end: 1 },
                { text: "\n", start: 1, end: 1, join: true },
                { text: "Second", start: 1, end: 2 },
              ],
            });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const client = new OtolithClient({ idleTimeoutMs: 0 });
      try {
        const blob = await (await fetch("/fixture.wav")).blob();
        const transcript = await client.transcribeFile(blob, "en");
        return { text: transcript.text, words: transcript.words.map((word) => word.text) };
      } finally {
        await client.close();
      }
    });
    assert.equal(result.text, "First\nSecond");
    assert.deepEqual(result.words, ["First", "Second"]);
  } finally {
    await context.close();
  }
});

test("stopping from the reset callback does not prepare or create a worker", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static created = 0;
        constructor() {
          FakeWorker.created++;
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const errors: string[] = [];
      let triggered = false;
      let stop: Promise<string> | null = null;
      const holder: { client: OtolithClient | null } = { client: null };
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
        onError: (error) => errors.push(error.message),
        onTranscript: () => {
          if (!triggered && holder.client) {
            triggered = true;
            stop = holder.client.stopMicrophone().then(
              (transcript) => transcript.text,
              (error) => (error instanceof Error ? error.message : String(error)),
            );
          }
        },
      });
      holder.client = client;
      try {
        const start = await client.startMicrophone("en").then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        const stopped = await stop;
        return { start, stopped, states: states.slice(), errors, workers: FakeWorker.created };
      } finally {
        await client.close();
      }
    });
    assert.equal(result.start, "ok");
    assert.equal(result.stopped, "");
    assert.deepEqual(result.states, []);
    assert.equal(result.workers, 0);
    assert.deepEqual(result.errors, []);
  } finally {
    await context.close();
  }
});

test("a prepare racing a microphone start keeps the newer language in getStats", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static currentLanguage = "";
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        postMessage(message: {
          type: string;
          id?: number;
          language?: string;
          sessionId?: number;
        }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            setTimeout(() => {
              send({
                type: "ready",
                id: message.id,
                language: message.language,
                build: "simd",
                threads: 1,
                memoryBytes: 1024,
              });
            }, 30);
          } else if (message.type === "session-start") {
            FakeWorker.currentLanguage = message.language ?? "";
            send({ type: "session-started", id: message.id });
          } else if (message.type === "session-stop") {
            send({
              type: "finished",
              id: message.id,
              sessionId: message.sessionId,
              events: [],
            });
          } else if (message.type === "stats") {
            send({
              type: "stats",
              id: message.id,
              language: FakeWorker.currentLanguage,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const errors: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onError: (error) => errors.push(error.message),
      });
      try {
        const prepared = client.prepare("en").then(
          (stats) => stats.language,
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        const started = client.startMicrophone("ru").then(
          () => "ok",
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        const preparedLanguage = await prepared;
        const startResult = await started;
        const stats = await client.getStats();
        return {
          preparedLanguage,
          startResult,
          statsLanguage: stats.language,
          transcriptLanguage: client.transcript.language,
          errors,
        };
      } finally {
        await client.stopMicrophone().catch(() => {});
        await client.close();
      }
    });
    assert.equal(result.preparedLanguage, "en");
    assert.equal(result.startResult, "ok");
    assert.equal(result.statsLanguage, "ru");
    assert.equal(result.transcriptLanguage, "ru");
    assert.deepEqual(result.errors, []);
  } finally {
    await context.close();
  }
});

test("mic worklet flushes resampled samples on request", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const posted: unknown[] = [];
      const port = {
        onmessage: null as ((event: { data: unknown }) => void) | null,
        postMessage(data: unknown) {
          posted.push(data);
        },
      };
      type Processor = {
        port: typeof port;
        process(inputs: Float32Array[][]): boolean;
      };
      let registered: (new () => Processor) | null = null;
      const scope = globalThis as Record<string, unknown>;
      scope.sampleRate = 48000;
      scope.AudioWorkletProcessor = class {
        port = port;
      };
      scope.registerProcessor = (_name: string, processor: unknown) => {
        registered = processor as new () => Processor;
      };
      const source = await (await fetch("/mic-worklet.js")).text();
      new Function(source)();
      if (!registered) throw new Error("processor was not registered");
      const processor = new registered();
      const input = new Float32Array(128).fill(0.5);
      let chunks = 0;
      for (let i = 0; i < 200; i++) {
        processor.process([[input]]);
        if (posted.some((item) => item instanceof Float32Array)) {
          chunks++;
          break;
        }
      }
      processor.process([[input]]);
      const beforeFlush = posted.filter((item) => item instanceof Float32Array).length;
      port.onmessage?.({ data: "flush" });
      const last = posted[posted.length - 1];
      const flushed = posted[posted.length - 2];
      return {
        chunks,
        beforeFlush,
        last,
        flushedLength: flushed instanceof Float32Array ? flushed.length : -1,
        flushedValues: flushed instanceof Float32Array ? Array.from(flushed) : [],
      };
    });
    assert.equal(result.chunks, 1);
    assert.equal(result.beforeFlush, 1);
    assert.equal(result.last, "flushed");
    assert.ok(result.flushedLength > 0 && result.flushedLength < 640, JSON.stringify(result));
    assert.ok(
      result.flushedValues.every((value) => Math.abs(value - 0.5) < 0.01),
      JSON.stringify(result.flushedValues),
    );
  } finally {
    await context.close();
  }
});

test("stopping a live microphone flushes buffered worklet audio before session-stop", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const OriginalAudioWorkletNode = globalThis.AudioWorkletNode;
      class FlushableAudioWorkletNode extends OriginalAudioWorkletNode {
        constructor(...args: ConstructorParameters<typeof AudioWorkletNode>) {
          super(...args);
          const fakePort = {
            onmessage: null as ((event: { data: unknown }) => void) | null,
            postMessage(data: unknown) {
              if (data !== "flush") return;
              const out = Float32Array.from([0.25, -0.25]);
              queueMicrotask(() => {
                fakePort.onmessage?.({ data: out });
                fakePort.onmessage?.({ data: "flushed" });
              });
            },
          };
          Object.defineProperty(this, "port", { value: fakePort });
        }
      }
      globalThis.AudioWorkletNode = FlushableAudioWorkletNode;
      class FakeWorker {
        static events: string[] = [];
        static pushSizes: number[] = [];
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        postMessage(message: {
          type: string;
          id?: number;
          language?: string;
          sessionId?: number;
          samples?: Float32Array;
        }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            send({
              type: "ready",
              id: message.id,
              language: message.language,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          } else if (message.type === "session-start") {
            send({ type: "session-started", id: message.id });
          } else if (message.type === "session-push") {
            FakeWorker.events.push("push");
            FakeWorker.pushSizes.push(message.samples?.length ?? -1);
          } else if (message.type === "session-stop") {
            FakeWorker.events.push("stop");
            send({
              type: "finished",
              id: message.id,
              sessionId: message.sessionId,
              events: [],
            });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const errors: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onError: (error) => errors.push(error.message),
      });
      try {
        await client.startMicrophone("en");
        await client.stopMicrophone();
        return {
          events: FakeWorker.events.slice(),
          pushSizes: FakeWorker.pushSizes.slice(),
          errors,
        };
      } finally {
        await client.close();
      }
    });
    assert.deepEqual(result.events, ["push", "stop"]);
    assert.deepEqual(result.pushSizes, [2]);
    assert.deepEqual(result.errors, []);
  } finally {
    await context.close();
  }
});

test("a microphone started from prepare's preparing callback keeps its language in getStats", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      class FakeWorker {
        static currentLanguage = "";
        onmessage: ((event: { data: unknown }) => void) | null = null;
        onerror: ((event: unknown) => void) | null = null;
        onmessageerror: (() => void) | null = null;
        postMessage(message: {
          type: string;
          id?: number;
          language?: string;
          sessionId?: number;
        }) {
          const send = (data: unknown) =>
            queueMicrotask(() => {
              if (this.onmessage) this.onmessage({ data });
            });
          if (message.type === "init") {
            setTimeout(() => {
              send({
                type: "ready",
                id: message.id,
                language: message.language,
                build: "simd",
                threads: 1,
                memoryBytes: 1024,
              });
            }, 30);
          } else if (message.type === "session-start") {
            FakeWorker.currentLanguage = message.language ?? "";
            send({ type: "session-started", id: message.id });
          } else if (message.type === "session-stop") {
            send({
              type: "finished",
              id: message.id,
              sessionId: message.sessionId,
              events: [],
            });
          } else if (message.type === "stats") {
            send({
              type: "stats",
              id: message.id,
              language: FakeWorker.currentLanguage,
              build: "simd",
              threads: 1,
              memoryBytes: 1024,
            });
          }
        }
        terminate() {}
      }
      globalThis.Worker = FakeWorker as unknown as typeof Worker;
      const { OtolithClient } = await import("/index.js");
      const errors: string[] = [];
      let triggered = false;
      let start: Promise<string> | null = null;
      const holder: { client: OtolithClient | null } = { client: null };
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onError: (error) => errors.push(error.message),
        onState: (state) => {
          if (!triggered && state === "preparing" && holder.client) {
            triggered = true;
            start = holder.client.startMicrophone("ru").then(
              () => "ok",
              (error) => (error instanceof Error ? error.message : String(error)),
            );
          }
        },
      });
      holder.client = client;
      try {
        const preparedLanguage = await client.prepare("en").then(
          (stats) => stats.language,
          (error) => (error instanceof Error ? error.message : String(error)),
        );
        const startResult = await start;
        const stats = await client.getStats();
        return {
          preparedLanguage,
          startResult,
          statsLanguage: stats.language,
          transcriptLanguage: client.transcript.language,
          errors,
        };
      } finally {
        await client.stopMicrophone().catch(() => {});
        await client.close();
      }
    });
    assert.equal(result.preparedLanguage, "en");
    assert.equal(result.startResult, "ok");
    assert.equal(result.statsLanguage, "ru");
    assert.equal(result.transcriptLanguage, "ru");
    assert.deepEqual(result.errors, []);
  } finally {
    await context.close();
  }
});

test("stop followed immediately by start keeps the new microphone live", async (t: TestContext) => {
  const { context } = await newContext({ trackMicrophones: true });
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
      });
      try {
        await client.startMicrophone("en");
        const stop = client.stopMicrophone();
        const start = client.startMicrophone("en");
        await Promise.all([stop, start]);
        const lastState = states[states.length - 1];
        const trackStates = globalThis.__micStreams.map((stream) =>
          stream.getTracks().map((track) => track.readyState).join(","),
        );
        for (let i = 0; i < 600 && !/beer/i.test(client.transcript.text); i++) {
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        const text = client.transcript.text;
        return { lastState, trackStates, text };
      } finally {
        await client.stopMicrophone();
        await client.close();
      }
    });
    assert.ok(result.trackStates.length >= 2, JSON.stringify(result.trackStates));
    assert.equal(result.trackStates[0], "ended");
    assert.equal(result.trackStates[result.trackStates.length - 1], "live");
    assert.equal(result.lastState, "listening");
    assert.match(result.text, /beer/i);
  } finally {
    await context.close();
  }
});

test("getStats near the idle timeout does not kill the worker", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const { OtolithClient } = await import("/index.js");
      const OriginalWorker = globalThis.Worker;
      globalThis.Worker = class extends OriginalWorker {
        set onmessage(handler) {
          super.onmessage = (event) => {
            if (event.data && event.data.type === "stats") {
              setTimeout(() => handler?.call(this, event), 150);
            } else {
              handler?.call(this, event);
            }
          };
        }
      };
      const client = new OtolithClient({ idleTimeoutMs: 60 });
      try {
        await client.prepare("en");
        const stats = await client.getStats();
        return { language: stats.language, threads: stats.threads, error: "" };
      } catch (error) {
        return { language: "", threads: 0, error: error instanceof Error ? error.message : String(error) };
      } finally {
        await client.close();
      }
    });
    assert.equal(result.error, "");
    assert.equal(result.language, "en");
    assert.equal(result.threads, 1);
  } finally {
    await context.close();
  }
});

test("stopping during microphone startup does not open the microphone or listen", async (t: TestContext) => {
  const { context } = await newContext({ delayModelMs: 800, trackMicrophones: true });
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
      });
      const start = client.startMicrophone("en");
      await new Promise((resolve) => setTimeout(resolve, 150));
      await client.stopMicrophone();
      await start;
      const tracks = globalThis.__micStreams.flatMap((stream) =>
        stream.getTracks().map((track) => track.readyState),
      );
      await client.close();
      return { states, tracks, streams: globalThis.__micStreams.length };
    });
    assert.equal(result.streams, 0, result.tracks.join(","));
    assert.ok(result.tracks.every((state) => state === "ended"), result.tracks.join(","));
    assert.equal(result.states.includes("listening"), false, result.states.join(","));
    assert.match(result.states[result.states.length - 1] ?? "", /^(ready|idle)$/);
  } finally {
    await context.close();
  }
});

test("an old startup failure does not stop a newer microphone", async (t: TestContext) => {
  const { context } = await newContext({ trackMicrophones: true, failFirstModelMs: 800 });
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
      });
      const first = client.startMicrophone("en").catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 250));
      await client.stopMicrophone();
      const second = client.startMicrophone("ar");
      await second;
      const trackStates = globalThis.__micStreams.map((stream) =>
        stream.getTracks().map((track) => track.readyState).join(","),
      );
      await client.close();
      await first.catch(() => {});
      return { states, trackStates };
    });
    assert.ok(result.trackStates.length >= 1, JSON.stringify(result.trackStates));
    assert.ok(
      result.trackStates.slice(0, -1).every((state) => state === "ended"),
      JSON.stringify(result.trackStates),
    );
    assert.equal(result.trackStates[result.trackStates.length - 1], "live");
    assert.equal(result.states.includes("listening"), true, result.states.join(","));
  } finally {
    await context.close();
  }
});

test("close after stopping during a download does not wait for the fetch", async (t: TestContext) => {
  const { context } = await newContext({ delayModelMs: 1000 });
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const { OtolithClient } = await import("/index.js");
      const client = new OtolithClient({ idleTimeoutMs: 0 });
      const start = client.startMicrophone("en").catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 100));
      await client.stopMicrophone();
      const before = performance.now();
      await client.close();
      const elapsed = performance.now() - before;
      await start;
      return { elapsed };
    });
    assert.ok(result.elapsed < 500, `close took ${result.elapsed} ms`);
  } finally {
    await context.close();
  }
});

test("microphone opens only after the model is ready", async (t: TestContext) => {
  const { context } = await newContext({ delayModelMs: 400, trackMicrophones: true });
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const { OtolithClient } = await import("/index.js");
      const states: string[] = [];
      const client = new OtolithClient({
        idleTimeoutMs: 0,
        onState: (state) => states.push(state),
      });
      try {
        const start = client.startMicrophone("en");
        await new Promise((resolve) => setTimeout(resolve, 100));
        const during = globalThis.__micStreams.length;
        await start;
        const after = globalThis.__micStreams.length;
        const lastState = states[states.length - 1];
        await client.stopMicrophone();
        return { during, after, lastState };
      } finally {
        await client.close();
      }
    });
    assert.equal(result.during, 0);
    assert.equal(result.after, 1);
    assert.equal(result.lastState, "listening");
  } finally {
    await context.close();
  }
});

test("prepare rejects while a live microphone session is active", async (t: TestContext) => {
  const { context } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);
    const result = await page.evaluate(async () => {
      const { OtolithClient } = await import("/index.js");
      const client = new OtolithClient({ idleTimeoutMs: 0 });
      try {
        await client.startMicrophone("en");
        const before = client.transcript.language;
        let message = "";
        try {
          await client.prepare("fr");
        } catch (error) {
          message = error instanceof Error ? error.message : String(error);
        }
        const after = client.transcript.language;
        await client.stopMicrophone();
        return { message, before, after };
      } finally {
        await client.close();
      }
    });
    assert.match(result.message, /stop the microphone/);
    assert.equal(result.before, "en");
    assert.equal(result.after, "en");
  } finally {
    await context.close();
  }
});

test("microphone streams live partial text and stops cleanly", async (t: TestContext) => {
  t.diagnostic("using fake microphone fixture");
  const { context, requests } = await newContext();
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
    await page.goto(`${baseUrl}/`);

    const mic = page.locator("[data-mic]");
    await mic.click();
    await page.waitForFunction(
      () => document.querySelector("[data-mic]")?.textContent === "Stop microphone",
      undefined,
      { timeout: 60_000 },
    );
    assert.equal(await mic.getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator("[data-status]").textContent(), "Listening…");
    assert.equal(await page.locator("[data-file]").isDisabled(), true);

    await waitForTranscript(page, /beer/i, 45_000);
    const liveText = await page.locator("[data-transcript]").textContent();
    assert.ok((liveText ?? "").length > 0, "live partial text was shown");
    assert.ok(requests.length > 0);

    await mic.click();
    await page.waitForFunction(
      () =>
        document.querySelector("[data-mic]")?.textContent === "Start microphone" &&
        !(document.querySelector("[data-mic]") as HTMLButtonElement).disabled,
      undefined,
      { timeout: 30_000 },
    );
    assert.equal(await mic.getAttribute("aria-pressed"), "false");
    assert.equal(await page.locator("[data-status]").textContent(), "Ready.");
    assert.equal(await page.locator("[data-file]").isDisabled(), false);
    const finalText = (await page.locator("[data-transcript]").textContent()) ?? "";
    assert.match(finalText, /beer/i);
    assert.equal(await page.locator("[data-transcript]").getAttribute("data-partial"), "false");
  } finally {
    await context.close();
  }
});
