# Phase 1 results

Environment: Linux x86_64, 16 cores, 13 GiB RAM, Rust 1.100.1, Apache-2.0 engine at upstream `c2e03f2`.
Models were downloaded from Hugging Face at revision `0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239` (see `models.json`);
`scripts/fetch-models.py` verifies each gzip's SHA-256 before unpacking.

## Engine patches and regression tests

All applied in `crates/otolith-engine`, listed in its `NOTICE.md`:

- #109 / #107 bug 2: flush an audible tail at finish even when the VAD never opened.
- #132 / #30: keep the first word after a cut when re-decoding.
- #84: keep the last second of VAD-unflagged audio in chunked file mode.
- #107 bug 1: PR #109's decode lead padding plus #84's retained lead-in cover speech starting mid-speech.
- #77 / #72: re-decode overdue regions instead of waiting out the gap.
- #127: keep heard words and drop audio when a CAP-sized region has no cut.
- Memory: full-context encoder passes take a process-wide lock so concurrent files share one working-memory budget;
  attention heads and front-end convolution blocks run one at a time instead of multiplying temporary buffers;
  temporary buffer pooling is disabled while per-file workspace is under the memory target.

`cargo test -p tinyasr`: 37 unit tests + 2 doctests pass. Native release library and both wasm32 builds (SIMD128 and
relaxed SIMD) complete.

`tests/fleurs.rs` (ignored unless `OTOLITH_MODEL_DIR` is provided) now covers fixed FLEURS clips and both #107
fixtures. `tests/long_audio.rs` runs one hour of streamed audio in its own CI job.

## Memory and speed (4 threads, `en-ru-uk`)

Measurements set `MALLOC_ARENA_MAX=1` on glibc (the CI and server instruction is in README):

| Check | RSS after load | Peak RSS | Time / result |
|---|---:|---:|---|
| Single 1-minute file, streamed chunks | 54 MiB | 72 MiB | 0.91 s (66x real time) |
| 4 concurrent 1-minute files | 54 MiB | 91 MiB | 2.75 s wall, identical output (9.3 MiB/file over load) |
| One-hour streamed file (`en`) | 56 MiB | 64 MiB | 150 s, 7540 words, +8 MiB over load |
| 30 repeated live sessions (6.4 s clips) | 54 MiB | 74 MiB | RSS settles around 68 MiB |
| Issue #127 repro, 120 s synthetic input (`ru`) | 54 MiB | 67 MiB | longest push 0.01-0.11 s, bounded |
| Issue #72 repro, slowed clock (4x), 60 s `zh-Hans` | 70 MiB | 116 MiB | longest open region 20.2 s, no growth |

Targets: one loaded model <=150 MiB met; each extra simultaneous file <=10 MiB met with `MALLOC_ARENA_MAX=1`
(4 concurrent adds 37 MiB over load, ~9.3 MiB each; an extra file beyond the first adds ~6 MiB). Without the glibc
tunable, per-thread malloc arenas retain freed buffers and 4 concurrent files peak at 108 MiB (~13.5 MiB/file).

WASM linear memory after loading the model: 89.9 MiB (single-threaded), baseline for browser work.

## Accuracy (8 FLEURS dev clips per language, whole-file mode, native release)

| Language | Model code | WER | CI threshold |
|---|---|---:|---:|
| English | `en` | 5.7% | 10% |
| Hindi | `hi` | 21.5% | 28% |
| Arabic | `ar` | 6.9% | 12% |
| Chinese (Mandarin) | `zh-Hans` | 6.9% (character error) | 12% |
| #107 mid-speech fixture | `en` | 25.6% | 40% + keyword checks |
| #107 tail-after-pause fixture | `en` | 2.4% | 12% + keyword checks |

## Risks and mitigations

- **Plain SIMD128 WASM vs native:** on one clip plain SIMD128 chose `you're` where native and relaxed-SIMD chose
  `you are`. Ship the relaxed-SIMD build where supported; keep SIMD128 as fallback and accept rare beam-choice drift.
  CI builds both; native/relaxed-SIMD matched on the checked clip after the memory changes.
- **glibc arenas:** `MALLOC_ARENA_MAX=1` (or `mallopt(M_ARENA_MAX, 1)` in the future server entry point) is required
  on glibc servers to keep concurrent per-file memory under target. Without it memory is 108 MiB at 4 files, still
  under the 150 MiB loaded-server target but above the per-file increment.
- **Serialized full-context encoder:** concurrent file/live passes queue on one lock for the encoder step. On 4 cores,
  4 concurrent one-minute files still finish in 2.75 s total; live re-decodes can wait behind a file pass under load,
  so the server needs the bounded queue and busy response planned for Phase 5.
- **Small accuracy set:** 8 clips per language catches major regressions but is not a full benchmark; expand before
  1.0 and keep the 1-hour test (and later the 24-hour soak) as separate jobs.

Still to do after Phase 1: Phase 2 Rust core/CLI, and before 1.0 the longer soak/security/release conditions in PLAN.md.
