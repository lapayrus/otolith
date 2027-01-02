<?php

return [

    /*
     * "browser": speech becomes text on the visitor's device. The server needs
     * only the published static files, and Otolith::file() refuses to run.
     *
     * "hybrid": the components still work that way, and Otolith::file() also
     * transcribes files on the server with the driver below.
     */
    'mode' => env('OTOLITH_MODE', 'browser'),

    /*
     * "local": an `otolith serve` process on this machine, offline.
     * "ai:<provider>": an online provider of the laravel/ai package, such as
     * "ai:openai". The audio is uploaded to that provider.
     * Or any name registered with Otolith::extend().
     */
    'driver' => env('OTOLITH_DRIVER', 'local'),

    // Default spoken language. When null, the driver decides.
    'language' => env('OTOLITH_LANGUAGE'),

    // Socket or Windows named pipe of `otolith serve`. When null, the path it
    // picks for the same user.
    'socket' => env('OTOLITH_SOCKET'),

    // Seconds allowed for one transcription, just over the server's own limit.
    'timeout' => (int) env('OTOLITH_TIMEOUT', 330),

    // Largest accepted audio file, for every driver.
    'max_file_bytes' => (int) env('OTOLITH_MAX_FILE_BYTES', 100 * 1024 * 1024),

];
