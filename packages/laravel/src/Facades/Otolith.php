<?php

namespace Otolith\Laravel\Facades;

use Illuminate\Support\Facades\Facade;

/**
 * @method static \Otolith\Laravel\PendingTranscription file(\SplFileInfo|string $file)
 * @method static \Otolith\Laravel\Otolith extend(string $name, \Otolith\Laravel\Contracts\Driver|\Closure $driver)
 * @method static \Otolith\Laravel\Contracts\Driver driver(string|null $name = null)
 * @method static string mode()
 *
 * @see \Otolith\Laravel\Otolith
 */
class Otolith extends Facade
{
    protected static function getFacadeAccessor(): string
    {
        return \Otolith\Laravel\Otolith::class;
    }
}
