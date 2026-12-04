<?php
// php tests/server.php  (from the module folder): webkeeper_status / webkeeper_call over the home-relay lib, without a database
declare(strict_types=1);
function co_push_write_atomic(string $p, string $v, int $m = 0600): void { file_put_contents($p . '.t', $v); rename($p . '.t', $p); }
$relay = require __DIR__ . '/../../home-relay/server/ops.php';
$h = require __DIR__ . '/../server/ops.php';
$d = sys_get_temp_dir() . '/web-test-' . bin2hex(random_bytes(5));
mkdir($d);
$checks = 0;
function check(bool $v, string $what): void { global $checks; if (!$v) throw new Exception("failed: $what"); $checks++; }
$rc = ['stateDir' => $d, 'myEnv' => 'enva', 'owner' => true];
$ctx = ['myEnv' => 'enva', 'relay' => [$relay['relay'], $rc]];
$sealed = ['id' => str_repeat('a', 32), 'pk' => base64_encode('pk'), 'iv' => base64_encode('iv'), 'ct' => base64_encode('ciphertext')];
try {
    $st = $h['user']['webkeeper_status']($ctx, []);
    check($st['paired'] === false && $st['online'] === false, 'not paired at first');
    check(($h['user']['webkeeper_call']($ctx, $sealed)['error'] ?? '') === 'not_paired', 'call without worker');
    $t = $relay['push']['relay_worker_token']($rc, ['env' => 'enva'])['token'];
    co_relay_worker($rc, ['env' => 'enva', 'token' => $t, 'nowait' => 1, 'status' => ['pub' => base64_encode('P'), 'modules' => ['calendar' => ['bound' => true]]]]);
    check($h['user']['webkeeper_status']($ctx, [])['paired'] === false, 'worker without this handler: not connected');
    check(($h['user']['webkeeper_call']($ctx, $sealed)['error'] ?? '') === 'not_served', 'call refused');
    co_relay_worker($rc, ['env' => 'enva', 'token' => $t, 'nowait' => 1, 'status' => ['pub' => base64_encode('P'), 'modules' => ['web' => ['bound' => false]]]]);
    $st = $h['user']['webkeeper_status']($ctx, []);
    check($st['paired'] === true && $st['online'] === false, 'store bound elsewhere: offline');
    co_relay_worker($rc, ['env' => 'enva', 'token' => $t, 'nowait' => 1, 'status' => ['pub' => base64_encode('P'),
        'modules' => ['web' => ['bound' => true, 'objects' => 3, 'events' => 5, 'links' => 2, 'title' => 'must not pass']]]]);
    $st = $h['user']['webkeeper_status']($ctx, []);
    check($st['paired'] && $st['online'] && $st['objects'] === 3 && $st['events'] === 5 && $st['links'] === 2 && $st['pub'] === base64_encode('P'), 'flat status for the page');
    check(!array_key_exists('title', $st), 'only counters through the site');
    check(($h['user']['webkeeper_status'](['myEnv' => 'envb', 'relay' => [$relay['relay'], ['myEnv' => 'envb'] + $rc]], [])['paired'] ?? null) === false,
        'another environment sees no worker of enva');
    echo "PHP checks: $checks passed\n";
} finally {
    exec('rm -rf ' . escapeshellarg($d));
}
