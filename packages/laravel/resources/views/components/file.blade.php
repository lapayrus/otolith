<otolith-file
    wire:ignore.children
    {{ $attributes->whereDoesntStartWith('wire:model')->merge(['language' => $lang]) }}
>
    <label>
        Audio file
        <input type="file" data-file accept="audio/*,.wav,.mp3,.m4a,.flac,.ogg,.webm,.opus">
    </label>
    <p role="status" data-status>Ready.</p>
    <section aria-label="Transcript">
        <p data-transcript aria-live="polite" aria-atomic="true"></p>
    </section>
    <input type="hidden" data-otolith-value @if ($name) name="{{ $name }}" @endif {{ $attributes->whereStartsWith('wire:model') }}>
</otolith-file>
@once('otolith-assets')
    <script type="module" src="{{ asset('vendor/otolith/index.js') }}"></script>
@endonce
