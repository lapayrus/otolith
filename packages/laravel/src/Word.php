<?php

namespace Otolith\Laravel;

/**
 * A recognized word with times in seconds. $join means that no space separates
 * it from the previous word.
 */
final readonly class Word
{
    public function __construct(
        public string $text,
        public float $start,
        public float $end,
        public bool $join = false,
    ) {}
}
