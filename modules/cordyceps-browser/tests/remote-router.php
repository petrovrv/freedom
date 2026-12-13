<?php
// Offline fixture only: caller creates a private temporary directory and supplies it as argv[1].
// No network listener, real authentication, credentials, or production environment access.
declare(strict_types=1);
require __DIR__.'/../server/remote.php';
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
try {
    $dir = $argv[1] ?? '';
    if ($dir === '' || !is_dir($dir)) throw new RuntimeException('fixture_directory_required');
    $raw = stream_get_contents(STDIN, 2100001);
    if (!is_string($raw) || strlen($raw) > 2100000) throw new RuntimeException('fixture_input_limit');
    $in = json_decode($raw, true, 32, JSON_THROW_ON_ERROR);
    if (!is_array($in) || !in_array($in['op'] ?? '', ['host','client'], true) || !is_array($in['args'] ?? null)) throw new RuntimeException('fixture_input_invalid');
    $out = co_remote_exchange(['owner'=>true, 'myEnv'=>'synthetic-remote-fixture', 'stateDir'=>$dir], $in['args'], $in['op']==='host');
    echo json_encode($out, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
} catch (Throwable $e) {
    fwrite(STDERR, 'remote fixture: '.$e->getMessage()."\n");
    exit(1);
}
