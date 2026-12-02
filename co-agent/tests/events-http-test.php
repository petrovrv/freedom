<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// CO Web 0.161.0: the user op events over real HTTP against a throwaway MariaDB (never production) - meta (count, newest
// seq, last change), sinceUtc (only rows written after then, 5 s overlap), limit (the newest N), and the old full read.
// Driver: python tests/actions-test.py --test events-http-test.php
declare(strict_types=1);
require __DIR__ . '/../web/agent/modules-lib.php';

$fail = 0;
$ok = static function (string $name, bool $cond) use (&$fail): void {
    if (!$cond) $fail++;
    echo ($cond ? 'ok   ' : 'FAIL ') . $name . "\n";
};
$db = co_db();
co_db_put(['projects' => [['projectId' => 'PEV', 'title' => 'Events', 'environmentId' => 'owner']]]);
co_db_put(['chats' => [['chatId' => 'CHAT-EV-1', 'projectId' => 'PEV', 'title' => 'Long chat', 'rootBranchId' => 'BR-root']]]);
$ev = static fn(int $seq, string $text = 'm'): array => ['schemaVersion' => 1, 'eventId' => "EVT-EV-$seq", 'sequence' => $seq,
    'createdUtc' => gmdate('Y-m-d\TH:i:s.000\Z'), 'chatId' => 'CHAT-EV-1', 'branchId' => 'BR-root',
    'type' => $seq % 2 ? 'user_message' : 'assistant_message', 'jobId' => 'JOB-EV-' . intdiv($seq + 1, 2), 'text' => "$text $seq"];
$all = [];
for ($i = 1; $i <= 10; $i++) $all[] = $ev($i);
co_db_put(['events' => $all]);
// rows written long ago: the delta must not return them
$db->query("UPDATE events SET synced_utc = DATE_SUB('2026-01-01 00:00:00.000', INTERVAL 10 - seq MINUTE) WHERE chat_id = 'CHAT-EV-1'");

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


$seqs = static fn(array $j): array => array_map(static fn(array $e): int => (int)$e['sequence'], $j['events'] ?? []);

[$st, $j] = $call('tok-owner', ['op' => 'events', 'chatId' => 'CHAT-EV-1']);
$ok('old call: 200, all 10 in order, no meta', $st === 200 && $seqs($j) === range(1, 10) && !isset($j['meta']));
[$st, $j] = $call('tok-owner', ['op' => 'events', 'chatId' => 'CHAT-EV-1', 'meta' => true]);
$meta = $j['meta'] ?? [];
$ok('meta: count 10, max seq 10, last change', $st === 200 && ($meta['count'] ?? 0) === 10 && ($meta['maxSeq'] ?? 0) === 10
    && str_starts_with((string)($meta['syncedUtc'] ?? ''), '2026-01-01 00:00:00'));
[$st, $j] = $call('tok-owner', ['op' => 'events', 'chatId' => 'CHAT-EV-1', 'limit' => 3, 'meta' => true]);
$ok('limit 3: the newest three, oldest first', $st === 200 && $seqs($j) === [8, 9, 10] && ($j['meta']['count'] ?? 0) === 10);
[$st, $j] = $call('tok-owner', ['op' => 'events', 'chatId' => 'CHAT-EV-1', 'sinceUtc' => $meta['syncedUtc'], 'meta' => true]);
$ok('nothing changed: only the row inside the 5 s overlap', $st === 200 && $seqs($j) === [10]);
// one message edited in place (hidden mark), one new message
$e3 = $ev(3, 'edited');
co_db_put(['events' => [$e3, $ev(11)]]);
[$st, $j] = $call('tok-owner', ['op' => 'events', 'chatId' => 'CHAT-EV-1', 'sinceUtc' => $meta['syncedUtc'], 'meta' => true]);
$ok('delta: the edited and the new row only', $st === 200 && $seqs($j) === [3, 10, 11] && ($j['events'][0]['text'] ?? '') === 'edited 3'
    && ($j['meta']['count'] ?? 0) === 11 && ($j['meta']['maxSeq'] ?? 0) === 11);
$m2 = $j['meta']['syncedUtc'] ?? '';
[$st, $j] = $call('tok-owner', ['op' => 'events', 'chatId' => 'CHAT-EV-1', 'sinceUtc' => $m2]);
$ok('the 5 s overlap returns the last writes again (deduplicated by the client)', $st === 200 && $seqs($j) === [3, 11]);
$db->query("DELETE FROM events WHERE event_id = 'EVT-EV-5'");
[$st, $j] = $call('tok-owner', ['op' => 'events', 'chatId' => 'CHAT-EV-1', 'sinceUtc' => $m2, 'meta' => true]);
$ok('a deleted row shows in the count (client reloads in full)', $st === 200 && ($j['meta']['count'] ?? 0) === 10);
[$st, $j] = $call('tok-owner', ['op' => 'events', 'chatId' => 'CHAT-EV-1', 'sinceUtc' => "x' OR 1=1 -- "]);
$ok('a bad sinceUtc is ignored (full read)', $st === 200 && count($j['events'] ?? []) === 10);
[$st] = $call('tok-zed', ['op' => 'events', 'chatId' => 'CHAT-EV-1', 'meta' => true]);
$ok('a stranger: 403', $st === 403);
[$st, $j] = $call('tok-sam', ['op' => 'events', 'chatId' => 'CHAT-EV-1', 'limit' => 2, 'meta' => true]);
$ok('a household member without a share: 403', $st === 403);
[$st, $j] = $call('tok-owner', ['op' => 'events', 'chatId' => 'CHAT-NOPE', 'meta' => true]);
$ok('unknown chat: 404', $st === 404);

proc_terminate($srv);
echo $fail ? "FAILED: $fail\n" : "ALL OK\n";
exit($fail ? 1 : 0);
