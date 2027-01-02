<?php

namespace Otolith\Laravel\Contracts;

use Otolith\Laravel\Transcript;
use Otolith\Laravel\TranscriptionRequest;

/**
 * Turns an audio file into a transcript: a local model, an online API or your
 * own service.
 */
interface Driver
{
    public function transcribe(TranscriptionRequest $request): Transcript;
}
