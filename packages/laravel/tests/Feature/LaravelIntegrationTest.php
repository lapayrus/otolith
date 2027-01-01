<?php

namespace Otolith\Laravel\Tests\Feature;

use Illuminate\Support\ServiceProvider;
use Livewire\Livewire;
use Otolith\Laravel\OtolithServiceProvider;
use Otolith\Laravel\Tests\Fixtures\NotesForm;
use Otolith\Laravel\Tests\TestCase;

class LaravelIntegrationTest extends TestCase
{
    public function test_livewire_wire_model_is_rendered_on_the_hidden_value_fields(): void
    {
        $component = Livewire::test(NotesForm::class);
        $document = new \DOMDocument();
        $previous = libxml_use_internal_errors(true);
        try {
            $document->loadHTML('<!doctype html><html><body>'.$component->html().'</body></html>');
        } finally {
            libxml_clear_errors();
            libxml_use_internal_errors($previous);
        }
        $xpath = new \DOMXPath($document);

        $mic = $this->one($xpath, '//otolith-mic');
        $this->assertSame('hi', $mic->getAttribute('language'));
        $this->assertFalse($mic->hasAttribute('wire:model'));
        $micValue = $this->one($xpath, '//otolith-mic//input[@type="hidden" and @data-otolith-value]');
        $this->assertSame('notes', $micValue->getAttribute('wire:model'));

        $file = $this->one($xpath, '//otolith-file');
        $this->assertFalse($file->hasAttribute('wire:model'));
        $fileValue = $this->one($xpath, '//otolith-file//input[@type="hidden" and @data-otolith-value]');
        $this->assertSame('fileNotes', $fileValue->getAttribute('wire:model'));
        $this->one($xpath, '//otolith-file//label//input[@type="file" and @data-file]');
    }

    public function test_assets_are_publishable_to_the_documented_path(): void
    {
        $source = dirname(__DIR__, 2).'/resources/dist';
        $published = ServiceProvider::pathsToPublish(OtolithServiceProvider::class, 'otolith-assets');

        $this->assertSame(public_path('vendor/otolith'), $published[$source] ?? null);
        $this->assertFileExists($source.'/index.js');
    }
}
