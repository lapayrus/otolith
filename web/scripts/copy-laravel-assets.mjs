#!/usr/bin/env node
// Copies the built browser runtime into the Laravel package's resources.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const web = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const root = path.dirname(web);
const dist = path.join(web, "dist");
const target = path.join(root, "packages/laravel/resources/dist");
const files = [
  "index.js",
  "index.js.map",
  "worker.js",
  "worker.js.map",
  "mic-worklet.js",
  "mic-worklet.js.map",
  "wasm-helper.js",
  "wasm-helper.js.map",
  "otolith-simd.wasm",
  "otolith-relaxed.wasm",
];

fs.mkdirSync(target, { recursive: true });
for (const file of files) {
  const source = path.join(dist, file);
  if (!fs.existsSync(source)) {
    console.error(`${file} is missing from web/dist; run npm run build first`);
    process.exit(1);
  }
  const destination = path.join(target, file);
  fs.copyFileSync(source, destination);
  fs.chmodSync(destination, 0o644);
}
// The model list that `php artisan otolith:models` shows.
fs.copyFileSync(path.join(root, "models.json"), path.join(target, "../models.json"));
console.log(`copied ${files.length} browser assets to packages/laravel/resources/dist`);
