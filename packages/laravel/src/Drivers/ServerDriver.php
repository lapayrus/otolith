<?php

namespace Otolith\Laravel\Drivers;

use JsonException;
use Otolith\Laravel\Contracts\Driver;
use Otolith\Laravel\Exceptions\TranscriptionException;
use Otolith\Laravel\Transcript;
use Otolith\Laravel\TranscriptionRequest;
use Otolith\Laravel\Word;

/**
 * Sends files to a running `otolith serve` process over its private Unix
 * socket, or named pipe on Windows. The process reads the file itself, so both
 * must run as the same user on the same machine.
 */
class ServerDriver implements Driver
{
    /** An hour of speech is well under 2 MiB. */
    private const MAX_REPLY_BYTES = 64 * 1024 * 1024;

    private const CONNECT_SECONDS = 5;

    public function __construct(private readonly ?string $socket = null) {}

    public function transcribe(TranscriptionRequest $request): Transcript
    {
        try {
            $line = json_encode(array_filter([
                'path' => $request->path,
                'language' => $request->language,
                'vocabulary' => $request->vocabulary,
            ]), JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES)."\n";
        } catch (JsonException $exception) {
            throw new TranscriptionException('usage', "The request is not valid UTF-8: {$exception->getMessage()}");
        }

        $connection = $this->connect();

        try {
            if (@fwrite($connection, $line) !== strlen($line)) {
                throw new TranscriptionException('io', 'Could not send the request to otolith serve.');
            }
            $reply = json_decode($this->read($connection, microtime(true) + $request->timeout), true);
        } finally {
            fclose($connection);
        }

        if (isset($reply['error']['kind'], $reply['error']['message'])) {
            throw new TranscriptionException((string) $reply['error']['kind'], (string) $reply['error']['message']);
        }
        if (($reply['ok'] ?? false) !== true || ! is_string($reply['text'] ?? null)) {
            throw new TranscriptionException('internal', 'otolith serve sent an invalid response.');
        }

        return new Transcript(
            $reply['text'],
            $reply['language'] ?? null,
            array_map(
                fn (array $word) => new Word($word['text'], $word['start'], $word['end'], $word['join'] ?? false),
                $reply['words'] ?? [],
            ),
            $reply['srt'] ?? '',
            $reply['vtt'] ?? '',
        );
    }

    /**
     * Fails with an explanation when no server is listening.
     */
    public function ping(): void
    {
        fclose($this->connect());
    }

    /**
     * @return resource
     */
    private function connect()
    {
        $socket = $this->socket ?: self::defaultSocket();

        if (PHP_OS_FAMILY === 'Windows') {
            $connection = @fopen($socket, 'r+b');
            $reason = error_get_last()['message'] ?? '';
        } elseif (! function_exists('stream_socket_client')) {
            throw new TranscriptionException('io', 'The "local" driver needs the PHP function stream_socket_client, which this host disables.');
        } else {
            $connection = @stream_socket_client("unix://{$socket}", $code, $reason, self::CONNECT_SECONDS);
        }

        if ($connection === false) {
            throw new TranscriptionException('io', "Could not connect to [{$socket}]. Is otolith serve running as this user? {$reason}");
        }

        return $connection;
    }

    /**
     * Read one line. Windows pipes ignore the deadline; there the server's own
     * job timeout applies.
     *
     * @param  resource  $connection
     */
    private function read($connection, float $deadline): string
    {
        $reply = '';

        while (! str_ends_with($reply, "\n")) {
            $left = $deadline - microtime(true);
            if ($left <= 0) {
                throw new TranscriptionException('timeout', 'otolith serve did not answer in time.');
            }
            stream_set_timeout($connection, (int) $left, (int) (fmod($left, 1) * 1_000_000));

            $chunk = fread($connection, 65536);
            if ($chunk === false || ($chunk === '' && feof($connection))) {
                throw new TranscriptionException('io', 'otolith serve closed the connection.');
            }
            $reply .= $chunk;
            if (strlen($reply) > self::MAX_REPLY_BYTES) {
                throw new TranscriptionException('io', 'The response of otolith serve is too large.');
            }
        }

        return $reply;
    }

    /**
     * The path that otolith serve picks for the same user.
     */
    private static function defaultSocket(): string
    {
        if (PHP_OS_FAMILY === 'Windows') {
            return '\\\\.\\pipe\\otolith-'.preg_replace('/[^A-Za-z0-9._-]/u', '_', (string) getenv('USERNAME'));
        }
        if ($runtime = getenv('XDG_RUNTIME_DIR')) {
            return $runtime.'/otolith.sock';
        }
        if ($home = getenv('HOME')) {
            return $home.'/.cache/otolith/otolith.sock';
        }

        throw new TranscriptionException('io', 'Set OTOLITH_SOCKET to the socket of otolith serve; PHP does not know this user\'s home directory.');
    }
}
