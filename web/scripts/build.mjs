#!/usr/bin/env node
// Bundles the TypeScript package and copies the demo page into web/dist.
import { build } from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const web = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dist = path.join(web, "dist");

await build({
  entryPoints: {
    index: path.join(web, "src/index.ts"),
    worker: path.join(web, "src/worker.ts"),
    "mic-worklet": path.join(web, "src/mic-worklet.ts"),
    "wasm-helper": path.join(web, "src/wasm-helper.ts"),
  },
  outdir: dist,
  bundle: true,
  format: "esm",
  target: "es2022",
  sourcemap: true,
  logLevel: "info",
});

// Declarations for package consumers.
await import("node:child_process").then(({ execFileSync }) =>
  execFileSync(process.execPath, [
    path.join(web, "node_modules", "typescript", "bin", "tsc"),
    "--emitDeclarationOnly",
    "--declaration",
    "--outDir",
    "dist",
    "-p",
    "tsconfig.json",
  ], { cwd: web, stdio: "inherit" }),
);

fs.copyFileSync(path.join(web, "index.html"), path.join(dist, "index.html"));
