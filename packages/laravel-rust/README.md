# Otolith for Laravel Rust

Speech-to-text for [Laravel for Rust](https://laravel.com/rust). Needs Rust 1.99 and `laravel-rust` 0.7.

Not on crates.io yet, so add it from a checkout:

```shell
cargo add --path ../otolith/packages/laravel-rust
```

Register the provider in `src/app.rs`:

```rust
.with_providers(|providers| {
    providers.add(otolith_laravel::OtolithServiceProvider);
})
```

Inject the service:

```rust
pub async fn show(otolith: Inject<Otolith>) -> laravel::Result<String> {
    let transcript = otolith.file("storage/app/note.wav").language("en").transcribe().await?;

    Ok(transcript.text().to_owned())
}
```

`Transcript` also has `words()`, `paragraphs()`, `to_srt()` and `to_vtt()`.

## Drivers

`OTOLITH_DRIVER` sets the default. `.driver("name")` changes it for one file.

| Driver | Runs | Word timestamps |
| --- | --- | --- |
| `local` (default) | Offline, inside the application's process | Yes |
| `ai:<provider>`, such as `ai:openai` | Online, through Laravel's AI SDK; needs the `ai` Cargo feature | No, text only |
| Any name you register | Your code | Up to you |

Online drivers upload the audio to that provider. Otolith never switches to one by itself. Their keys and models are the AI SDK's own settings, such as `OPENAI_API_KEY`.

To add another model or service, implement `Driver` and register it:

```rust
use otolith_laravel::RegistersOtolithDrivers;

.with_services(|app| {
    app.otolith_drivers().extend("whisper", WhisperDriver::new());
})
```

A package does the same in its provider's `register` method.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `OTOLITH_DRIVER` | `local` | Default driver; an unknown name stops the boot |
| `OTOLITH_LANGUAGE` | `en` | Default spoken language |
| `OTOLITH_MODEL_DIR` | `storage/app/otolith/models` | Model cache (`local`) |
| `OTOLITH_THREADS` | engine default | Decoding threads (`local`) |
| `OTOLITH_MAX_JOBS` | `2` | Transcriptions at once (`local`) |
| `OTOLITH_MAX_DURATION` | `3600` | Longest audio in seconds (`local`) |
| `OTOLITH_MAX_FILE_BYTES` | `104857600` | Largest file, for every driver |

`local` downloads a language's model on first use and keeps only the last used model in memory, so an application that alternates between languages reloads models.

## Tests

```shell
cargo test && cargo test --features ai
OTOLITH_MODEL_DIR=~/.cache/otolith/models cargo --config 'profile.dev.package.tinyasr.opt-level=3' test -- --ignored
```
