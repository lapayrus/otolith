<?php

namespace Otolith\Laravel\Tests\Feature;

use Illuminate\Support\Facades\File;
use Otolith\Laravel\Tests\TestCase;

class CommandsTest extends TestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        $this->removePublishedFiles();
    }

    protected function tearDown(): void
    {
        $this->removePublishedFiles();
        parent::tearDown();
    }

    public function test_install_publishes_everything_browser_mode_needs(): void
    {
        $this->artisan('otolith:install')->assertSuccessful();

        $this->assertFileExists(config_path('otolith.php'));
        $this->assertFileExists(public_path('vendor/otolith/worker.js'));
    }

    public function test_install_keeps_an_edited_configuration(): void
    {
        File::put(config_path('otolith.php'), '<?php return ["mode" => "browser"];');

        $this->artisan('otolith:install')->assertSuccessful();

        $this->assertStringContainsString('return ["mode"', File::get(config_path('otolith.php')));
    }

    public function test_doctor_finds_outdated_browser_files(): void
    {
        $this->artisan('otolith:doctor')->assertFailed();
        $this->artisan('otolith:install')->assertSuccessful();

        File::append(public_path('vendor/otolith/index.js'), '// old');

        $this->artisan('otolith:doctor')->expectsOutputToContain('outdated')->assertFailed();
    }

    public function test_doctor_checks_the_hybrid_driver(): void
    {
        $this->artisan('otolith:install')->assertSuccessful();

        config(['otolith.mode' => 'hybrid', 'otolith.socket' => '/nonexistent/otolith.sock']);
        $this->artisan('otolith:doctor')->assertFailed();

        config(['otolith.driver' => 'ai:typo']);
        $this->artisan('otolith:doctor')->assertFailed();

        config(['otolith.driver' => 'ai:openai', 'ai.providers.openai' => ['driver' => 'openai']]);
        $this->artisan('otolith:doctor')->assertSuccessful();
    }

    public function test_models_lists_the_pinned_catalog(): void
    {
        $this->artisan('otolith:models', ['language' => 'EN'])
            ->expectsOutputToContain('en-ru-uk.tzf')
            ->assertSuccessful();
        $this->artisan('otolith:models', ['language' => 'xx'])->assertFailed();

        $root = dirname(__DIR__, 4).'/models.json';
        if (is_file($root)) {
            $this->assertFileEquals($root, dirname(__DIR__, 2).'/resources/models.json');
        }
    }

    private function removePublishedFiles(): void
    {
        File::delete(config_path('otolith.php'));
        File::deleteDirectory(public_path('vendor/otolith'));
    }
}
