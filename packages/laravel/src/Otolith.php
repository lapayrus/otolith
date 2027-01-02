<?php

namespace Otolith\Laravel;

use Closure;
use Illuminate\Contracts\Foundation\Application;
use InvalidArgumentException;
use Otolith\Laravel\Contracts\Driver;
use Otolith\Laravel\Drivers\AiDriver;
use Otolith\Laravel\Drivers\ServerDriver;
use SplFileInfo;

class Otolith
{
    /** @var array<string, Driver|Closure(Application): Driver> */
    private array $custom = [];

    public function __construct(private readonly Application $app) {}

    /**
     * Start transcribing an audio file on the server. Relative paths start at
     * the application's base path.
     */
    public function file(SplFileInfo|string $file): PendingTranscription
    {
        return new PendingTranscription($this, $this->app, $file instanceof SplFileInfo ? $file->getPathname() : $file);
    }

    /**
     * Register a driver, replacing any driver with that name, including "local".
     *
     * @param  Driver|Closure(Application): Driver  $driver
     */
    public function extend(string $name, Driver|Closure $driver): static
    {
        $this->custom[$name] = $driver;

        return $this;
    }

    public function driver(?string $name = null): Driver
    {
        $name ??= (string) $this->config('driver');

        if (isset($this->custom[$name])) {
            $driver = $this->custom[$name];

            return $this->custom[$name] = $driver instanceof Closure ? $driver($this->app) : $driver;
        }

        if ($name === 'local') {
            return new ServerDriver($this->config('socket'));
        }

        if (str_starts_with($name, 'ai:') && $name !== 'ai:') {
            return new AiDriver(substr($name, 3));
        }

        throw new InvalidArgumentException("The Otolith driver [{$name}] is not registered.");
    }

    /**
     * "browser" or "hybrid".
     */
    public function mode(): string
    {
        $mode = $this->config('mode');

        if ($mode !== 'browser' && $mode !== 'hybrid') {
            throw new InvalidArgumentException('OTOLITH_MODE must be "browser" or "hybrid".');
        }

        return $mode;
    }

    private function config(string $key): mixed
    {
        return $this->app->make('config')->get("otolith.{$key}");
    }
}
