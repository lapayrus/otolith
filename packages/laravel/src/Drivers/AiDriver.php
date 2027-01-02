<?php

namespace Otolith\Laravel\Drivers;

use InvalidArgumentException;
use Laravel\Ai\Transcription;
use Otolith\Laravel\Contracts\Driver;
use Otolith\Laravel\Transcript;
use Otolith\Laravel\TranscriptionRequest;

/**
 * Sends audio to an online provider through the laravel/ai package. Keys, URLs
 * and default models come from config/ai.php. Vocabulary does not apply, and
 * the transcript has no word timestamps.
 */
class AiDriver implements Driver
{
    public function __construct(private readonly string $provider)
    {
        if (! class_exists(Transcription::class)) {
            throw new InvalidArgumentException("The Otolith driver [ai:{$provider}] needs the laravel/ai package: composer require laravel/ai");
        }
    }

    public function transcribe(TranscriptionRequest $request): Transcript
    {
        $pending = Transcription::fromPath($request->path)->timeout($request->timeout);

        if ($request->language !== null) {
            $pending->language($request->language);
        }

        return new Transcript($pending->generate($this->provider)->text, $request->language);
    }
}
