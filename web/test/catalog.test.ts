import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  assetForFile,
  assetForLanguage,
  assetUrl,
  catalog,
  engineLanguage,
  normalizeLanguage,
} from "../dist/index.js";

const root = path.resolve(import.meta.dirname, "../..");

test("generated catalog matches root models.json", () => {
  const source = JSON.parse(fs.readFileSync(path.join(root, "models.json"), "utf8"));
  assert.deepEqual(catalog, source);
});

test("language codes resolve to pinned assets case-insensitively", () => {
  assert.equal(normalizeLanguage(" zh_Hans "), "zh-hans");
  const en = assetForLanguage("EN");
  assert.equal(en.file, "en-ru-uk.tzf");
  assert.equal(assetForLanguage("zh_hans").file, "zh.tzf");
  assert.throws(() => assetForLanguage("xx-unknown"), /not supported/);
  assert.equal(assetForFile("silero_vad.onnx").file, "silero_vad.onnx");
  assert.equal(assetForFile("tinypar.tpar").file, "tinypar.tpar");
});

test("asset URLs are pinned to the catalog source and revision", () => {
  const en = assetForLanguage("en");
  assert.equal(
    assetUrl(en),
    "https://huggingface.co/TelegramMessenger/TinyASR/resolve/0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239/models/en-ru-uk.tzf.gz",
  );
});

test("every catalog language resolves to an engine-accepted code and aliases map", () => {
  assert.equal(engineLanguage("ckb"), "ku-Sorani");
  assert.equal(engineLanguage("kmr"), "ku-Kurmanji");
  assert.equal(engineLanguage("nn"), "no-Nynorsk");
  assert.equal(engineLanguage("EN"), "en");
  assert.equal(engineLanguage("NO-BOKMÅL"), "no-bokmål");
  for (const code of Object.keys(catalog.language_models)) {
    assert.doesNotThrow(() => assetForLanguage(code), code);
    assert.ok(engineLanguage(code).length > 0, code);
  }
  assert.throws(() => assetForLanguage("xx-unknown"), /not supported/);
});
