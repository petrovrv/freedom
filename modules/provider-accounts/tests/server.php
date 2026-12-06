<?php
// php tests/server.php  (from the module folder): acct_status / acct_call over the home-relay lib, without a database
declare(strict_types=1);
function co_push_write_atomic(string $p, string $v, int $m = 0600): void { file_put_contents($p . '.t', $v); rename($p . '.t', $p); }
$relay = require __DIR__ . '/../../home-relay/server/ops.php';
$h = require __DIR__ . '/../server/ops.php';
$d = sys_get_temp_dir() . '/acct-test-' . bin2hex(random_bytes(5));
mkdir($d);
$checks = 0;
function check(bool $v, string $what): void { global $checks; if (!$v) throw new Exception("failed: $what"); $checks++; }
$rc = ['stateDir' => $d, 'myEnv' => 'enva', 'owner' => false];
$me = ['myEnv' => 'enva', 'relay' => [$relay['relay'], $rc]];
$sealed = ['id' => str_repeat('b', 32), 'pk' => base64_encode('pk'), 'iv' => base64_encode('iv'), 'ct' => base64_encode('ciphertext')];
try {
    $st = $h['user']['acct_status']($me, []);
    check($st['paired'] === false && $st['online'] === false, 'not paired at first');
    check(($h['user']['acct_call']($me, $sealed)['error'] ?? '') === 'not_paired', 'call without worker');
    $t = $relay['push']['relay_worker_token']($rc, ['env' => 'enva'])['token'];
    co_relay_worker($rc, ['env' => 'enva', 'token' => $t, 'nowait' => 1, 'status' => ['pub' => base64_encode('P'), 'modules' => ['calendar' => ['bound' => true]]]]);
    $st = $h['user']['acct_status']($me, []);
    check($st['paired'] === true && $st['online'] === true && $st['served'] === false, 'worker without the accounts handler');
    check(($h['user']['acct_call']($me, $sealed)['error'] ?? '') === 'not_served', 'call refused');
    co_relay_worker($rc, ['env' => 'enva', 'token' => $t, 'nowait' => 1, 'status' => ['pub' => base64_encode('P'),
        'modules' => ['provider-accounts' => ['webConsent' => 1, 'relayAppProtocol' => 1, 'relayApprovalProtocol' => 1]]]]);
    $st = $h['user']['acct_status']($me, []);
    check($st['served'] === true && $st['pub'] === base64_encode('P') && $st['module'] === 'provider-accounts', 'served, key for sealing');
    check(!array_key_exists('status', $st), 'no worker status beyond the flags');
    check(($h['user']['acct_status'](['myEnv' => 'envb', 'relay' => [$relay['relay'], ['myEnv' => 'envb'] + $rc]], [])['paired'] ?? null) === false,
        'another environment sees no worker of enva');
    echo "PHP checks: $checks passed\n";
} finally {
    exec('rm -rf ' . escapeshellarg($d));
}
