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
        $this->assertTrue($mic->hasAttribute('wire:ignore.children'));
        $this->assertFalse($mic->hasAttribute('wire:model'));
        $micValue = $this->one($xpath, '//otolith-mic//input[@type="hidden" and @data-otolith-value]');
        $this->assertSame('notes', $micValue->getAttribute('wire:model'));

        $file = $this->one($xpath, '//otolith-file');
        $this->assertTrue($file->hasAttribute('wire:ignore.children'));
        $this->assertFalse($file->hasAttribute('wire:model'));
        $fileValue = $this->one($xpath, '//otolith-file//input[@type="hidden" and @data-otolith-value]');
        $this->assertSame('fileNotes', $fileValue->getAttribute('wire:model'));
        $this->one($xpath, '//otolith-file//label//input[@type="file" and @data-file]');
    }

    public function test_livewire_round_trip_keeps_wire_ignore_and_wire_model_in_place(): void
    {
        $component = Livewire::test(NotesForm::class)
            ->set('notes', 'from the microphone')
            ->set('fileNotes', 'from the file')
            ->assertSet('notes', 'from the microphone')
            ->assertSet('fileNotes', 'from the file');

        $document = new \DOMDocument();
        $previous = libxml_use_internal_errors(true);
        try {
            $document->loadHTML('<!doctype html><html><body>'.$component->html().'</body></html>');
        } finally {
            libxml_clear_errors();
            libxml_use_internal_errors($previous);
        }
        $xpath = new \DOMXPath($document);

        $this->assertTrue($this->one($xpath, '//otolith-mic')->hasAttribute('wire:ignore.children'));
        $this->assertTrue($this->one($xpath, '//otolith-file')->hasAttribute('wire:ignore.children'));
        $this->assertSame(
            'notes',
            $this->one($xpath, '//otolith-mic//input[@data-otolith-value]')->getAttribute('wire:model'),
        );
        $this->assertSame(
            'fileNotes',
            $this->one($xpath, '//otolith-file//input[@data-otolith-value]')->getAttribute('wire:model'),
        );
    }

    public function test_assets_are_publishable_to_the_documented_path(): void
    {
        $source = dirname(__DIR__, 2).'/resources/dist';
        $published = ServiceProvider::pathsToPublish(OtolithServiceProvider::class, 'otolith-assets');

        $this->assertSame(public_path('vendor/otolith'), $published[$source] ?? null);
        $this->assertFileExists($source.'/index.js');
    }
}
