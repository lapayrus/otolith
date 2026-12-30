# FLEURS fixtures

These WAV files are derived from Google's FLEURS dataset (CC-BY 4.0,
https://huggingface.co/datasets/google/fleurs).

- `en/`, `hi/`, `ar/`, `zh/`: 8 clips each from the `dev` split of `en_us`, `hi_in`,
  `ar_eg` and `cmn_hans_cn`, converted to mono 16 kHz PCM16. `*.tsv` lists the file
  names and FLEURS reference transcriptions.
- `bug107_mid_speech.wav`: the English FLEURS clip `14353083584085318982.wav`
  trimmed to start at the first audible sample, with no leading silence (issue #107
  bug 1 regression).
- `bug107_tail_after_pause.wav`: two English FLEURS clips (`10010138729160973689.wav`
  and `16131823300806444840.wav`) with 0.8 s of silence between them (issue #107
  bug 2 regression).

The files are used by `crates/otolith-engine/tests/fleurs.rs` and `long_audio.rs`.
