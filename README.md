# Otolith

Private speech-to-text for Laravel, then Go and Rust. One Rust core ([tinyasr](https://github.com/dkaraush/tinyasr), pinned as `crates/otolith-engine`) with native and browser builds.

See [PLAN.md](PLAN.md) for the full design, phases and release conditions.

## Layout

- `crates/otolith-engine/` — pinned copy of tinyasr plus our patches; `NOTICE.md` lists every change.
- `crates/otolith-wasm/` — browser build of the engine (wasm32).

## Phase 1: prove it

Tests and builds need the wasm target once:

```bash
rustup target add wasm32-unknown-unknown
cargo test -p tinyasr
RUSTFLAGS="-C target-feature=+simd128" cargo build --release --target wasm32-unknown-unknown -p otolith-wasm
```

Models are not committed. Download and unpack the models used by the checks into a cache directory, e.g. `~/.cache/otolith/models/`.

## License

Apache-2.0. The engine copy keeps the upstream license in `crates/otolith-engine/LICENSE`.
