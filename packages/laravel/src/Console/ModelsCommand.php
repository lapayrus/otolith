<?php

namespace Otolith\Laravel\Console;

use Illuminate\Console\Command;

class ModelsCommand extends Command
{
    protected $signature = 'otolith:models {language? : Only show this language code}';

    protected $description = 'List the languages and models that visitors download';

    public function handle(): int
    {
        $catalog = json_decode(
            file_get_contents(dirname(__DIR__, 2).'/resources/models.json'),
            true,
            flags: JSON_THROW_ON_ERROR,
        );
        $assets = array_column($catalog['assets'], null, 'file');
        $shared = $assets['silero_vad.onnx']['compressed_size'] + $assets['tinypar.tpar']['compressed_size'];
        $only = $this->argument('language');

        $rows = [];
        foreach ($catalog['language_models'] as $language => $file) {
            if ($only === null || strcasecmp($only, $language) === 0) {
                $rows[] = [$language, $file, $this->megabytes($assets[$file]['compressed_size'] + $shared)];
            }
        }

        if ($rows === []) {
            $this->components->error("The language [{$only}] is not supported.");

            return self::FAILURE;
        }

        $this->table(['Language', 'Model', 'First download'], $rows);
        $this->line("Browsers download from {$catalog['source']} once and keep the model. Languages that share a model share the download.");

        return self::SUCCESS;
    }

    private function megabytes(int $bytes): string
    {
        return number_format($bytes / 1_000_000, 1).' MB';
    }
}
