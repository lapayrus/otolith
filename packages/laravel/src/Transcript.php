<?php

namespace Otolith\Laravel;

use Illuminate\Contracts\Support\Arrayable;
use JsonSerializable;
use Stringable;

/**
 * A finished transcription. $words, $srt and $vtt are empty when the driver
 * returns no word timestamps.
 *
 * @implements Arrayable<string, mixed>
 */
final readonly class Transcript implements Arrayable, JsonSerializable, Stringable
{
    /**
     * @param  list<Word>  $words
     */
    public function __construct(
        public string $text,
        public ?string $language = null,
        public array $words = [],
        public string $srt = '',
        public string $vtt = '',
    ) {}

    public function toArray(): array
    {
        return [
            'text' => $this->text,
            'language' => $this->language,
            'words' => array_map(get_object_vars(...), $this->words),
            'srt' => $this->srt,
            'vtt' => $this->vtt,
        ];
    }

    public function jsonSerialize(): array
    {
        return $this->toArray();
    }

    public function __toString(): string
    {
        return $this->text;
    }
}
