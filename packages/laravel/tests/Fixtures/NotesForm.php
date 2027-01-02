<?php

namespace Otolith\Laravel\Tests\Fixtures;

use Livewire\Component;

class NotesForm extends Component
{
    public string $notes = '';

    public string $fileNotes = '';

    public function render(): string
    {
        return <<<'BLADE'
<div>
    <x-otolith::mic wire:model="notes" lang="hi" />
    <x-otolith::file wire:model="fileNotes" lang="en" />
</div>
BLADE;
    }
}
