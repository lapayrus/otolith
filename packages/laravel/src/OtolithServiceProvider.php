<?php

namespace Otolith\Laravel;

use Illuminate\Support\Facades\Blade;
use Illuminate\Support\ServiceProvider;

class OtolithServiceProvider extends ServiceProvider
{
    public function boot(): void
    {
        $base = dirname(__DIR__);

        $this->loadViewsFrom($base.'/resources/views', 'otolith');

        Blade::componentNamespace('Otolith\\Laravel\\View\\Components', 'otolith');

        $this->publishes([
            $base.'/resources/dist' => public_path('vendor/otolith'),
        ], 'otolith-assets');
    }
}
