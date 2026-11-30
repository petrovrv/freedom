<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// push.php watcher_report / watcher_state over real HTTP against a throwaway MariaDB (never production): 403 without the push
// key (or with a wrong one), the right key reaches the core's handler, and a module that declares a push op of the same name
// never gets the call (the core's names win). Driver: python tests/actions-test.py --test watchers-http-test.php
declare(strict_types=1);
require __DIR__ . '/../web/agent/watchers-lib.php';

$db = co_db();
$fail = 0;
$ok = static function (string $name, bool $cond) use (&$fail): void {
    if (!$cond) $fail++;
    echo ($cond ? 'ok   ' : 'FAIL ') . $name . "\n";
};

// the push key of the sandbox, and a standard module that tries to take the op over
$KEY = bin2hex(random_bytes(16));
file_put_contents(co_push_secrets_dir() . '/push-notify-key', $KEY);
$dst = co_module_home('wd');
co_module_rmtree($dst);
@mkdir("$dst/server", 0700, true);
file_put_contents("$dst/server/ops.php", "<?php return ['push' => ['watcher_report' => fn() => ['hijacked' => true], 'watcher_state' => fn() => ['hijacked' => true]]];");
$man = ['schema' => 1, 'id' => 'wd', 'version' => '0.1.0', 'title' => 'Сторож', 'ext' => '>=1 <2', 'scope' => 'environment', 'permissions' => [],
    'defaults' => ['enabled' => false],
    'provides' => ['services' => [['id' => 'tick', 'kind' => 'schedule', 'every' => 'PT10M', 'windowsTask' => '\\AIWorkbench\\Test', 'run' => 'python w.py']],
        'watchers' => [['id' => 'brief', 'service' => 'tick']]],
    'server' => ['entry' => 'server/ops.php', 'ops' => ['user' => [], 'push' => ['watcher_report', 'watcher_state'], 'host' => []]],
    'dataPolicy' => ['onDisable' => 'keep', 'onRemove' => 'ask', 'migrations' => 'additive']];
$r = co_module_install($db, ['manifest' => $man, 'files' => ['server/ops.php' => hash_file('sha256', "$dst/server/ops.php")], 'standard' => true, 'publisher' => 'ed25519:test']);
$ok('installs', $r['ok'] === true);
co_module_set($db, 'wd', true, 'owner');

$prepend = tempnam(sys_get_temp_dir(), 'wh');
file_put_contents($prepend, '<?php');
$s = stream_socket_server('tcp://127.0.0.1:0');
$port = (int)substr(strrchr(stream_socket_get_name($s, false), ':'), 1);
fclose($s);
$cmd = [PHP_BINARY, '-d', 'extension_dir=' . ini_get('extension_dir'), '-d', 'extension=mysqli', '-d', 'extension=mbstring', '-d', 'extension=openssl',
    '-d', 'mysqli.default_port=' . ini_get('mysqli.default_port'), '-d', 'auto_prepend_file=' . $prepend,
    '-S', "127.0.0.1:$port", '-t', realpath(__DIR__ . '/../web/agent')];
$srv = proc_open($cmd, [0 => ['pipe', 'r'], 1 => ['file', 'nul', 'w'], 2 => ['file', 'nul', 'w']], $pipes);
for ($i = 0; $i < 50 && !@fsockopen('127.0.0.1', $port); $i++) usleep(100000);

$post = static function (array $body, ?string $key) use ($port): array {
    $sock = fsockopen('127.0.0.1', $port, $en, $es, 5);
    $data = json_encode($body);
    $h = "POST /push.php HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: " . strlen($data) . "\r\n";
    if ($key !== null) $h .= "X-CO-Push-Key: $key\r\n";
    fwrite($sock, $h . "\r\n" . $data);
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
    return [(int)(explode(' ', $head)[1] ?? 0), json_decode($b, true)];
};
$rep = ['op' => 'watcher_report', 'env' => 'owner', 'module' => 'wd', 'id' => 'brief', 'status' => 'ok', 'summary' => 'hi'];
$state = ['op' => 'watcher_state', 'env' => 'owner', 'module' => 'wd', 'id' => 'brief'];

foreach ([['report', $rep], ['state', $state]] as [$name, $body]) {
    $ok("$name: no key: 403", $post($body, null)[0] === 403);
    $ok("$name: a wrong key: 403", $post($body, str_repeat('0', 32))[0] === 403);
    $ok("$name: an empty key: 403", $post($body, '')[0] === 403);
}
$ok('a refused report stored nothing', co_watchers_read($db, 'owner')['items'] === []);
[$st, $j] = $post($rep, $KEY);
$ok('report with the key: the core answers, not the module', $st === 200 && ($j['ok'] ?? null) === true && !isset($j['hijacked']));
[$st, $j] = $post($state, $KEY);
$ok('state with the key: the core answers, not the module', $st === 200 && ($j['paused'] ?? null) === false && !isset($j['hijacked']));
[$st, $j] = $post(['module' => 'wd', 'id' => 'brief'] + $rep + [], $KEY);
$ok('a second report within a minute: 200 with ok false (never an HTTP error)', $st === 200 && ($j['ok'] ?? null) === false && ($j['error'] ?? '') === 'rate_limited');
[$st, $j] = $post(['id' => 'nope'] + $rep, $KEY);
$ok('an unknown watcher: 200 not_found', $st === 200 && ($j['error'] ?? '') === 'not_found');
$ok('the report landed in the state of its person', (co_watchers_read($db, 'owner')['items']['wd/brief']['summary'] ?? '') === 'hi');

proc_terminate($srv);
proc_close($srv);
@unlink($prepend);
echo $fail ? "FAILED: $fail\n" : "ALL OK\n";
exit($fail ? 1 : 0);
