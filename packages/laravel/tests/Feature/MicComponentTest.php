<?php

namespace Otolith\Laravel\Tests\Feature;

use Otolith\Laravel\Tests\TestCase;

class MicComponentTest extends TestCase
{
    public function test_renders_an_accessible_unstyled_mic_with_a_named_value(): void
    {
        [$xpath, $html] = $this->render('<x-otolith::mic name="notes" lang="en" />');

        $host = $this->one($xpath, '//otolith-mic');
        $this->assertSame('en', $host->getAttribute('language'));
        $this->assertTrue($host->hasAttribute('wire:ignore.children'));
        $this->assertFalse($host->hasAttribute('style'));

        $button = $this->one($xpath, '//otolith-mic//button[@data-mic]');
        $this->assertSame('button', $button->getAttribute('type'));
        $this->assertSame('false', $button->getAttribute('aria-pressed'));
        $this->assertSame('Start microphone', trim($button->textContent));

        $status = $this->one($xpath, '//otolith-mic//*[@data-status]');
        $this->assertSame('status', $status->getAttribute('role'));
        $this->assertSame('Ready.', trim($status->textContent));

        $transcript = $this->one($xpath, '//otolith-mic//*[@data-transcript]');
        $this->assertSame('polite', $transcript->getAttribute('aria-live'));
        $this->assertSame('true', $transcript->getAttribute('aria-atomic'));

        $value = $this->one($xpath, '//otolith-mic//input[@type="hidden" and @data-otolith-value]');
        $this->assertSame('notes', $value->getAttribute('name'));
        $this->assertFalse($value->hasAttribute('wire:model'));

        $this->assertSame(0, $xpath->query('//*[@style]')->length);
        $this->assertStringContainsString('src="http://localhost/vendor/otolith/index.js"', $html);
    }

    public function test_binds_wire_model_to_the_hidden_value_and_forwards_wrapper_attributes(): void
    {
        [$xpath] = $this->render(
            '<x-otolith::mic wire:model.live="notes" lang="hi" class="field" id="mic-field" />',
        );

        $host = $this->one($xpath, '//otolith-mic');
        $this->assertSame('hi', $host->getAttribute('language'));
        $this->assertSame('field', $host->getAttribute('class'));
        $this->assertSame('mic-field', $host->getAttribute('id'));
        $this->assertTrue($host->hasAttribute('wire:ignore.children'));
        $this->assertFalse($host->hasAttribute('wire:model'));
        $this->assertFalse($host->hasAttribute('wire:model.live'));

        $value = $this->one($xpath, '//otolith-mic//input[@type="hidden" and @data-otolith-value]');
        $this->assertSame('notes', $value->getAttribute('wire:model.live'));
        $this->assertFalse($value->hasAttribute('name'));
    }

    public function test_keeps_name_and_wire_model_together_when_both_are_given(): void
    {
        [$xpath] = $this->render('<x-otolith::mic name="notes" wire:model="notes" lang="en" />');

        $value = $this->one($xpath, '//otolith-mic//input[@type="hidden" and @data-otolith-value]');
        $this->assertSame('notes', $value->getAttribute('name'));
        $this->assertSame('notes', $value->getAttribute('wire:model'));
    }

    public function test_a_language_attribute_overrides_the_default_without_duplicate_attributes(): void
    {
        [$xpath, $html] = $this->render('<x-otolith::mic language="hi" lang="en" />');

        $this->assertSame('hi', $this->one($xpath, '//otolith-mic')->getAttribute('language'));
        $this->assertSame(1, substr_count($html, 'language="'));
    }

    public function test_defaults_to_english_and_escapes_attributes(): void
    {
        [$xpath] = $this->render('<x-otolith::mic />');
        $this->assertSame('en', $this->one($xpath, '//otolith-mic')->getAttribute('language'));

        [, $html] = $this->render(
            '<x-otolith::mic :name="$name" :lang="$lang" />',
            ['name' => '"><script>alert(1)</script>', 'lang' => 'en" autofocus'],
        );
        $this->assertStringNotContainsString('<script>alert(1)</script>', $html);
        $this->assertStringContainsString('name="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"', $html);
        $this->assertStringContainsString('language="en&quot; autofocus"', $html);
    }

    public function test_asset_script_is_emitted_once_across_components(): void
    {
        [$xpath] = $this->render(
            '<div><x-otolith::mic name="notes" /><x-otolith::file name="transcript" /></div>',
        );

        $this->assertSame(1, $xpath->query('//script[@type="module"]')->length);
    }
}
