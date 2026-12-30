# Phase 1 results

Environment: Linux x86_64, 16 cores, 13 GiB RAM, Rust 1.100.1, Apache-2.0 engine at upstream `c2e03f2`.
Models were downloaded from Hugging Face at revision `0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239` (see `models.json`).

## Engine patches and regression tests

All applied in `crates/otolith-engine`, listed in its `NOTICE.md`:

- #109 / #107 bug 2: flush an audible tail at finish even when the VAD never opened.
- #132 / #30: keep the first word after a cut when re-decoding.
- #84: keep the last second of VAD-unflagged audio in chunked file mode.
- #107 bug 1: PR #109's decode lead padding plus #84's retained lead-in cover speech starting mid-speech.
- #77 / #72: re-decode overdue regions instead of waiting out the gap.
- #127: keep heard words and drop audio when a CAP-sized region has no cut.

`cargo test -p tinyasr`: 37 unit tests + 2 doctests pass.
Native release library and wasm32 single-threaded build complete.
WASM SIMD128 build and native output matched on the same FLEURS clip; WASM relaxed-SIMD and native matched each other (`you are` vs `you're` with SIMD128 alone).

## Memory and speed (4 threads, `en-ru-uk`, 1 minute of speech)

| Check | RSS after load | Peak RSS | Time / result |
|---|---:|---:|---|
| Single file, streamed chunks | 54 MiB | 90 MiB | 1.14 s (52.6x real time) |
| 4 concurrent files | 54 MiB | 145 MiB | 2.52 s wall, identical output |
| 30 repeated live sessions (6.4 s clips) | 54 MiB | 74 MiB | RSS settles around 68 MiB |
| Issue #127 repro, 120 s synthetic input (`ru`) | 54 MiB | 78 MiB | longest push 0.01-0.11 s, bounded |
| Issue #72 repro, slowed clock (4x), 60 s `zh-Hans` | 70 MiB | 142 MiB | longest open region 22.4 s, no growth |

Model-loaded target (<=150 MiB) met for one model. The per-file increment target (<=10 MiB each extra file) is
**not met** initially: 4 concurrent files add about 89 MiB over load (~22 MiB per file); single-file peak adds
about 36 MiB. This needs review before 1.0 or in Phase 2 workspace shrinking.

WASM linear memory after loading the model: 89.9 MiB (single-threaded). Browser target is "measure first"; this is
the baseline to compare against.

## Accuracy (first 10 FLEURS dev clips per language, whole-file mode)

| Language | Model code | WER |
|---|---|---:|
| English | `en` | 10.2% |
| Hindi | `hi` | 25.1% |
| Arabic | `ar` | 13.1% |
| Chinese (Mandarin) | `zh-Hans` | 8.7% (character error) |

Still to do for Phase 1 completion: larger fixed FLEURS subset committed as fixtures with CI threshold, 1-hour
file test as a separate job, and an explicit #107 real-recording regression fixture.
