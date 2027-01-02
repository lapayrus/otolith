# Otolith for Laravel

Private speech-to-text for Laravel 12 and 13 on PHP 8.3 or newer: accessible, unstyled Blade and Livewire components that transcribe on the visitor's device, and an optional server API with offline, online and custom drivers.

```bash
composer require otolith/laravel
php artisan otolith:install
```

`otolith:install` publishes `config/otolith.php` and the browser files, then runs `otolith:doctor`. `php artisan otolith:models` lists the languages and download sizes.

## Modes

| `OTOLITH_MODE` | Components | `Otolith::file()` |
| --- | --- | --- |
| `browser` (default) | Transcribe on the visitor's device | Refuses to run |
| `hybrid` | The same | Transcribes files on the server |

Browser mode serves static files only. It works on hosts without FFI, `proc_open`, queues or extra binaries.

## Components

The browser files are copied to `public/vendor/otolith`. They also carry Laravel's `laravel-assets` tag, so applications that keep the default `post-update-cmd` script update them with the package. The files are the browser engine, its worker and worklets, and the pinned model catalog. Models download once per language from the pinned Hugging Face revision, are checked against their pinned compressed size and SHA-256, and are cached in the browser's Cache Storage.

### Microphone

```blade
<x-otolith::mic name="notes" lang="en" />
```

`name` posts the transcript as a hidden form field. `lang` selects the model language (default `en`).

```blade
<x-otolith::mic wire:model="notes" lang="hi" />
```

`wire:model` (and modifiers such as `wire:model.live`) binds the transcript to a Livewire property. The hidden field receives `input` events while text changes and a `change` event for the final transcript, so Livewire updates normally.

### Audio file

```blade
<x-otolith::file name="transcript" lang="en" />
<x-otolith::file wire:model="transcript" lang="en" />
```

The file input is decoded and transcribed on the visitor's device; its result uses the same `name`/`wire:model` output contract as the microphone component.

Both components keep the transcript in a live region (`aria-live="polite"`, `role="status"` for progress), label their controls, and render no inline styles. Pass `class`, `id` and other attributes to the component to style or identify it; `wire:model*` attributes are placed on the hidden value field instead of the host element.

The host element dispatches an `otolith-transcript` `CustomEvent` with `detail` containing `{ text, words, partial, language }`. `words` are `{ text, start, end, join }` timestamps.

The microphone needs an HTTPS page (or `localhost`). If your site sends a Content Security Policy, allow `script-src 'self' 'wasm-unsafe-eval'`, `worker-src 'self'` and `connect-src 'self' https://huggingface.co https://*.hf.co`.

## Transcribe files on the server

Set `OTOLITH_MODE=hybrid`, then:

```php
use Otolith\Laravel\Facades\Otolith;

$transcript = Otolith::file($request->file('audio'))->language('en')->transcribe();

$transcript->text; // also ->words, ->srt and ->vtt
```

`file()` takes an uploaded file or a path. Failures throw `TranscriptionException` with a `kind` such as `audio`, `language`, `limit` or `timeout`. Its message can name server paths, so do not show it to visitors. Transcription blocks until it finishes; use a queued job for long recordings.

### Drivers

`OTOLITH_DRIVER` sets the default. `->driver('name')` changes it for one file.

| Driver | Runs | Word timestamps |
| --- | --- | --- |
| `local` (default) | Offline, in an `otolith serve` process on the same machine | Yes |
| `ai:<provider>`, such as `ai:openai` | Online, through [`laravel/ai`](https://laravel.com/docs/ai-sdk) | No, text only |
| Any name you register | Your code | Up to you |

Online drivers upload the audio to that provider. Otolith never switches to one by itself. Their keys and models come from `config/ai.php`.

For `local`, keep the server running as the user that runs PHP, and name the same socket on both sides:

```bash
otolith serve --language en --idle-timeout 0 --socket /run/otolith/otolith.sock
```

One server loads one model. The package does not start the server.

To add another model or service, implement `Otolith\Laravel\Contracts\Driver` and register it in a service provider's `boot` method:

```php
Otolith::extend('whisper', fn ($app) => new WhisperDriver());
```

### Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `OTOLITH_MODE` | `browser` | `browser` or `hybrid` |
| `OTOLITH_DRIVER` | `local` | Default driver |
| `OTOLITH_LANGUAGE` | none | Default spoken language; when unset, the driver decides |
| `OTOLITH_SOCKET` | same path as `otolith serve` | Server socket or Windows named pipe (`local`) |
| `OTOLITH_TIMEOUT` | `330` | Seconds allowed for one transcription |
| `OTOLITH_MAX_FILE_BYTES` | `104857600` | Largest file, for every driver |

## Validate browser text

Text produced in the browser is **untrusted user input**. It is generated on the visitor's device, can be edited or forged by that device, and must be validated and sanitized on the server exactly like any other request field: apply length limits, strict validation rules, output escaping, and never pass it to queries, shell commands or HTML unescaped. The same applies to hybrid mode results when the client supplies them.

## Development

From the monorepo root, build and copy the browser assets before testing:

```bash
(cd web && npm run build && npm run build:laravel)
(cd packages/laravel && composer update && vendor/bin/phpunit)
```
