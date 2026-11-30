<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// 10e: the user op folder_get through db.php over real HTTP (php -S on web/agent) against a throwaway MariaDB (never
// production). folders-test.php calls co_folder_get() directly; this one proves the op is reachable: it is a core op (not
// "unknown_op"), 200 for a signed-in person of the installation, 403 for a stranger, 404 for an unknown folder, and a module
// cannot take the name over. The person is a Bearer token whose email answer is already cached (no Google call).
// Driver: python tests/actions-test.py --test folders-http-test.php (seeds owner@example.org, sam@example.org)
declare(strict_types=1);
require __DIR__ . '/../web/agent/modules-lib.php';

$fail = 0;
$ok = static function (string $name, bool $cond) use (&$fail): void {
    if (!$cond) $fail++;
    echo ($cond ? 'ok   ' : 'FAIL ') . $name . "\n";
};

$state = co_agent_home() . '/co-agent/state';
@mkdir($state, 0700, true);
$tokens = ['tok-owner' => 'owner@example.org', 'tok-sam' => 'sam@example.org', 'tok-zed' => 'zed@example.org'];
foreach ($tokens as $t => $email) file_put_contents("$state/token-email-" . hash('sha256', $t), $email);

$s = stream_socket_server('tcp://127.0.0.1:0');
$port = (int)substr(strrchr(stream_socket_get_name($s, false), ':'), 1);
fclose($s);
$cmd = [PHP_BINARY, '-d', 'extension_dir=' . ini_get('extension_dir'), '-d', 'extension=mysqli', '-d', 'extension=mbstring', '-d', 'extension=openssl',
    '-d', 'mysqli.default_port=' . ini_get('mysqli.default_port'), '-S', "127.0.0.1:$port", '-t', realpath(__DIR__ . '/../web/agent')];
$srv = proc_open($cmd, [0 => ['pipe', 'r'], 1 => ['file', 'nul', 'w'], 2 => ['file', 'nul', 'w']], $pipes);
for ($i = 0; $i < 50 && !@fsockopen('127.0.0.1', $port); $i++) usleep(100000);

$call = static function (string $token, array $body) use ($port): array {
    $data = json_encode($body);
    $sock = fsockopen('127.0.0.1', $port, $en, $es, 5);
    fwrite($sock, "POST /db.php HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nAuthorization: Bearer $token\r\nX-CO-Auth: 1\r\n"
        . "Content-Type: application/json\r\nContent-Length: " . strlen($data) . "\r\n\r\n" . $data);
    stream_set_timeout($sock, 30);
    $raw = stream_get_contents($sock);
    fclose($sock);
    [$head, $b] = array_pad(explode("\r\n\r\n", (string)$raw, 2), 2, '');
    if (stripos($head, 'chunked') !== false) {
        $out = '';
        while ($b !== '' && ($p = strpos($b, "\r\n")) !== false) {
            $n = hexdec(substr($b, 0, $p));
            if ($n === 0) break;
            $out .= substr($b, $p + 2, $n);
            $b = substr($b, $p + 2 + $n + 2);
        }
        $b = $out;
    }
    return [(int)(explode(' ', explode("\r\n", $head)[0])[1] ?? 0), json_decode($b, true) ?: []];
};

[$st, $j] = $call('tok-owner', ['op' => 'folder_get', 'id' => 'schedule']);
$ok('the owner: 200 and the folder', $st === 200 && ($j['id'] ?? '') === 'schedule' && is_array($j['items'] ?? null));
[$st, $j] = $call('tok-owner', ['op' => 'folder_get', 'id' => '*']);
$ok('the counters: 200', $st === 200 && isset($j['counts']['schedule'], $j['counts']['watchers'], $j['counts']['system']));
[$st, $j] = $call('tok-owner', ['op' => 'folder_get', 'id' => 'system']);
$ok('system for the owner has the general context row', $st === 200 && in_array('context', array_column($j['items'] ?? [], 'id'), true));
[$st, $j] = $call('tok-sam', ['op' => 'folder_get', 'id' => 'system']);
$ok('a household member: 200 without the general context', $st === 200 && !in_array('context', array_column($j['items'] ?? [], 'id'), true));
[$st] = $call('tok-zed', ['op' => 'folder_get', 'id' => 'schedule']);
$ok('a stranger (not a member): 403', $st === 403);
[$st, $j] = $call('tok-owner', ['op' => 'folder_get', 'id' => 'nope']);
$ok('an unknown folder: 404 not_found', $st === 404 && ($j['error'] ?? '') === 'not_found');
[$st, $j] = $call('tok-owner', ['op' => 'folder_get']);
$ok('no id: 404', $st === 404);
[$st, $j] = $call('tok-owner', ['op' => 'no_such_op_at_all']);
$ok('control: an unknown op is still 400 unknown_op', $st === 400 && ($j['error'] ?? '') === 'unknown_op');
// a restricted job (host path obj_job_*) never reaches folder_get: the op is a user op only
[$st, $j] = $call('tok-owner', ['op' => 'folder_get', 'id' => 'schedule', 'scopeChat' => 'CHAT-1']);
$ok('a scopeChat in the request body changes nothing for a user (the session decides)', $st === 200);
$src = (string)file_get_contents(__DIR__ . '/../web/agent/db.php');
$ok('folder_get is a core op (a module cannot shadow it)', preg_match("/\\\$coreOps = \\[[^;]*'folder_get'/s", $src) === 1);

proc_terminate($srv);
echo $fail ? "FAILED: $fail\n" : "ALL OK\n";
exit($fail ? 1 : 0);
