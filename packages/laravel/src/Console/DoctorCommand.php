<?php

namespace Otolith\Laravel\Console;

use Illuminate\Console\Command;
use Otolith\Laravel\Drivers\ServerDriver;
use Otolith\Laravel\Otolith;
use Throwable;

class DoctorCommand extends Command
{
    protected $signature = 'otolith:doctor';

    protected $description = 'Check that Otolith can run in this application';

    public function handle(Otolith $otolith): int
    {
        $healthy = $this->check('Browser files', $this->browserFiles(...));

        $url = (string) config('app.url');
        $host = (string) parse_url($url, PHP_URL_HOST);
        if (parse_url($url, PHP_URL_SCHEME) !== 'https' && ! in_array($host, ['localhost', '127.0.0.1'], true)) {
            $this->components->warn("Browsers only allow the microphone on HTTPS pages, and APP_URL is [{$url}].");
        }

        $healthy = $this->check('Mode', $otolith->mode(...)) && $healthy;
        if ($healthy && $otolith->mode() === 'browser') {
            $this->line('  Browser mode needs no binary, FFI, proc_open or queue on this server.');
        } elseif ($healthy) {
            $healthy = $this->check('Driver', fn () => $this->driver($otolith));
        }

        return $healthy ? self::SUCCESS : self::FAILURE;
    }

    /**
     * @param  callable(): string  $check
     */
    private function check(string $label, callable $check): bool
    {
        try {
            $this->components->twoColumnDetail($label, '<fg=green>'.$check().'</>');

            return true;
        } catch (Throwable $exception) {
            $this->components->twoColumnDetail($label, '<fg=red>failed</>');
            $this->components->error($exception->getMessage());

            return false;
        }
    }

    private function browserFiles(): string
    {
        $published = public_path('vendor/otolith');

        foreach (glob(dirname(__DIR__, 2).'/resources/dist/*') as $file) {
            $copy = $published.'/'.basename($file);
            if (! is_file($copy) || hash_file('sha256', $copy) !== hash_file('sha256', $file)) {
                throw new \RuntimeException('public/vendor/otolith is missing or outdated. Run: php artisan otolith:install');
            }
        }

        return 'published';
    }

    private function driver(Otolith $otolith): string
    {
        $name = (string) config('otolith.driver');
        $driver = $otolith->driver();

        if ($driver instanceof ServerDriver) {
            $driver->ping();
        }
        if (str_starts_with($name, 'ai:') && config('ai.providers.'.substr($name, 3)) === null) {
            throw new \RuntimeException("config/ai.php has no provider named [".substr($name, 3).'].');
        }

        return $name;
    }
}
