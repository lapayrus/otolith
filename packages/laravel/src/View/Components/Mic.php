<?php

namespace Otolith\Laravel\View\Components;

use Illuminate\View\Component;
use Illuminate\View\View;

class Mic extends Component
{
    public function __construct(
        public string $lang = 'en',
        public ?string $name = null,
    ) {}

    public function render(): View
    {
        return view('otolith::components.mic');
    }
}
