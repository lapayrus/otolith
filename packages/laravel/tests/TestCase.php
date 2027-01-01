<?php

namespace Otolith\Laravel\Tests;

use DOMDocument;
use DOMElement;
use DOMXPath;
use Illuminate\Support\Facades\Blade;
use Livewire\LivewireServiceProvider;
use Orchestra\Testbench\TestCase as Orchestra;
use Otolith\Laravel\OtolithServiceProvider;

abstract class TestCase extends Orchestra
{
    protected function getPackageProviders($app): array
    {
        return [OtolithServiceProvider::class, LivewireServiceProvider::class];
    }

    protected function getEnvironmentSetUp($app): void
    {
        $app['config']->set('app.key', 'base64:'.base64_encode(str_repeat('a', 32)));
    }

    /**
     * @return array{0: DOMXPath, 1: string}
     */
    protected function render(string $template, array $data = []): array
    {
        $html = Blade::render($template, $data);
        $document = new DOMDocument();
        $previous = libxml_use_internal_errors(true);
        try {
            $document->loadHTML('<!doctype html><html><body>'.$html.'</body></html>');
        } finally {
            libxml_clear_errors();
            libxml_use_internal_errors($previous);
        }

        return [new DOMXPath($document), $html];
    }

    protected function one(DOMXPath $xpath, string $expression): DOMElement
    {
        $nodes = $xpath->query($expression);
        $this->assertNotFalse($nodes);
        $this->assertSame(1, $nodes->length, "expected one node for {$expression}");

        $node = $nodes->item(0);
        $this->assertInstanceOf(DOMElement::class, $node);

        return $node;
    }

    protected function noNode(DOMXPath $xpath, string $expression): void
    {
        $nodes = $xpath->query($expression);
        $this->assertNotFalse($nodes);
        $this->assertSame(0, $nodes->length, "expected no node for {$expression}");
    }
}
