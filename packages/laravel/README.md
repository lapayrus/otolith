# Otolith for Laravel

Private speech-to-text for Laravel: accessible, unstyled Blade and Livewire components that transcribe on the visitor's device. This package is the browser-only half of Otolith; the same component markup is used in hybrid mode.

## Components

Publish the browser runtime and WASM files:

```bash
php artisan vendor:publish --tag=otolith-assets
```

That copies the package's `resources/dist` into `public/vendor/otolith`. The files are the browser engine, its worker and worklets, and the pinned model catalog. Models download once per language from the pinned Hugging Face revision, are checked against their pinned compressed size and SHA-256, and are cached in the browser's Cache Storage.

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

## Validate browser text

Text produced in the browser is **untrusted user input**. It is generated on the visitor's device, can be edited or forged by that device, and must be validated and sanitized on the server exactly like any other request field: apply length limits, strict validation rules, output escaping, and never pass it to queries, shell commands or HTML unescaped. The same applies to hybrid mode results when the client supplies them.

## Development

From the monorepo root, build and copy the browser assets before testing:

```bash
(cd web && npm run build && npm run build:laravel)
(cd packages/laravel && composer update && vendor/bin/phpunit)
```
