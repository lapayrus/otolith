#!/usr/bin/env node
// Builds the browser wasm modules from crates/otolith-wasm into web/dist.
// Single-threaded SIMD128 and relaxed-SIMD are built by default. Threaded builds
// are opt-in (--threads) because they need nightly Rust with rust-src for
// `-Z build-std`, plus COOP/COEP headers on the page.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const web = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const root = path.dirname(web);
const dist = path.join(web, "dist");
const target = "wasm32-unknown-unknown";
const buildThreads = process.argv.includes("--threads");
const cargo = process.env.CARGO || "cargo";

fs.mkdirSync(dist, { recursive: true });

function build(name, dir, flags, extraArgs = []) {
  const targetDir = path.join(root, "target", "web", dir);
  execFileSync(
    cargo,
    [...extraArgs, "build", "--release", "--target", target, "-p", "otolith-wasm"],
    {
      cwd: root,
      env: {
        ...process.env,
        RUSTFLAGS: flags,
        CARGO_TARGET_DIR: targetDir,
      },
      stdio: "inherit",
    },
  );
  const built = path.join(targetDir, target, "release", "otolith_wasm.wasm");
  const out = path.join(dist, name);
  fs.copyFileSync(built, out);
  console.log(`wrote ${path.relative(web, out)} (${fs.statSync(out).size} bytes)`);
}

// Keep variants apart so switching between them reuses each target cache.
build("otolith-simd.wasm", "simd", "-C target-feature=+simd128");
build(
  "otolith-relaxed.wasm",
  "relaxed",
  "-C target-feature=+simd128,+relaxed-simd",
);

if (buildThreads) {
  const base =
    "-C target-feature=+simd128,+atomics,+bulk-memory,+mutable-globals " +
    "-C link-arg=--shared-memory -C link-arg=--import-memory " +
    "-C link-arg=--initial-memory=67108864 -C link-arg=--max-memory=1073741824 " +
    "-C link-arg=--export=__wasm_init_tls -C link-arg=--export=__tls_size " +
    "-C link-arg=--export=__tls_align -C link-arg=--export=__stack_pointer";
  const nightly = ["+nightly", "-Z", "build-std=std,panic_abort"];
  build("otolith-mt.wasm", "mt", base, nightly);
  build(
    "otolith-mt-relaxed.wasm",
    "mt-relaxed",
    base.replace("+simd128", "+simd128,+relaxed-simd"),
    nightly,
  );
}
