<?php

namespace Otolith\Laravel;

use Illuminate\Contracts\Foundation\Application;
use Otolith\Laravel\Exceptions\TranscriptionException;

/**
 * A transcription being configured. Nothing runs until transcribe().
 */
class PendingTranscription
{
    private ?string $driver = null;

    private ?string $language = null;

    /** @var list<string> */
    private array $vocabulary = [];

    public function __construct(
        private readonly Otolith $otolith,
        private readonly Application $app,
        private readonly string $path,
    ) {}

    public function language(string $language): static
    {
        $this->language = $language;

        return $this;
    }

    /**
     * Use another driver for this file. Online drivers upload the audio.
     */
    public function driver(string $name): static
    {
        $this->driver = $name;

        return $this;
    }

    /**
     * Favor these phrases, where the driver supports it.
     *
     * @param  array<string>  $phrases
     */
    public function vocabulary(array $phrases): static
    {
        $this->vocabulary = array_values($phrases);

        return $this;
    }

    /**
     * @throws TranscriptionException
     */
    public function transcribe(): Transcript
    {
        if ($this->otolith->mode() === 'browser') {
            throw new TranscriptionException('mode', 'Otolith is in browser mode, so audio is transcribed on the visitor\'s device with <x-otolith::mic> or <x-otolith::file>. Set OTOLITH_MODE=hybrid to transcribe files on the server.');
        }

        $config = $this->app->make('config')->get('otolith');
        $driver = $this->otolith->driver($this->driver);

        $path = $this->absolutePath();
        $limit = (int) $config['max_file_bytes'];
        $size = filesize($path);

        if ($size === false || $size > $limit) {
            throw new TranscriptionException('limit', "The audio file is {$size} bytes; the limit is {$limit} bytes.");
        }

        return $driver->transcribe(new TranscriptionRequest(
            $path,
            $this->language ?? $config['language'],
            $this->vocabulary,
            max(1, (int) $config['timeout']),
        ));
    }

    /**
     * realpath() only knows real files, so URLs and stream wrappers are refused.
     */
    private function absolutePath(): string
    {
        $absolute = preg_match('#^([/\\\\]|[A-Za-z]:[/\\\\])#', $this->path) === 1;
        $path = realpath($absolute ? $this->path : $this->app->basePath($this->path));

        if ($path === false || ! is_file($path)) {
            throw new TranscriptionException('audio', "The audio file [{$this->path}] does not exist or is not a regular file.");
        }

        return $path;
    }
}
