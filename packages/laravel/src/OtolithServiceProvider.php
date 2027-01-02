<?php

namespace Otolith\Laravel;

use Illuminate\Support\Facades\Blade;
use Illuminate\Support\ServiceProvider;

class OtolithServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        $this->mergeConfigFrom(dirname(__DIR__).'/config/otolith.php', 'otolith');

        $this->app->singleton(Otolith::class);
    }

    public function boot(): void
    {
        $base = dirname(__DIR__);

        $this->loadViewsFrom($base.'/resources/views', 'otolith');

        Blade::componentNamespace('Otolith\\Laravel\\View\\Components', 'otolith');

        if (! $this->app->runningInConsole()) {
            return;
        }

        $this->publishes([$base.'/config/otolith.php' => config_path('otolith.php')], 'otolith-config');

        // New Laravel applications republish "laravel-assets" after every
        // composer update, so the browser files follow the package version.
        $this->publishes([
            $base.'/resources/dist' => public_path('vendor/otolith'),
        ], ['otolith-assets', 'laravel-assets']);

        $this->commands([
            Console\InstallCommand::class,
            Console\ModelsCommand::class,
            Console\DoctorCommand::class,
        ]);
    }
}
