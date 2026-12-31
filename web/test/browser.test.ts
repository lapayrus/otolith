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

function requireModel(name: string): string {
  const file = path.join(modelDir, name);
  if (!fs.existsSync(file)) {
    throw new Error(
      `missing ${file}; fetch pinned models first: python3 scripts/fetch-models.py ${modelDir} en-ru-uk.tzf.gz silero_vad.onnx.gz tinypar.tpar.gz`,
    );
  }
  return file;
}

async function newContext(): Promise<{ context: BrowserContext; requests: string[] }> {
  const context = await browser.newContext();
  await context.grantPermissions(["microphone"], { origin: baseUrl });
  const requests: string[] = [];
  await context.route("https://huggingface.co/**", async (route) => {
    const url = route.request().url();
    requests.push(url);
    const name = path.posix.basename(new URL(url).pathname);
    const file = path.join(modelDir, name);
    if (!fs.existsSync(file)) {
      await route.fulfill({ status: 404 });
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

before(async () => {
  requireModel(assetForLanguage("en").gzip);
  requireModel(assetForFile("silero_vad.onnx").gzip);
  requireModel(assetForFile("tinypar.tpar").gzip);

  server = http.createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/fixture.wav") {
      response.writeHead(200, { "content-type": "audio/wav" });
      fs.createReadStream(fixture).pipe(response);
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
      return { states, progress, first, second, closedError };
    });

    assert.deepEqual(result.states, [
      "preparing",
      "ready",
      "idle",
      "preparing",
      "ready",
      "idle",
    ]);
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
