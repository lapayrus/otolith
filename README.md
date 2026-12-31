# Otolith

Private speech-to-text for Laravel, then Go and Rust. One Rust core ([tinyasr](https://github.com/dkaraush/tinyasr), pinned as `crates/otolith-engine`) with native and browser builds.

Plan, phases, items and completion status live in the [Otolith Roadmap project](https://github.com/users/lapayrus/projects/8) (phase items are tracked as GitHub issues #1-#45).

## Layout

- `crates/otolith-engine/` — pinned copy of tinyasr plus our patches; `NOTICE.md` lists every change.
- `crates/otolith/` — public Rust API crate: audio decoding, transcription results, subtitles, custom vocabulary, language detection and pinned model downloads.
- `crates/otolith-wasm/` — browser build of the engine (wasm32).

## Audio decoding

`otolith::decode_file` and `otolith::decode_bytes` decode MP3, AAC-LC (MP4/M4A), FLAC, WAV, OGG/Vorbis and WebM/Opus to mono 16 kHz `f32` samples for `Engine::transcribe`.

Opus uses the pure-Rust `symphonia-opus` decoder, which plugs into Symphonia's Ogg, WebM and MP4 demuxers and matched libopus within 1e-6 on our fixture at about the same speed. On that 1.5 s stereo clip, the alternative pure-Rust `opus-decoder` crate also matched libopus (~2e-5 max error) but decoded ~220x slower, while libopus itself requires the system library. Other formats are passed to `ffmpeg` when it is installed and on `PATH`.

Known limitation: Symphonia's MP4 demuxer does not expose AAC encoder delay, and for fragmented or multi-track MP4 files it does not expose a per-track Opus end duration, so AAC-LC and those MP4 Opus files can keep a few tens of milliseconds of codec padding.

## Models

`ModelManager` reads the pinned catalog from root `models.json` (bundled into the crate): language to model, compressed size, SHA-256 and the pinned upstream revision. `ensure_language` downloads the language's `.tzf` model into the cache once, verifies its size and SHA-256, decompresses it, and verifies the cached files again on later calls; `engine_paths` also ensures the shared VAD, `tinylid` and `tinypar` models and returns `EnginePaths` for `Engine::from_files`. Tampered or corrupt downloads and cached files are refused with a model error.

Downloads go directly to the pinned source URL (or `ModelSource::Mirror` for a self-hosted HTTP(S) server without credentials, query or fragment in the base URL, using the same `resolve/<revision>/models/<gzip>` layout, or `ModelSource::Directory` for self-hosted `.gz` archives) with no telemetry or analytics. Self-hosted files are verified against the same pinned sizes and hashes.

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
