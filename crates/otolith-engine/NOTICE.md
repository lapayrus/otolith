Otolith includes a pinned copy of tinyasr (https://github.com/dkaraush/tinyasr)
at commit c2e03f26442ab2e4b9e14c3919a85eede2f86d84, licensed under the Apache
License 2.0. The copy lives in `crates/otolith-engine/`.

Changes from upstream, made before Phase 1 review:

- Applied upstream PR #109 (fix(file): flush the tail after an internal pause at
  finish, for issue #107 bug 2): `src/file.rs` decodes an audible tail at EOF
  even when the VAD never opened on it; `src/session.rs` pads `compress` output
  with up to 13 frames of lead silence and adds a unit test.
- Applied upstream PR #132 (fix(session): keep the first word after a cut when
  re-decoding, for issue #30): `src/session.rs` keeps words up to 250 ms before
  the cut unless they are one of the last frozen words.
- Applied upstream PR #84 (Preserve the first word when feeding audio in chunks
  in file mode): `src/file.rs` keeps the last second of VAD-unflagged audio
  before EOF while speech has not started.
- Applied upstream PR #77 (fix(session): redecode overdue regions instead of
  waiting out the gap, for issue #72): `src/session.rs` re-decodes when the open
  region is over CAP and a quarter CAP of new audio has arrived.
- Applied the fix from issue #127 (live session: open region, memory and decode
  time grow without limit when the VAD hears speech but the model writes no
  words): `src/session.rs` keeps heard words and drops the audio when no cut is
  possible after CAP.
- Fixed issue #107 bug 1 in `src/file.rs`/`src/session.rs`: combined PR #109's
  decode lead-silence padding with PR #84's retained VAD lead-in so speech that
  starts mid-speech without a VAD-flagged lead-in gets enough lead silence.
- Added unit regression tests for the fixes above in `src/file.rs` and
  `src/session.rs` (`compress_lead_pad`, `keep_first_word_before_cut`,
  `overdue_needs_cap_and_quarter`, `cap_cut_with_few_or_no_words`,
  `keeps_last_second_before_silence`).
- Memory bounds in `src/model.rs` and `src/pool.rs`: serialized full-context
  encoder passes behind a per-model lock so concurrent files share one decode
  workspace; attention heads and front-end convolution blocks run serially to
  avoid multiplying large temporary buffers; temporary pool retention disabled
  while per-file workspace is measured under 10 MiB.
- Browser model loading: added `Models::load_with_reader` / `Model::from_reader` in
  `src/lib.rs` and `src/model.rs`, plus `otolith-wasm`'s `tinyasr_load_streamed`, so
  the browser loads the `.tzf` tensor by tensor through a host read callback
  instead of holding the whole raw file in wasm memory beside the packed model.
- Formatted the copy with rustfmt and fixed lint warnings (`cargo fmt --all`,
  `cargo clippy`). Added an allow for Clippy's `needless_return` in
  `Cargo.toml` (its aarch64 kernel branches keep upstream `return`s).
