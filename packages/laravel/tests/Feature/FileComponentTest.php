<?php

namespace Otolith\Laravel\Tests\Feature;

use Otolith\Laravel\Tests\TestCase;

class FileComponentTest extends TestCase
{
    public function test_renders_an_accessible_unstyled_file_input_with_a_named_value(): void
    {
        [$xpath, $html] = $this->render('<x-otolith::file name="notes" lang="en" />');

        $host = $this->one($xpath, '//otolith-file');
        $this->assertSame('en', $host->getAttribute('language'));
        $this->assertTrue($host->hasAttribute('wire:ignore.children'));
        $this->assertFalse($host->hasAttribute('style'));

        $label = $this->one($xpath, '//otolith-file//label');
        $this->assertStringContainsString('Audio file', $label->textContent);
        $input = $this->one($xpath, '//otolith-file//input[@type="file" and @data-file]');
        $this->assertSame('audio/*,.wav,.mp3,.m4a,.flac,.ogg,.webm,.opus', $input->getAttribute('accept'));
        $this->assertFalse($input->hasAttribute('name'));
        $this->assertFalse($input->hasAttribute('wire:model'));

        $status = $this->one($xpath, '//otolith-file//*[@data-status]');
        $this->assertSame('status', $status->getAttribute('role'));
        $this->assertSame('Ready.', trim($status->textContent));

        $transcript = $this->one($xpath, '//otolith-file//*[@data-transcript]');
        $this->assertSame('polite', $transcript->getAttribute('aria-live'));
        $this->assertSame('true', $transcript->getAttribute('aria-atomic'));

        $value = $this->one($xpath, '//otolith-file//input[@type="hidden" and @data-otolith-value]');
        $this->assertSame('notes', $value->getAttribute('name'));

        $this->assertSame(0, $xpath->query('//*[@style]')->length);
        $this->assertStringContainsString('src="http://localhost/vendor/otolith/index.js"', $html);
    }

    public function test_binds_wire_model_to_the_hidden_value_and_forwards_wrapper_attributes(): void
    {
        [$xpath] = $this->render(
            '<x-otolith::file wire:model="notes" lang="hi" class="field" id="file-field" />',
        );

        $host = $this->one($xpath, '//otolith-file');
        $this->assertSame('hi', $host->getAttribute('language'));
        $this->assertSame('field', $host->getAttribute('class'));
        $this->assertSame('file-field', $host->getAttribute('id'));
        $this->assertTrue($host->hasAttribute('wire:ignore.children'));
        $this->assertFalse($host->hasAttribute('wire:model'));

        $value = $this->one($xpath, '//otolith-file//input[@type="hidden" and @data-otolith-value]');
        $this->assertSame('notes', $value->getAttribute('wire:model'));
        $this->assertFalse($value->hasAttribute('name'));
    }

    public function test_a_language_attribute_overrides_the_default_without_duplicate_attributes(): void
    {
        [$xpath, $html] = $this->render('<x-otolith::file language="hi" lang="en" />');

        $this->assertSame('hi', $this->one($xpath, '//otolith-file')->getAttribute('language'));
        $this->assertSame(1, substr_count($html, 'language="'));
    }

    public function test_defaults_to_english_and_escapes_attributes(): void
    {
        [$xpath] = $this->render('<x-otolith::file />');
        $this->assertSame('en', $this->one($xpath, '//otolith-file')->getAttribute('language'));

        [, $html] = $this->render(
            '<x-otolith::file :name="$name" />',
            ['name' => '"><script>alert(1)</script>'],
        );
        $this->assertStringNotContainsString('<script>alert(1)</script>', $html);
        $this->assertStringContainsString('name="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"', $html);
    }
}
