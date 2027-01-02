<?php

namespace Otolith\Laravel\Console;

use Illuminate\Console\Command;

class InstallCommand extends Command
{
    protected $signature = 'otolith:install {--force : Overwrite config/otolith.php}';

    protected $description = 'Publish the Otolith configuration and browser files';

    public function handle(): int
    {
        $this->callSilently('vendor:publish', ['--tag' => 'otolith-config', '--force' => $this->option('force')]);
        // The browser files always match the installed package version.
        $this->callSilently('vendor:publish', ['--tag' => 'otolith-assets', '--force' => true]);

        $this->components->info('Published config/otolith.php and public/vendor/otolith.');
        $this->line('  Add a microphone to any Blade view: <x-otolith::mic name="notes" lang="en" />');
        $this->newLine();

        return $this->call('otolith:doctor');
    }
}
