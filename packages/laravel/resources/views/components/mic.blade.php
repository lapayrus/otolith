<otolith-mic
    wire:ignore.children
    {{ $attributes->whereDoesntStartWith('wire:model')->merge(['language' => $lang]) }}
>
    <button type="button" data-mic aria-pressed="false">Start microphone</button>
    <p role="status" data-status>Ready.</p>
    <section aria-label="Transcript">
        <p data-transcript aria-live="polite" aria-atomic="true"></p>
    </section>
    <input type="hidden" data-otolith-value @if ($name) name="{{ $name }}" @endif {{ $attributes->whereStartsWith('wire:model') }}>
</otolith-mic>
@once('otolith-assets')
    <script type="module" src="{{ asset('vendor/otolith/index.js') }}"></script>
@endonce
