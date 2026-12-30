# Otolith

Private speech-to-text for Laravel, then Go and Rust. One Rust core ([tinyasr](https://github.com/dkaraush/tinyasr), pinned as `crates/otolith-engine`) with native and browser builds.

Plan, phases, items and completion status live in the [Otolith Roadmap project](https://github.com/users/lapayrus/projects/8) (phase items are tracked as GitHub issues #1-#45).

## Layout

- `crates/otolith-engine/` — pinned copy of tinyasr plus our patches; `NOTICE.md` lists every change.
- `crates/otolith/` — public Rust API crate: transcription results, subtitles, custom vocabulary and language detection.
- `crates/otolith-wasm/` — browser build of the engine (wasm32).

## Development checks

Tests, lint and builds need the wasm target once:

```bash
rustup target add wasm32-unknown-unknown
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --all-features -- -D warnings
cargo test -p tinyasr
cargo test -p otolith
RUSTFLAGS="-C target-feature=+simd128" cargo build --release --target wasm32-unknown-unknown -p otolith-wasm
RUSTFLAGS="-C target-feature=+simd128,+relaxed-simd" cargo build --release --target wasm32-unknown-unknown -p otolith-wasm
```

Models are not committed. Fetch pinned, SHA-256-checked models into a cache directory:

```bash
python3 scripts/fetch-models.py ~/.cache/otolith/models en-ru-uk.tzf.gz hi-mr-ur.tzf.gz ar.tzf.gz zh.tzf.gz silero_vad.onnx.gz tinylid.bin.gz tinypar.tpar.gz
```

Model-backed tests (ignored by default; CI runs them):

```bash
OTOLITH_MODEL_DIR=~/.cache/otolith/models MALLOC_ARENA_MAX=1 cargo test --release -p tinyasr --test fleurs -- --ignored --nocapture
OTOLITH_MODEL_DIR=~/.cache/otolith/models MALLOC_ARENA_MAX=1 cargo test --release -p tinyasr --test long_audio -- --ignored --nocapture
OTOLITH_MODEL_DIR=~/.cache/otolith/models MALLOC_ARENA_MAX=1 cargo test --release -p otolith -- --ignored --nocapture
```

On glibc servers set `MALLOC_ARENA_MAX=1` (or call `mallopt(M_ARENA_MAX, 1)` in the server entry point): without it,
per-thread malloc arenas keep freed decode buffers and concurrent files exceed the ≤10 MiB per-file target.

## License

Apache-2.0. The engine copy keeps the upstream license in `crates/otolith-engine/LICENSE`.
