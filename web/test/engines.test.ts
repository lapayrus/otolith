// Runs the widget in Chromium, Firefox and WebKit with a fake microphone.
// OTOLITH_BROWSERS=chromium,firefox limits the engines, for systems that
// Playwright's WebKit build does not support.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { chromium, firefox, webkit, type BrowserContext, type BrowserType, type Page } from "playwright-core";

const web = path.resolve(import.meta.dirname, "..");
const dist = path.join(web, "dist");
const modelDir = process.env.OTOLITH_MODEL_DIR || path.join(os.homedir(), ".cache/otolith/models");
const fixture = path.join(web, "../fixtures/fleurs/en/12952903060751652532.wav");
const engines: Record<string, BrowserType> = { chromium, firefox, webkit };
const selected = (process.env.OTOLITH_BROWSERS || "chromium,firefox,webkit").split(",");

const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
};

let server: http.Server;
let baseUrl = "";

before(async () => {
  // A plain static server, without cross-origin isolation headers, like most hosts.
  server = http.createServer((request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://127.0.0.1");
    const file =
      pathname === "/fixture.wav" ? fixture : path.join(dist, pathname === "/" ? "index.html" : pathname);
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      "content-type": mime[path.extname(file)] ?? "application/octet-stream",
    });
    fs.createReadStream(file).pipe(response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("test server did not listen");
  baseUrl = `http://localhost:${address.port}`;
});

after(() => {
  server?.close();
});

/** A normal profile on disk: WebKit empties Cache Storage on reload in private contexts. */
function launch(name: string, profile: string): Promise<BrowserContext> {
  const executablePath = process.env[name === "chromium" ? "CHROME_PATH" : `${name.toUpperCase()}_PATH`];
  const channel = name === "chromium" && !executablePath ? "chrome" : undefined;
  return engines[name]!.launchPersistentContext(profile, { executablePath, channel });
}

/** Replaces the microphone with one that plays the fixture; only Chromium has a flag for this. */
async function fakeMicrophone(page: Page): Promise<void> {
  await page.addInitScript(() => {
    // On the prototype, because WebKit may recreate navigator.mediaDevices.
    MediaDevices.prototype.getUserMedia = async () => {
      const context = new AudioContext();
      const data = await (await fetch("/fixture.wav")).arrayBuffer();
      const source = context.createBufferSource();
      source.buffer = await context.decodeAudioData(data);
      source.loop = true;
      const destination = context.createMediaStreamDestination();
      source.connect(destination);
      source.start();
      await context.resume();
      return destination.stream;
    };
  });
}

async function ready(page: Page): Promise<void> {
  await page.waitForFunction(
    () => document.querySelector("[data-status]")?.textContent === "Ready.",
    undefined,
    { timeout: 60_000 },
  );
}

async function transcript(page: Page, word: string): Promise<void> {
  try {
    await page.waitForFunction(
      (expected) =>
        document.querySelector("[data-transcript]")?.textContent?.toLowerCase().includes(expected),
      word,
      { timeout: 40_000 },
    );
  } catch {
    const status = await page.locator("[data-status]").textContent();
    const text = await page.locator("[data-transcript]").textContent();
    assert.fail(`no ${JSON.stringify(word)} in ${JSON.stringify(text)}; status: ${status}`);
  }
}

for (const name of selected) {
  test(`${name}: file, microphone, and a reload without the model host`, async (t) => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "otolith-profile-"));
    const context = await launch(name, profile);
    try {
      const downloads: string[] = [];
      let modelHostIsUp = true;
      await context.route("https://huggingface.co/**", async (route) => {
        const file = path.posix.basename(new URL(route.request().url()).pathname);
        downloads.push(file);
        if (!modelHostIsUp) return route.abort();
        await route.fulfill({
          status: 200,
          headers: { "content-type": "application/gzip", "access-control-allow-origin": "*" },
          body: fs.readFileSync(path.join(modelDir, file)),
        });
      });
      const page = await context.newPage();
      page.on("pageerror", (error) => t.diagnostic(`pageerror: ${error.message}`));
      await fakeMicrophone(page);
      await page.goto(baseUrl);
      await page.getByLabel("Language").selectOption("en");

      await page.getByLabel("Audio file").setInputFiles(fixture);
      await transcript(page, "beer");
      await ready(page);
      assert.equal(downloads.length, 3, downloads.join());

      // Everything comes from Cache Storage after a reload.
      modelHostIsUp = false;
      await page.reload();
      await page.getByLabel("Language").selectOption("en");
      await page.getByRole("button", { name: "Start microphone" }).click();
      await transcript(page, "beer");
      await page.locator("[data-mic]").click();
      await ready(page);
      assert.equal(downloads.length, 3, "a reload downloaded models again");
    } finally {
      await context.close();
      fs.rmSync(profile, { recursive: true, force: true });
    }
  });
}
