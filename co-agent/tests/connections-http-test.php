<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// Batch and module assets: the user op events over real HTTP against a throwaway MariaDB (never production) - meta (count, newest
// seq, last change), sinceUtc (only rows written after then, 5 s overlap), limit (the newest N), and the old full read.
// Driver: python tests/actions-test.py --test connections-http-test.php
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



// A Drive/host snapshot can arrive after a newer browser trash write. Import ordering
// compares the document revision, never the skewed server arrival clock.
$oldChat = ['chatId' => 'CHAT-SYNC-RACE', 'projectId' => 'PEV', 'title' => 'Before trash',
    'updatedUtc' => '2026-12-13T00:53:34.548Z'];
co_db_put(['chats' => [$oldChat]]);
$trash = array_replace($oldChat, ['title' => 'Trashed title', 'archived' => true,
    'trashedUtc' => '2026-12-13T00:53:38.584Z', 'updatedUtc' => '2026-12-13T00:53:38.584Z']);
[$st] = $call('tok-owner', ['op' => 'put_user', 'chats' => [$trash]]);
$ok('browser trash write accepted', $st === 200);
$readChat = static fn(): array => $db->query("SELECT data,sha,updated_utc,synced_utc FROM chats WHERE chat_id='CHAT-SYNC-RACE'")->fetch_assoc();
$keptTrash = $readChat();
foreach ([$oldChat, array_diff_key($oldChat, ['updatedUtc' => true])] as $stale) {
    $r = co_db_put(['chats' => [$stale]], false, true);
    $ok('stale or undated imported chat preserves complete row', $readChat() === $keptTrash
        && $r['skipped'] === 1 && $r['staleChats'] === ['CHAT-SYNC-RACE'] && $r['rejected'] === []);
}
$legacy = ['chatId' => 'CHAT-SYNC-LEGACY', 'projectId' => 'PEV', 'title' => 'Legacy'];
$r = co_db_put(['chats' => [$legacy]], false, true);
$ok('new legacy import without date accepted', $r['inserted'] === 1 && $r['skipped'] === 0);
$r = co_db_put(['chats' => [array_replace($legacy, ['title' => 'Legacy changed'])]], false, true);
$ok('undated legacy on undated row accepted', $r['updated'] === 1 && $r['skipped'] === 0);
$r = co_db_put(['chats' => [array_replace($legacy, ['updatedUtc' => '2026-12-13T00:53:00Z'])]], false, true);
$ok('dated import upgrades legacy row', $r['updated'] === 1 && $r['skipped'] === 0);
$tied = array_replace($oldChat, ['updatedUtc' => $trash['updatedUtc']]);
$r = co_db_put(['chats' => [$tied]], false, true);
$ok('equal revision conflict cannot remove trash', $r['skipped'] === 1 && $readChat() === $keptTrash);
co_db_import_maps($db, [['folder-current', 'chatdir', 'CHAT-SYNC-RACE'], ['file-current', 'chat', 'CHAT-SYNC-RACE']], []);
$mapState = static fn(): array => [
    $db->query("SELECT folder_id FROM chats WHERE chat_id='CHAT-SYNC-RACE'")->fetch_row(),
    $db->query("SELECT file_id,kind,rec_id,updated_utc FROM drive_map WHERE rec_id='CHAT-SYNC-RACE' ORDER BY file_id")->fetch_all(MYSQLI_ASSOC),
];
$keptMap = $mapState();
co_db_import_maps($db, [['folder-stale', 'chatdir', 'CHAT-SYNC-RACE'], ['file-stale', 'chat', 'CHAT-SYNC-RACE']], array_fill_keys($r['staleChats'], true));
$ok('skipped import preserves file mapping and folder id', $mapState() === $keptMap);
co_db_import_maps($db, [['folder-new', 'chatdir', 'CHAT-SYNC-RACE']], []);
$ok('accepted import still enriches folder id', $mapState()[0] === ['folder-new']);
co_db_import_maps($db, [['project-folder', 'projectdir', 'PEV'], ['event-file', 'event', 'EVT-MAP']], ['CHAT-SYNC-RACE' => true]);
$ok('nonchat mappings unchanged', $db->query("SELECT folder_id FROM projects WHERE project_id='PEV'")->fetch_row() === ['project-folder']
    && $db->query("SELECT rec_id FROM drive_map WHERE file_id='event-file'")->fetch_row() === ['EVT-MAP']);
// An identical equal revision remains an idempotent import.
$r = co_db_put(['chats' => [$trash]], false, true);
$ok('matching import idempotent', $r['same'] === 1 && $readChat() === $keptTrash);
$restored = array_replace($trash, ['archived' => false, 'trashedUtc' => '', 'updatedUtc' => '2026-12-13T00:53:39.001Z']);
$r = co_db_put(['chats' => [$restored]], false, true);
$ok('newer imported restore accepted', $r['updated'] === 1 && json_decode($readChat()['data'], true)['trashedUtc'] === '');
$newerStill = array_replace($restored, ['updatedUtc' => '2026-12-13T00:53:40.000Z']);
$r = co_db_put(['chats' => [$oldChat, $newerStill]], false, true);
$ok('mixed revisions advance data but keep ambiguous mappings', $r['updated'] === 1 && $r['skipped'] === 1
    && $r['staleChats'] === ['CHAT-SYNC-RACE'] && json_decode($readChat()['data'], true)['updatedUtc'] === $newerStill['updatedUtc']);
// An explicit authenticated edit is not an import: a client behind the server clock may still restore.
co_db_put(['chats' => [array_replace($trash, ['updatedUtc' => '2026-12-13T00:55:04.000Z'])]]);
[$st, $r] = $call('tok-owner', ['op' => 'put_user', 'chats' => [$restored]]);
$ok('explicit restore accepted despite server clock skew', $st === 200 && json_decode($readChat()['data'], true)['trashedUtc'] === '');
[$st] = $call('tok-sam', ['op' => 'put_user', 'chats' => [$trash]]);
$ok('stale import repair does not relax user write ACL', $st === 403);

// The first message includes topic text, so CO Web sends dossier_context in the gzip envelope.
// Exercise the real HTTP decoder and keep the same target ACL for both encodings.
require_once __DIR__ . '/../web/agent/dossier-lib.php';
co_dossier_add($db, 'owner', 'me', 'Private', 'Private dossier marker', [], 'user');
co_dossier_add($db, 'owner', 'people', 'Neighbour', 'People dossier marker', [], 'user');
$gzip = static fn(array $body): array => ['gz' => base64_encode(gzencode(json_encode($body)))];
$dossier = ['op' => 'dossier_context', 'projectId' => 'PEV', 'chatId' => 'CHAT-EV-1', 'text' => 'reply pong'];
foreach (['CHAT-EV-1', 'CHAT-NEW-NOT-STORED'] as $cid) {
    $req = array_replace($dossier, ['chatId' => $cid]);
    [$plainStatus, $plainBody] = $call('tok-owner', $req);
    [$gzStatus, $gzBody] = $call('tok-owner', $gzip($req));
    $ok("dossier topic gzip equals plain $cid", $plainStatus === 200 && $gzStatus === 200 && $gzBody === $plainBody
        && ($gzBody['peopleOnly'] ?? true) === false && str_contains($gzBody['text'] ?? '', 'Private dossier marker'));
    [$plainStatus] = $call('tok-sam', $req);
    [$gzStatus] = $call('tok-sam', $gzip($req));
    $ok("dossier private target refused in both encodings $cid", $plainStatus === 403 && $gzStatus === 403);
}
$db->query("INSERT INTO shares (kind, target_id, env, role, created_utc) VALUES ('project', 'PEV', 'sam', 'viewer', UTC_TIMESTAMP())");
foreach (['tok-owner', 'tok-sam'] as $token) {
    [$plainStatus, $plainBody] = $call($token, $dossier);
    [$gzStatus, $gzBody] = $call($token, $gzip($dossier));
    $ok("dossier shared people-only in both encodings $token", $plainStatus === 200 && $gzStatus === 200 && $gzBody === $plainBody
        && ($gzBody['peopleOnly'] ?? false) === true && str_contains($gzBody['text'] ?? '', 'People dossier marker')
        && !str_contains($gzBody['text'] ?? '', 'Private dossier marker'));
}
$db->query("DELETE FROM shares WHERE kind = 'project' AND target_id = 'PEV' AND env = 'sam'");
foreach ([$dossier, $gzip($dossier)] as $req) {
    [$st] = $call('tok-zed', $req); $ok('dossier still requires membership', $st === 403);
}
[$st, $j] = $call('tok-owner', ['gz' => 'not-base64']);
$ok('malformed dossier envelope still refused', $st === 400 && ($j['error'] ?? '') === 'bad_gz');
[$st, $j] = $call('tok-owner', $gzip(['op' => 'batch', 'calls' => [$dossier]]));
$ok('gzip batch still refused', $st === 400 && ($j['error'] ?? '') === 'gz_ops_only');

require_once __DIR__ . '/../web/agent/batch-lib.php';
foreach ([2002, 1040, 1203] as $code) {
    $total = 0;
    for ($i = 1; $i <= 6; $i++) {
        $delay = co_db_retry_delay($i, $total, $code, 'refused', 0);
        $total += $delay;
    }
    $ok("retry $code total 2650 ms", $total === 2650 && co_db_retry_delay(7, $total, $code, 'refused') === null);
}
$ok('retry timeout excluded', co_db_retry_delay(1, 0, 2002, 'Connection timed out') === null);
$ok('retry other error excluded', co_db_retry_delay(1, 0, 1045, 'access denied') === null);
$ok('retry message fallback', co_db_retry_delay(1, 0, 0, 'Operation not permitted') === 100);
$ok('retry upper bound', co_db_retry_delay(6, 2500, 2002, '', 30) === null);
$ok('retry jitter bounds', co_db_retry_delay(1, 0, 2002, '', -30) === 70 && co_db_retry_delay(1, 0, 2002, '', 30) === 130);
$ok('singleton retained', co_db() === $db);
$cause = new mysqli_sql_exception('refused', 2002);
$wrapped = new CoDbConnectFailure('database connection unavailable', $cause->getCode(), $cause);
$ok('final connect error keeps code and cause', $wrapped->getCode() === 2002 && $wrapped->getPrevious() === $cause);
$calls = [['op' => 'events', 'chatId' => 'CHAT-EV-1'], ['op' => 'events', 'chatId' => 'CHAT-NOPE'],
    ['op' => 'events', 'chatId' => []], ['op' => 'job_get', 'jobId' => 'JOB-NOPE']];
[$status, $j] = $call('tok-owner', ['op' => 'batch', 'calls' => $calls]);
$ok('batch HTTP 200 and result order', $status === 200 && array_column($j['results'], 'status') === [200, 404, 400, 200]);
foreach ($calls as $i => $one) {
    [$st, $body] = $call('tok-owner', $one);
    $ok("same handler result $i", $j['results'][$i] === ['status' => $st, 'body' => $body]);
}
[$st, $j] = $call('tok-sam', ['op' => 'batch', 'calls' => [$calls[0], ['op' => 'projects', 'env' => 'owner'], ['op' => 'projects', 'env' => 'sam']]]);
$ok('batch keeps chat and environment access checks', array_column($j['results'], 'status') === [403, 403, 200]);
[$st, $j] = $call('tok-zed', ['op' => 'batch', 'calls' => [$calls[0]]]);
$ok('batch requires member', $st === 403);
[$st, $j] = $call('tok-owner', ['op' => 'batch', 'calls' => [['op' => 'batch'], ['op' => 'put'], ['op' => 'job_submit'], ['op' => 'events', 'gz' => 'x']]]);
$ok('host, write, nesting and gzip refused', array_column($j['results'], 'status') === [400, 400, 400, 400]);
foreach ([[], array_fill(0, 26, $calls[0]), 'bad'] as $bad) {
    [$st] = $call('tok-owner', ['op' => 'batch', 'calls' => $bad]); $ok('batch size/type validation', $st === 400);
}
$r = co_batch_run([['op' => 'x'], ['op' => 'x']], fn($op) => true, static function ($in) {
    static $n = 0;
    if (++$n === 1) throw new RuntimeException('test failure');
    co_json(200, ['n' => $n]);
});
$ok('exception isolated and capture reset', array_column($r['results'], 'status') === [500, 200] && !CoJsonResponse::$capture);

$dir = co_module_home('batch-test'); @mkdir("$dir/ui", 0700, true); @mkdir("$dir/device", 0700, true);
file_put_contents("$dir/ui/test.js", 'window.test = 1;');
file_put_contents("$dir/device/test.py", 'print(1)');
$man = ['id' => 'batch-test', 'version' => '1.0.0', 'ext' => '1'];
$reg = ['manifest' => $man, 'files' => ['ui/test.js' => hash_file('sha256', "$dir/ui/test.js"), 'device/test.py' => hash_file('sha256', "$dir/device/test.py")]];
$ok('asset install', co_module_install($db, $reg)['ok']);
co_module_set($db, 'batch-test', true, 'owner');
$get = static function (string $rel, string $etag = '') use ($port): array {
    $ctx = stream_context_create(['http' => ['ignore_errors' => true, 'header' => $etag !== '' ? "If-None-Match: $etag" : '']]);
    $body = file_get_contents("http://127.0.0.1:$port/module.php?m=batch-test&$rel", false, $ctx);
    $status = (int)explode(' ', $http_response_header[0])[1];
    $tag = '';
    foreach ($http_response_header as $h) if (str_starts_with($h, 'ETag: ')) $tag = substr($h, 6);
    return [$status, $body, $tag];
};
[$st, $body, $tag] = $get('f=ui/test.js'); $ok('cold asset 200', $st === 200 && $body === 'window.test = 1;');
$secret = co_agent_home() . '/co-agent/secrets/db.json';
rename($secret, "$secret.test-backup");
try {
    [$st] = $get('f=ui/test.js'); $ok('warm asset needs no DB config', $st === 200);
    [$st, $body] = $get('f=ui/test.js', $tag); $ok('UI 304 empty body', $st === 304 && $body === '');
    [$st, $body, $dtag] = $get('f=device/test.py'); $ok('device warm asset', $st === 200);
    [$st] = $get('f=device/test.py', $dtag); $ok('device 304', $st === 304);
    foreach (['ui/test.js' => $tag, 'device/test.py' => $dtag] as $file => $cachedTag) {
        $original = file_get_contents("$dir/$file");
        try {
            file_put_contents("$dir/$file", 'altered');
            [$st] = $get("f=$file", $cachedTag);
            $ok("altered $file with matching ETag is 404", $st === 404);
            unlink("$dir/$file");
            [$st] = $get("f=$file", $cachedTag);
            $ok("removed $file with matching ETag is 404", $st === 404);
        } finally { file_put_contents("$dir/$file", $original); }
    }
} finally { rename("$secret.test-backup", $secret); }
co_module_set($db, 'batch-test', false, 'owner');
[$st] = $get('f=ui/test.js', $tag); $ok('disable immediately 404 even with matching ETag', $st === 404);
co_module_set($db, 'batch-test', true, 'owner');
[$st] = $get('f=ui/test.js'); $ok('enable immediately visible', $st === 200);
$reg['manifest']['envs'] = ['owner']; co_module_install($db, $reg);
[$st] = $get('f=ui/test.js'); $ok('env change immediately denies old URL', $st === 404);
$key = co_module_file_key('batch-test', 'owner');
[$st] = $get("f=ui/test.js&k=$key"); $ok('scoped key still opens asset', $st === 200);
$path = co_push_state_dir() . '/module-assets.json';
$v = json_decode(file_get_contents($path), true); $v['time'] = time() - 31; file_put_contents($path, json_encode($v));
$count = 0; $load = static function () use (&$count): array { $count++; return ['modules' => [], 'origins' => []]; };
co_module_asset_snapshot($load); co_module_asset_snapshot($load); $ok('stale rebuild then cache hit', $count === 1);
file_put_contents($path, '{broken'); co_module_asset_snapshot($load); $ok('corrupt cache rebuild', $count === 2);
co_module_cache_invalidate(); co_module_asset_snapshot($load); $ok('explicit invalidation reloads', $count === 3);
$ok('ETag weak and list semantics', co_module_etag_matches('abc', '"other", W/"abc"'));

@mkdir("$dir/server", 0700, true);
file_put_contents("$dir/server/ops.php", <<<'PHP'
<?php
return ['user' => [
    'sample_read' => static fn($c, $in) => ['env' => $c['myEnv']],
    'sample_fail' => static function ($c, $in) { throw new RuntimeException('fixture failure'); },
    'sample_dual' => static fn($c, $in) => ['ok' => true],
    'put' => static fn($c, $in) => ['ok' => true],
]];
PHP);
$reg['standard'] = true;
$reg['files']['server/ops.php'] = hash_file('sha256', "$dir/server/ops.php");
$reg['manifest']['server'] = ['entry' => 'server/ops.php', 'ops' => ['user' => ['sample_read', 'sample_fail', 'sample_dual', 'put'], 'host' => ['sample_dual']],
    'batchReads' => ['sample_read', 'sample_fail', 'sample_dual', 'put']];
co_module_install($db, $reg); co_module_set($db, 'batch-test', true, 'owner');
[$st, $j] = $call('tok-owner', ['op' => 'batch', 'calls' => [['op' => 'sample_read'], ['op' => 'sample_fail'], ['op' => 'sample_read']]]);
$ok('real module exception isolated', array_column($j['results'], 'status') === [200, 500, 200]);
[$st, $j] = $call('tok-owner', ['op' => 'batch', 'calls' => [['op' => 'put'], ['op' => 'sample_dual']]]);
$ok('module cannot shadow core or module host ops', array_column($j['results'], 'status') === [400, 400]);
[$singleStatus, $singleBody] = $call('tok-sam', ['op' => 'sample_read']);
[$st, $j] = $call('tok-sam', ['op' => 'batch', 'calls' => [['op' => 'sample_read']]]);
$ok('module environment restriction identical', $j['results'][0] === ['status' => $singleStatus, 'body' => $singleBody]
    && ($singleBody['error'] ?? '') === 'not_your_app');
co_module_set($db, 'batch-test', false, 'owner');
[$st, $j] = $call('tok-owner', ['op' => 'batch', 'calls' => [['op' => 'sample_read']]]);
$ok('disabled module cannot batch', $j['results'][0]['status'] === 400);
co_module_remove($db, ['id' => 'batch-test']);
[$st] = $get("f=ui/test.js&k=$key"); $ok('remove immediately 404', $st === 404);
proc_terminate($srv);
echo $fail ? "FAILED: $fail\n" : "ALL OK\n";
exit($fail ? 1 : 0);
