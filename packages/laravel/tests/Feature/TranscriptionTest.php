<?php

namespace Otolith\Laravel\Tests\Feature;

use Illuminate\Http\UploadedFile;
use InvalidArgumentException;
use Laravel\Ai\AiServiceProvider;
use Laravel\Ai\Files\LocalAudio;
use Laravel\Ai\Transcription;
use Otolith\Laravel\Contracts\Driver;
use Otolith\Laravel\Exceptions\TranscriptionException;
use Otolith\Laravel\Facades\Otolith;
use Otolith\Laravel\Tests\TestCase;
use Otolith\Laravel\Transcript;
use Otolith\Laravel\TranscriptionRequest;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\RequiresOperatingSystemFamily;
use Symfony\Component\Process\Process;

class TranscriptionTest extends TestCase
{
    private ?string $socket = null;

    protected function getPackageProviders($app): array
    {
        return [...parent::getPackageProviders($app), AiServiceProvider::class];
    }

    protected function setUp(): void
    {
        parent::setUp();
        config(['otolith.mode' => 'hybrid']);
    }

    protected function tearDown(): void
    {
        if ($this->socket !== null) {
            @unlink($this->socket);
        }
        parent::tearDown();
    }

    public function test_browser_mode_is_the_default_and_never_reads_files_on_the_server(): void
    {
        $this->assertSame('browser', (require dirname(__DIR__, 2).'/config/otolith.php')['mode']);

        config(['otolith.mode' => 'browser']);
        $this->useEchoDriver();

        $this->assertFailsWith('mode', fn () => Otolith::file(__FILE__)->transcribe());
    }

    public function test_an_unknown_mode_is_refused(): void
    {
        config(['otolith.mode' => 'hybird']);

        $this->expectException(InvalidArgumentException::class);
        Otolith::file(__FILE__)->transcribe();
    }

    public function test_a_custom_driver_receives_the_request(): void
    {
        $this->useEchoDriver();
        config(['otolith.language' => 'en']);

        $this->assertSame(basename(__FILE__).' en []', (string) Otolith::file(__FILE__)->transcribe());
        $this->assertSame(
            basename(__FILE__).' hi ["Otolith"]',
            Otolith::file(__FILE__)->language('hi')->vocabulary(['Otolith'])->transcribe()->text,
        );
    }

    public function test_uploaded_files_are_accepted(): void
    {
        $this->useEchoDriver();
        $upload = UploadedFile::fake()->createWithContent('note.wav', 'audio');

        $this->assertStringContainsString(
            basename($upload->getPathname()),
            Otolith::file($upload)->transcribe()->text,
        );
    }

    public function test_an_unknown_driver_is_refused(): void
    {
        $this->expectExceptionMessage('[typo] is not registered');
        Otolith::file(__FILE__)->driver('typo')->transcribe();
    }

    public function test_large_files_never_reach_a_driver(): void
    {
        $this->useEchoDriver();
        config(['otolith.max_file_bytes' => 10]);

        $this->assertFailsWith('limit', fn () => Otolith::file(__FILE__)->transcribe());
    }

    #[DataProvider('notFiles')]
    public function test_only_regular_files_are_read(string $path): void
    {
        $this->useEchoDriver();

        $this->assertFailsWith('audio', fn () => Otolith::file($path)->transcribe());
    }

    public static function notFiles(): array
    {
        return [
            'missing' => ['missing.wav'],
            'directory' => [__DIR__],
            'url' => ['http://127.0.0.1/a.wav'],
            'wrapper' => ['php://filter/resource='.__FILE__],
            'file wrapper' => ['file://'.__FILE__],
        ];
    }

    public function test_an_ai_driver_uses_the_laravel_ai_provider(): void
    {
        Transcription::fake(['From the cloud.']);

        $transcript = Otolith::file(__FILE__)->driver('ai:openai')->language('en')->transcribe();

        $this->assertSame('From the cloud.', $transcript->text);
        $this->assertSame([], $transcript->words);
        Transcription::assertGenerated(fn ($prompt) => $prompt->language === 'en'
            && $prompt->audio instanceof LocalAudio
            && $prompt->audio->path === __FILE__
            && $prompt->provider->name() === 'openai');
    }

    #[RequiresOperatingSystemFamily('Linux')]
    public function test_the_local_driver_speaks_the_server_protocol(): void
    {
        $server = $this->serve('{"ok":true,"language":"en","text":"Hi","words":[{"text":"Hi","start":0.5,"end":1,"join":false}],"srt":"s","vtt":"v"}'."\n");

        $transcript = Otolith::file(__FILE__)->language('en')->vocabulary(['Otolith'])->transcribe();

        $this->assertSame([
            'text' => 'Hi',
            'language' => 'en',
            'words' => [['text' => 'Hi', 'start' => 0.5, 'end' => 1.0, 'join' => false]],
            'srt' => 's',
            'vtt' => 'v',
        ], $transcript->toArray());
        $server->wait();
        $this->assertSame(
            ['path' => __FILE__, 'language' => 'en', 'vocabulary' => ['Otolith']],
            json_decode(explode("\n", $server->getOutput())[1], true),
        );
    }

    #[RequiresOperatingSystemFamily('Linux')]
    #[DataProvider('failures')]
    public function test_server_failures_keep_their_kind(string $reply, string $kind): void
    {
        $this->serve($reply);

        $this->assertFailsWith($kind, fn () => Otolith::file(__FILE__)->transcribe());
    }

    public static function failures(): array
    {
        return [
            'error' => ['{"ok":false,"error":{"kind":"audio","message":"bad file"}}'."\n", 'audio'],
            'not JSON' => ["nope\n", 'internal'],
            'cut off' => ['{"ok":true', 'io'],
        ];
    }

    public function test_a_missing_server_is_explained(): void
    {
        config(['otolith.socket' => '/nonexistent/otolith.sock']);

        $this->expectExceptionMessage('Is otolith serve running');
        Otolith::file(__FILE__)->transcribe();
    }

    /** Run against `otolith serve --language en`: OTOLITH_TEST_SOCKET=/path vendor/bin/phpunit */
    public function test_a_real_server(): void
    {
        $socket = getenv('OTOLITH_TEST_SOCKET') ?: $this->markTestSkipped('OTOLITH_TEST_SOCKET is not set');
        $clip = getenv('OTOLITH_TEST_CLIP') ?: dirname(__DIR__, 4).'/fixtures/fleurs/en/12952903060751652532.wav';
        config(['otolith.socket' => $socket]);

        $transcript = Otolith::file($clip)->language('en')->transcribe();

        $this->assertStringContainsStringIgnoringCase('beer', $transcript->text);
        $this->assertNotEmpty($transcript->words);
        $this->assertStringStartsWith('WEBVTT', $transcript->vtt);
    }

    private function useEchoDriver(): void
    {
        Otolith::extend('echo', fn () => new class implements Driver
        {
            public function transcribe(TranscriptionRequest $request): Transcript
            {
                return new Transcript(basename($request->path)." {$request->language} ".json_encode($request->vocabulary));
            }
        });
        config(['otolith.driver' => 'echo']);
    }

    private function serve(string $reply): Process
    {
        $this->socket = sys_get_temp_dir().'/oto'.bin2hex(random_bytes(4));
        $server = new Process([PHP_BINARY, dirname(__DIR__).'/Fixtures/server.php', $this->socket, $reply]);
        $server->start();
        $server->waitUntil(fn ($type, $output) => str_contains($output, 'listening'));
        config(['otolith.socket' => $this->socket]);

        return $server;
    }

    private function assertFailsWith(string $kind, callable $callback): void
    {
        try {
            $callback();
        } catch (TranscriptionException $exception) {
            $this->assertSame($kind, $exception->kind, $exception->getMessage());

            return;
        }
        $this->fail("Expected a [{$kind}] failure.");
    }
}
