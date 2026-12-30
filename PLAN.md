# Otolith: private speech-to-text for Laravel, then Go and Rust

## Context

Laravel has no mature way to do speech recognition without a paid API or a separate server. tinyasr (Apache-2.0, 75 languages, about 30–38 MiB per model) makes it practical on a visitor's device or a small server. We build one Rust core and give each language a package that feels native.

**Decisions made**
- Two modes: **browser-only** (a complete option for cheap or shared hosting) and **browser + server**.
- Rust core and Laravel ship first. Go follows once the core's interface settles.
- Name: **Otolith**, after the tiny crystals in the inner ear.
  - Free: the Packagist vendor `otolith` and the crate `otolith`.
  - Taken: the npm name `otolith` and the GitHub user `otolith`. We'd use an npm scope, not yet checked.
  - Not checked: trademarks. I recall a medical-device company called Otolith Labs, so check before launch.

## The two modes

| | Browser-only | Browser + server |
|---|---|---|
| Live microphone | Visitor's device | Visitor's device, or the server if the device is too weak |
| Uploaded files | Visitor's device | Server, through Laravel queues |
| Server needs | Static files only: no binary, FFI, `exec` or queue | One Otolith binary; no Docker, Python or ffmpeg for common formats |
| Model download | Visitor, from Hugging Face's CDN (cross-origin access confirmed), once per language | Server, once per language |

`OTOLITH_MODE=browser|hybrid` switches modes. Components and result format stay the same. Browser-only is the default, so installation works on any host.

## What developers get (v1)

```blade
<x-otolith::mic name="notes" lang="en" />
<x-otolith::mic wire:model="notes" lang="hi" />
```
```php
$t = Otolith::file($path)->language('en')->transcribe();   // hybrid mode
$t->text; $t->words; $t->toSrt(); $t->toVtt();
Otolith::file($path)->queue()->then(fn ($t) => ...);
Otolith::fake(['Hello world']);
```

- Blade and Livewire microphone and file components: live partial text, accessible, unstyled by default.
- Word timestamps, SRT/VTT, paragraphs, custom vocabulary, and language detection among the models the app has enabled.
- Queued jobs with progress, events, fakes and a validation rule for audio length and type.
- Optional driver for Laravel's official `laravel/ai` SDK. It implements `TranscriptionProvider` and `TranscriptionGateway`, reuses the SDK's `GeneratesTranscriptions` trait, and registers through the manager's `extend()`. `diarize: true` throws a clear "not supported" error.
- `otolith:install`, `otolith:models` and `otolith:doctor` commands.
- PHP 8.3+, Laravel 12 and 13. License: Apache-2.0.

**Not in v1:** speaker labels on single-channel audio, translation, mixed-language speech, GPU, Filament plugin.

## Production coverage

| Scenario | How v1 handles it |
|---|---|
| Forms, dictation, notes, search by voice | Browser components, either mode |
| Uploads, voicemail, meetings, subtitles | Queued server jobs, or in the browser |
| Live audio from weak phones or mobile apps | WebSocket endpoint on `otolith serve`, using short-lived signed tokens issued by Laravel |
| Several web servers, Docker, Kubernetes | Remote mode: `otolith serve` over TCP with a token read from the environment, behind TLS; official container image |
| Serverless (Vapor) | Browser-only, or a remote speech server |
| Two-channel call recordings | Each channel transcribed separately, then merged by time and labelled by channel |
| Offline or strict-privacy networks | Self-hosted model files; documented CSP; no telemetry |
| Overload and failures | Bounded queue with a clear "busy" response, safe retries, cancellation, graceful shutdown |
| Operations | Health check, Prometheus metrics, logs that never contain audio or transcript text |
| Data retention | Nothing stored by default; temporary files always removed |

**Not suitable for:** medical or legal transcripts without human review, or languages whose measured accuracy is too low for the task. Apps can use a cloud provider through `laravel/ai` there.

**1.0 release conditions:** memory targets met; no known word-loss bug in the regression set; a 24-hour soak test without memory growth; recovery after the server process is killed mid-job; an external security review or, failing that, a documented internal one; at least three real apps using it.

## Gaps this fills

| Existing package | Gap |
|---|---|
| `rezahajrahimi/laravel-tinyasr` | Needs a Docker server; no browser mode |
| `jodeveloper/filament-voice-input` | Filament only; GPL |
| `codewithkyrian/whisper.php` | FFI; not Laravel-specific; last release December 2024 |
| `alimodares2003/tinyasr-go` | Setup downloads all models, 1.36 GB |
| `tinyasr-web` (npm) | No backend side |

## Architecture

Monorepo in this folder:

```
crates/otolith-engine/   pinned copy of tinyasr + our patches (NOTICE lists changes)
crates/otolith/          public Rust API: audio decoding, models, subtitles, transcription
crates/otolith-cli/      the `otolith` binary: transcribe, models, serve
crates/otolith-wasm/     browser build
packages/web/            TypeScript: worker, microphone, model cache
packages/laravel/        Composer package (mirrored to its own repo for Packagist)
go/                      phase 6
models.json              language → model, size, SHA-256, pinned revision
fixtures/                licensed test audio with reference text
```

- **Copy the engine instead of depending on it.** crates.io's `tinyasr` 0.1.0 is GPL with an older API, and a published crate can't use a git dependency. We pin upstream `c2e03f2` (after the Apache-2.0 change) and drop our copy when upstream publishes a suitable release.
- **Fix known word loss first.** Evaluate and apply upstream PRs #109, #132 and #84, each with a regression test. Also cover #107's first bug (audio starting mid-speech) and #72 and #127 (live memory growing without limit).
- **One local process, not FFI.** FFI would load the model into every PHP worker. `otolith serve` listens on a private Unix socket (file mode 0600), shares one model, limits concurrent jobs, unloads the model when idle and then exits. Laravel starts it on demand, or Supervisor/systemd can run it.
- **PHP never holds the audio.** It passes a local path, or streams from cloud storage.
- **Audio formats:** `symphonia` for MP3, AAC-LC, FLAC, WAV, OGG and WebM. It has no built-in Opus, which browser recordings commonly use, so evaluate `opus-decoder` (pure Rust) against the libopus adapter. Use ffmpeg, if installed, for anything else.
- **Browser:** runs in a Web Worker, which is closed when idle to give memory back. Single-threaded by default, because threads need COOP/COEP headers that can break third-party embeds; an opt-in middleware enables them.

**Security:** downloads are pinned and checked by SHA-256. The server limits file size, duration and time. The decoders are fuzzed because uploads are untrusted. Docs state that text from the browser is user input and must be validated.

## Memory targets (to be measured, not yet proven)

| Case | Target |
|---|---|
| Server, one model loaded | ≤ 150 MiB (upstream states about 120 MiB) |
| Each extra simultaneous file | ≤ 10 MiB, whatever its length |
| Server process, model unloaded | ≤ 15 MiB |
| PHP worker overhead | ≤ 2 MiB |
| Browser | Measure first; then try loading the model in pieces to avoid holding two copies |

## Phases

1. **Prove it.** Import the engine, build native and WASM, apply the fixes, and measure memory, speed and accuracy. **Stop and review with you** if words are still lost or memory misses its targets.
2. **Rust core and CLI.** Decoding, model manager, subtitles, `serve`. Binaries for Linux (x64/arm64, glibc and musl), macOS and Windows; Windows needs a named pipe instead of a Unix socket.
3. **Browser and Laravel browser-only mode.** First usable release, `0.1`.
4. **Laravel hybrid mode.** Server process, queues, `laravel/ai` driver, fakes, two-channel audio. Release `0.2`.
5. **Production setups.** Live WebSocket audio, remote mode, container image, metrics, overload handling. Release `0.3`.
6. **Go.** WASM through wazero, so no CGO, plus a client for the shared server process.
7. **1.0** once every release condition above is met.

## Helping people adopt it

- Working microphone field in two commands and one Blade tag.
- Live demo that runs in the visitor's browser, with no signup.
- Reproducible benchmarks against whisper.cpp, including where Otolith is worse.
- Honest per-language accuracy, since results vary a lot (English 7.8% word error rate, Tamil 25% on FLEURS).
- Offer our fixes upstream.

Nothing is pushed, published or posted, including upstream comments and PRs, without your approval of each one.

## Verification

- **Engine:** `cargo test`; one regression test per upstream bug above; native and WASM output compared on the same audio.
- **Accuracy:** word error rate on a small fixed FLEURS set in at least English, Hindi, Arabic and Chinese; CI fails on regression.
- **Memory:** peak RSS for 1-minute and 1-hour files, 1 and 4 at once; repeated live sessions to catch growth.
- **Laravel:** Pest with Testbench on Laravel 12 and 13. Then a fresh app installed in each mode, including one with `proc_open` and FFI disabled for browser-only.
- **Browser:** Playwright with a fake microphone in Chromium, Firefox and WebKit; offline reload; manual check on a low-end Android phone.
- **Security:** fuzz the decoders; confirm a tampered model or binary is refused.
- **Production:** load test past the queue limit; kill the server mid-job and confirm the retry succeeds; expired or missing tokens refused; 24-hour soak run as a scheduled job.
- Independent suites run in parallel; the 1-hour audio test runs as a separate job.
