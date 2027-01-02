<?php

namespace Otolith\Laravel;

final readonly class TranscriptionRequest
{
    /**
     * @param  string  $path  Absolute path of an existing audio file.
     * @param  string|null  $language  Spoken language, or null when unknown.
     * @param  list<string>  $vocabulary  Phrases to favor, where the driver supports it.
     * @param  int  $timeout  Seconds the driver may take.
     */
    public function __construct(
        public string $path,
        public ?string $language = null,
        public array $vocabulary = [],
        public int $timeout = 330,
    ) {}
}
