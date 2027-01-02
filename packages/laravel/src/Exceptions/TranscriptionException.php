<?php

namespace Otolith\Laravel\Exceptions;

use RuntimeException;

/**
 * $kind is "mode" when the server may not transcribe, or one of the kinds of
 * `otolith serve`: usage, audio, language, model, limit, timeout, io, internal.
 *
 * Messages may name server paths, so do not show them to visitors.
 */
class TranscriptionException extends RuntimeException
{
    public function __construct(public readonly string $kind, string $message)
    {
        parent::__construct($message);
    }
}
