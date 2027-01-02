<?php

// Answers one request like `otolith serve`: php server.php SOCKET REPLY. The
// request is printed, so a test can check it.
[, $socket, $reply] = $argv;
$server = stream_socket_server("unix://{$socket}") ?: exit(1);
echo "listening\n";
$connection = stream_socket_accept($server, 20);
echo fgets($connection);
fwrite($connection, $reply);
