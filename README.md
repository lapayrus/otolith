# Otolith

Private speech-to-text packages for [Laravel PHP](https://laravel.com), [Laravel Go](https://laravel.com/go) and [Laravel Rust](https://laravel.com/rust). One Rust core ([tinyasr](https://github.com/dkaraush/tinyasr), pinned as `crates/otolith-engine`) with native and browser builds.

Plan, phases, items and completion status live in the [Otolith Roadmap project](https://github.com/users/lapayrus/projects/8) (phase items are tracked as GitHub issues #1-#45).

## Layout

- `crates/otolith-engine/` — pinned copy of tinyasr plus our patches; `NOTICE.md` lists every change.
- `crates/otolith/` — public Rust API crate: audio decoding, transcription results, subtitles, custom vocabulary, language detection and pinned model downloads.
- `crates/otolith-cli/` — `otolith` binary: `transcribe`, `models` and `serve` commands.
- `crates/otolith-wasm/` — browser build of the engine (wasm32).
- `web/` — TypeScript browser package (`otolith`): Web Worker engine, microphone/file capture, model cache and an accessible unstyled `<otolith-transcriber>` element.
- `packages/laravel/` — Composer package (`otolith/laravel`, mirrored to `lapayrus/otolith-laravel`): Blade and Livewire microphone/file components, and a server API with named drivers.
- `packages/laravel-rust/` — package for Laravel for Rust (`otolith-laravel`), with its own Cargo workspace.
- `packages/laravel-go/` — package for Laravel for Go.

## Adding speech models

Offline models and online services plug in at different places.

- **Another tinyasr model:** add an asset to `models.json`, then run `npm run generate` in `web/`.
- **Another offline engine** (Whisper, for example): implement `otolith::Recognizer`, add it to `ModelManager::load`, and set `"engine": "<name>"` on its assets in `models.json`. The CLI, `otolith serve` and the Laravel Rust package then run it, and so do the PHP and Go packages through `otolith serve`. Override `Recognizer::transcribe_file` too if the engine accepts audio in pieces, so long recordings stay out of memory. Assets must be single gzip files from the catalog's source, and the browser build only runs tinyasr.
- **An online service that Laravel's AI SDK supports:** nothing to write. Set `OTOLITH_DRIVER=ai:openai`, `ai:gemini` or `ai:eleven`.
- **Anything else, in one application or package:** implement the Laravel package's `Driver` and register it by name. See the [PHP](packages/laravel/README.md#drivers), [Rust](packages/laravel-rust/README.md#drivers) and [Go](packages/laravel-go/README.md#drivers) guides.

Audio leaves the server only when an application selects an online driver.

## Audio decoding

`otolith::decode_file` and `otolith::decode_bytes` decode MP3, AAC-LC (MP4/M4A), FLAC, WAV, OGG/Vorbis and WebM/Opus to mono 16 kHz `f32` samples for `Engine::transcribe`. `decode_file_with_limit` returns `Error::Limit` once the decoded audio exceeds a sample cap; native decoding stops within about five seconds of the cap (to allow codec delay and end-padding trims) and the `ffmpeg` fallback stops reading at the cap. `AudioFile` with `Engine::transcribe_file` keeps recordings over two minutes out of memory: it decodes them once to check them and again, in pieces, while transcribing.

Opus uses the pure-Rust `symphonia-opus` decoder, which plugs into Symphonia's Ogg, WebM and MP4 demuxers and matched libopus within 1e-6 on our fixture at about the same speed. On that 1.5 s stereo clip, the alternative pure-Rust `opus-decoder` crate also matched libopus (~2e-5 max error) but decoded ~220x slower, while libopus itself requires the system library. Other formats are passed to `ffmpeg` when it is installed and on `PATH`.

Known limitation: Symphonia's MP4 demuxer does not expose AAC encoder delay, and for fragmented or multi-track MP4 files it does not expose a per-track Opus end duration, so AAC-LC and those MP4 Opus files can keep a few tens of milliseconds of codec padding.

## Models

`ModelManager` reads the pinned catalog from root `models.json` (bundled into the crate): language to model, compressed size, SHA-256 and the pinned upstream revision. `ensure_language` downloads the language's `.tzf` model into the cache once, verifies its size and SHA-256, decompresses it, and verifies the cached files again on later calls; `engine_paths` also ensures the shared VAD, `tinylid` and `tinypar` models and returns `EnginePaths` for `Engine::from_files`; `engine_paths_for_asset` does the same for a named asset. Tampered or corrupt downloads and cached files are refused with a model error.

Downloads go directly to the pinned source URL (or `ModelSource::Mirror` for a self-hosted HTTP(S) server without credentials, query or fragment in the base URL, using the same `resolve/<revision>/models/<gzip>` layout, or `ModelSource::Directory` for self-hosted `.gz` archives) with no telemetry or analytics. Self-hosted files are verified against the same pinned sizes and hashes.

## CLI

Build the `otolith` binary with `cargo build --release -p otolith-cli`:

```bash
otolith models list
otolith models fetch en hi
otolith transcribe fixtures/audio/sample.wav --language en --format srt
otolith transcribe - --language en --format text < fixtures/audio/sample.wav
```

`transcribe` accepts a local file path or `-` for standard input. `--language` selects its model and forces that language; `--model` selects a model asset directly and, without `--language`, detects the language among the model's languages. Output formats are `text` (default), `srt`, `vtt` and `words`; `words` prints JSON with the detected language and each word's `text`, `start`, `end` and `join`. Custom vocabulary phrases can be repeated with `--vocabulary <PHRASE>`, and `--beam` (1 to 32) and `--threads` control decoding.

Models are cached in `--model-dir`, `OTOLITH_MODEL_DIR` or `~/.cache/otolith/models`. `--mirror URL` and `--source-dir DIR` select self-hosted archives, still verified against the pinned sizes and hashes.

Exit codes: `0` success, `1` I/O error, `2` usage error, `3` audio error, `4` model error and `5` language error.

## Server

`otolith serve --language en` (or `--model en-ru-uk.tzf`) keeps one process for many requests. It listens on a private Unix socket with file mode 0600 (a private named pipe on Windows), loads the selected model once on the first request and shares it across concurrent requests. It exits when idle; `--idle-timeout 0` keeps it running for Supervisor/systemd. `--language` selects the model and forces that language, matching `transcribe`; `--model` selects a model asset and detects the language among its languages unless the request gives one. `--threads` sets decoding threads.

The socket path is `--socket`, else `OTOLITH_SOCKET`, else `$XDG_RUNTIME_DIR/otolith.sock`, else `~/.cache/otolith/otolith.sock`. A stale socket left by a stopped process is replaced; a live server at the same path is refused. The socket file is removed on a clean exit (idle timeout); a stale socket left by a signal or crash is replaced on the next start. On Windows the default is `\\.\pipe\otolith-<USERNAME>`, `--socket` must be a full named pipe path (`\\.\pipe\name`), the pipe grants access only to its owner and rejects remote clients, and a live server at the same pipe name is refused.

Each connection sends one JSON request line and receives one JSON response line:

```json
{"path":"/path/to/audio.wav","language":"en","beam":4,"vocabulary":["Otolith"]}
```

`path` is required; `language`, `beam` (1 to 32) and `vocabulary` are optional. A successful response includes:

```json
{"ok":true,"language":"en","text":"...","words":[{"text":"...","start":0.0,"end":0.5,"join":false}],"srt":"...","vtt":"..."}
```

Errors include a kind:

```json
{"ok":false,"error":{"kind":"usage","message":"..."}}
```

The kinds are `usage`, `audio`, `language`, `model`, `limit`, `timeout`, `io` and `internal`. Limits are `--max-jobs` concurrent jobs (default 2; extra connections wait for a slot), `--max-file-bytes` input file size (default 104857600), `--max-duration` decoded audio seconds (default 3600) and `--job-timeout` seconds per request (default 300). Requests over a size or duration limit fail with kind `limit`; a timed-out request fails with kind `timeout` and the transcription keeps running in the background, still counting toward `--max-jobs`, until it finishes.

## Browser

`web/` builds the TypeScript browser package from `crates/otolith-wasm`. The engine runs in a Web Worker, which is terminated after an idle timeout so its wasm linear memory is released. Models download once per language from the pinned Hugging Face CDN revision in `models.json`, are checked against the pinned compressed size and SHA-256, cached in Cache Storage and decompressed for the worker; the `.tzf` is loaded tensor by tensor through a host read callback instead of being copied in full into wasm memory (measured linear memory for the English model: about 54 MiB instead of 89.9 MiB).

```ts
import { OtolithClient } from "otolith";

const client = new OtolithClient({ idleTimeoutMs: 30_000 });
await client.prepare("en");
const { text } = await client.transcribeFile(file, "en");
// or: await client.startMicrophone("en"); const transcript = await client.stopMicrophone();
```

`<otolith-transcriber language="en"></otolith-transcriber>` provides accessible, unstyled language, file and microphone controls with live partial text. Microphone and file audio are resampled to mono 16 kHz; relaxed SIMD is used in the worker when the browser supports it, falling back to SIMD128. Files decode at 16 kHz directly and are limited to `maxFileSeconds` (default 3600) and `maxFileBytes` (default 100 MiB), both checked before reading or decoding the file: a finite duration from media metadata is required, and files without it are rejected.

Threads are opt-in (`threads` option or attribute): they need the threaded wasm build (`npm run build:threads`, which uses nightly Rust with `rust-src`) and a cross-origin isolated page (`Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp` headers). Keep those headers opt-in because they can break embeds.

## Laravel

`packages/laravel/` provides accessible, unstyled Blade and Livewire components backed by the same browser package. Publish the browser runtime once with `php artisan vendor:publish --tag=otolith-assets`, then use:

```blade
<x-otolith::mic name="notes" lang="en" />
<x-otolith::mic wire:model="notes" lang="hi" />
<x-otolith::file name="transcript" lang="en" />
<x-otolith::file wire:model="transcript" lang="en" />
```

`name` posts the transcript through a hidden field; `wire:model` binds it to Livewire (the hidden field fires `input` while text changes and `change` for the final transcript). Each component shows live partial text in an `aria-live="polite"` region with a `role="status"` progress line and no inline styles. See [`packages/laravel/README.md`](packages/laravel/README.md) for details.

**Browser text is untrusted user input.** It is produced on the visitor's device, can be forged there, and must be validated, length-limited and escaped on the server like any request field before storing or rendering it. The components do not validate transcript content.

## Releases and platforms

Pushing a `v<version>` tag matching the `otolith-cli` crate version runs `.github/workflows/release.yml`, which builds and publishes a draft-then-final GitHub release with these targets:

- `x86_64-unknown-linux-gnu` and `aarch64-unknown-linux-gnu` (glibc 2.35)
- `x86_64-unknown-linux-musl` and `aarch64-unknown-linux-musl` (static, for Alpine and container/server setups)
- `x86_64-apple-darwin` and `aarch64-apple-darwin`
- `x86_64-pc-windows-msvc`

Each target is packaged as `otolith-<version>-<target>.tar.gz` (`.zip` on Windows) containing the `otolith` binary (`otolith.exe` on Windows), `LICENSE` and `README.md` at the archive root. A `SHA256SUMS` asset lists the SHA-256 of every archive, so an installer can download one asset by name, verify it, and extract the binary:

```bash
sha256sum --check SHA256SUMS --ignore-missing
tar -xzf otolith-<version>-x86_64-unknown-linux-musl.tar.gz otolith
```

## Development checks

Tests, lint and builds need the wasm target once:

```bash
rustup target add wasm32-unknown-unknown
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --all-features -- -D warnings
cargo test -p tinyasr
cargo test -p otolith
cargo test -p otolith-cli
RUSTFLAGS="-C target-feature=+simd128" cargo build --release --target wasm32-unknown-unknown -p otolith-wasm
RUSTFLAGS="-C target-feature=+simd128,+relaxed-simd" cargo build --release --target wasm32-unknown-unknown -p otolith-wasm
(cd web && npm ci && npm run typecheck && npm test)
(cd web && npm run build && npm run build:laravel)
(cd packages/laravel-rust && cargo test && cargo test --features ai)
(cd packages/laravel-go && go vet ./... && go test ./...)
(cd packages/laravel && composer update && vendor/bin/phpunit)
```

`npm test` in `web/` builds the wasm variants and bundles the package, then runs Node unit tests and Chrome browser tests against the pinned models (fetch `en-ru-uk.tzf.gz`, `ar.tzf.gz`, `silero_vad.onnx.gz` and `tinypar.tpar.gz` first). Install nightly with `rustup toolchain install nightly --component rust-src` and run `npm run build:threads` before the tests to also build and test the opt-in threaded wasm modules. `test/engines.test.ts` also needs Playwright's Firefox and WebKit (`npx playwright-core install --with-deps firefox webkit`); on systems without WebKit support, set `OTOLITH_BROWSERS=chromium,firefox`. `npm run build:laravel` copies the browser runtime and model list into `packages/laravel/resources/dist`, which is committed because Composer downloads do not run npm.

Models are not committed. Fetch pinned, SHA-256-checked models into a cache directory:

```bash
python3 scripts/fetch-models.py ~/.cache/otolith/models en-ru-uk.tzf.gz hi-mr-ur.tzf.gz ar.tzf.gz zh.tzf.gz silero_vad.onnx.gz tinylid.bin.gz tinypar.tpar.gz
```

Model-backed tests (ignored by default; CI runs them):

```bash
OTOLITH_MODEL_DIR=~/.cache/otolith/models MALLOC_ARENA_MAX=1 cargo test --release -p tinyasr --test fleurs -- --ignored --nocapture
OTOLITH_MODEL_DIR=~/.cache/otolith/models MALLOC_ARENA_MAX=1 cargo test --release -p tinyasr --test long_audio -- --ignored --nocapture
OTOLITH_MODEL_DIR=~/.cache/otolith/models MALLOC_ARENA_MAX=1 cargo test --release -p otolith -- --ignored --nocapture
OTOLITH_MODEL_DIR=~/.cache/otolith/models MALLOC_ARENA_MAX=1 cargo test --release -p otolith-cli -- --ignored --nocapture
```

On glibc servers set `MALLOC_ARENA_MAX=1` (or call `mallopt(M_ARENA_MAX, 1)` in the server entry point; `otolith serve` does this itself): without it,
per-thread malloc arenas keep freed decode buffers and concurrent files exceed the ≤10 MiB per-file target.

## License

Apache-2.0. The engine copy keeps the upstream license in `crates/otolith-engine/LICENSE`.
