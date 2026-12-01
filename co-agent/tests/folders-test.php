<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// 10e + 10f against a throwaway MariaDB (never production): the service folders schedule / watchers / system
// (desk-lib.php co_folder_get: a query to the data, rights of the owner, of a household member, of a restricted job and of a
// stranger) and the page every push opens (push-lib.php co_push_url_for / co_push_chat_url). Driver:
// python co-agent/tests/actions-test.py --test folders-test.php (seeds owner, sam, alex)
declare(strict_types=1);
require __DIR__ . '/../web/agent/modules-lib.php';
require __DIR__ . '/../web/agent/share-lib.php';
require __DIR__ . '/../web/agent/objstore-lib.php';
require __DIR__ . '/../web/agent/dossier-lib.php';
require __DIR__ . '/../web/agent/desk-lib.php';
require __DIR__ . '/../web/agent/watchers-lib.php';

$db = co_db();
$fail = 0;
$ok = static function (string $name, bool $cond) use (&$fail): void {
    if (!$cond) $fail++;
    echo ($cond ? 'ok   ' : 'FAIL ') . $name . "\n";
};
$nf = static function (callable $f): bool {
    try { $f(); return false; } catch (Throwable $e) { return $e instanceof CoObjNotFound; }
};
$q = static fn(string $sql, array $p = []): array => co_obj_q($db, $sql, $p);

$owner = ['myEnv' => 'owner', 'admin' => true];
$sam = ['myEnv' => 'sam', 'admin' => false];
$zed = ['myEnv' => 'zed', 'admin' => false];
$get = static fn(array $acc, string $id): array => co_folder_get($db, $acc, ['id' => $id]);
$row = static fn(array $items, string $id): ?array => array_values(array_filter($items, static fn(array $r): bool => $r['id'] === $id))[0] ?? null;

// ---- a module with a schedule and a daemon ----
$id = 'folderstest';
$dst = co_module_home($id);
co_module_rmtree($dst);
@mkdir("$dst/server", 0700, true);
file_put_contents("$dst/server/ops.php", '<?php return ["user" => [], "push" => [], "host" => []];');
$man = ['schema' => 1, 'id' => $id, 'version' => '0.1.0', 'title' => 'Folders test', 'ext' => '>=1 <2', 'scope' => 'environment',
    'permissions' => [], 'personal' => ['default' => 'auto'], 'server' => ['entry' => 'server/ops.php', 'ops' => ['user' => [], 'push' => [], 'host' => []]],
    'provides' => ['services' => [
        ['id' => 'sweep', 'kind' => 'schedule', 'cron' => '20 * * * *', 'tool' => 'x', 'run' => 'index', 'windowsTask' => '\\AIWorkbench\\Sweep'],
        ['id' => 'hub', 'kind' => 'daemon', 'tool' => 'x', 'run' => 'serve'],
        ['id' => 'index', 'kind' => 'schedule', 'every' => 'PT1H', 'tool' => 'x', 'run' => 'index'],
    ], 'watchers' => [['id' => 'sweeper', 'title' => 'Sweeper', 'service' => 'sweep']]],
    'defaults' => ['enabled' => false], 'dataPolicy' => ['onDisable' => 'keep', 'onRemove' => 'keep', 'migrations' => 'additive']];
$r = co_module_install($db, ['manifest' => $man, 'files' => ['server/ops.php' => hash_file('sha256', "$dst/server/ops.php")], 'standard' => true]);
$ok('test module installs', $r['ok'] ?? false);

// ---- cards and counters ----
foreach (['schedule', 'watchers', 'system'] as $f) $ok("card of folder $f", co_obj_get($db, $owner, "aiwb://owner/co/folder/$f")['kind'] === 'folder');
$ok('a folder of another environment: not found', $nf(fn() => co_obj_get($db, $owner, 'aiwb://sam/co/folder/schedule')));
$cnt = $get($owner, '*')['counts'];
$ok('counters: only the site tasks while the module is off', $cnt['schedule'] === count(CO_FOLDER_SITE_TASKS) && $cnt['watchers'] === count(CO_WATCHERS_CORE) && $cnt['system'] === 0);   // the core watcher of the cataloguer (SPEC §3.4b п. 6.1) is the owner's own

// ---- schedule and watchers: query to the data ----
$s = $get($owner, 'schedule');
$ok('schedule: site tasks with their last run', $row($s['items'], 'site/drive-sync') !== null && array_key_exists('last', $row($s['items'], 'site/db-backup')) && $s['count'] === count($s['items']));
$q("REPLACE INTO meta (k, v) VALUES ('drive_sync_ok', '2026-11-30T05:06:07Z'), ('db_backup_day', '2026-11-29')");
$s = $get($owner, 'schedule');
$ok('schedule: last run read from meta, not a copy', $row($s['items'], 'site/drive-sync')['last'] === '2026-11-30T05:06:07Z' && $row($s['items'], 'site/db-backup')['last'] === '2026-11-29T00:00:00Z');
co_module_set($db, $id, true, 'owner');
co_modules($db, true);
$s = $get($owner, 'schedule');
$sv = $row($s['items'], "$id/sweep");
$ok('schedule: a module service with cron and its Windows task', $sv !== null && $sv['cron'] === '20 * * * *' && $sv['windowsTask'] === '\\AIWorkbench\\Sweep' && $sv['module'] === $id);
$ok('schedule: a daemon is not a schedule', $row($s['items'], "$id/hub") === null);
$w = $get($owner, 'watchers');
$ok('watchers: only the watcher, no scheduled job or daemon', ($row($w['items'], "$id/sweeper")['mark'] ?? '') === 'watcher' && $row($w['items'], "$id/hub") === null
    && $row($w['items'], "$id/index") === null && $row($w['items'], "$id/sweep") === null && $w['hint'] !== '');
$ok('schedule: the service a watcher stands for is marked, the others are not', ($sv['watcher'] ?? false) === true && !isset($row($s['items'], "$id/index")['watcher']));
$ok('counter follows the data', $get($owner, '*')['counts']['schedule'] === count(CO_FOLDER_SITE_TASKS) + 2 && $get($owner, '*')['counts']['watchers'] === 1 + count(CO_WATCHERS_CORE));
co_module_set($db, $id, false, 'owner');
co_modules($db, true);
$ok('a module that is off leaves the folder', $row($get($owner, 'schedule')['items'], "$id/sweep") === null && $get($owner, '*')['counts']['watchers'] === count(CO_WATCHERS_CORE));

// ---- system: rights by level ----
$so = $get($owner, 'system')['items'];
$ss = $get($sam, 'system')['items'];
$ok('system: the owner sees the general context, a member does not', $row($so, 'context') !== null && $row($ss, 'context') === null);
$ok('instincts: view for all, edit for the owner only', $row($so, 'instincts')['canEdit'] === true && $row($ss, 'instincts')['canEdit'] === false && $row($ss, 'instincts') !== null);
$ok('reflexes, corrections, dossier: the person edits their own', $row($ss, 'reflexes')['canEdit'] === true && $row($ss, 'corrections')['canEdit'] === true && $row($ss, 'dossier')['canEdit'] === true);
$ok('rules of the modules: the owner edits, a member only reads', $row($so, 'module-rules')['canEdit'] === true && $row($ss, 'module-rules')['canEdit'] === false);
$q("DELETE FROM kv WHERE scope IN ('env/owner', 'env/sam') AND name = 'profile'");
$q("INSERT INTO kv (scope, name, data, sha, updated_utc) VALUES ('env/sam', 'profile', ?, 's', UTC_TIMESTAMP(3))", [json_encode(['text' => 'Секрет-не-секрет: коротко'], JSON_UNESCAPED_UNICODE)]);
$ok('reflexes: each person sees their own length, never another one\'s', $row($get($sam, 'system')['items'], 'reflexes')['count'] === 25 && $row($get($owner, 'system')['items'], 'reflexes')['count'] === 0);
$ok('system: counts, never texts', !str_contains(json_encode($get($sam, 'system')), 'Секрет'));
$q("INSERT INTO memory_candidates (project_id, chat_id, msg_seq, tag, text, norm_sha, day, status, created_utc, kind, target_env) VALUES ('P-F', 'CHAT-F', 1, 'env', 'rule', ?, CURDATE(), 'pending', UTC_TIMESTAMP(3), 'rule', 'sam')", [sha1('folders-test')]);
$ok('corrections waiting: the counter of the folder, for their person only', $get($sam, 'system')['count'] === 1 && $get($owner, 'system')['count'] === 0 && $get($sam, '*')['counts']['system'] === 1);
$q("DELETE FROM memory_candidates WHERE project_id = 'P-F'");

// ---- who is refused ----
$ok('a restricted job: nothing', $nf(fn() => co_folder_get($db, $owner + ['scopeChat' => 'CHAT-1'], ['id' => 'schedule'])) && $nf(fn() => co_folder_get($db, $owner + ['scopeChat' => 'CHAT-1'], ['id' => '*'])));
$ok('a stranger (no member of this installation): nothing', $nf(fn() => co_folder_get($db, $zed, ['id' => 'system'])));
$ok('an unknown folder, no id, an id that is no string: nothing', $nf(fn() => $get($owner, 'nope')) && $nf(fn() => co_folder_get($db, $owner, [])) && $nf(fn() => co_folder_get($db, $owner, ['id' => ['x']])));
$ok('the card of a restricted job: nothing', $nf(fn() => co_obj_get($db, $owner + ['scopeChat' => 'CHAT-1'], 'aiwb://owner/co/folder/system')));

// ---- 10f: the page every push opens ----
$mod = static fn(string $t, string $e): ?array => $t === 'm-brief' ? ['m', 'mail'] : ($t === 'module-n' ? ['n', 'board'] : ($t === 'm-quiet' ? ['m', null] : null));
$u = static fn(string $url, string $tag, string $env = 'owner'): string => co_push_url_for($env, $url, $tag, $mod);
$ok('a sender that gave a page keeps it', $u('/e/owner/p/P/c/CHAT-1', 'CHAT-1') === '/e/owner/p/P/c/CHAT-1' && $u('/e/owner/inbox#act-5', 'action-5') === '/e/owner/inbox#act-5'
    && $u('/e/owner?family=1', 'family-X') === '/e/owner?family=1' && $u('/x/mod/page?a=1', 'module-x') === '/x/mod/page?a=1');
$ok('Bridge, backups, failing jobs, devices: the System page', $u('/', 'bridge-down') === '/e/owner/settings?open=system' && $u('/', 'bridge-auth') === '/e/owner/settings?open=system'
    && $u('/', 'bridge-supervisor') === '/e/owner/settings?open=system' && $u('/', 'gateway-signin') === '/e/owner/settings?open=system' && $u('', 'db-backup') === '/e/owner/settings?open=system'
    && $u('/', 'jobs-failed') === '/e/owner/settings?open=system' && $u('/', 'device-offline-ab12') === '/e/owner/settings?open=system');
$ok('a stuck schedule: the Schedule folder; a watcher: the Watchers folder', $u('/', 'schedule-stuck-p1:s1') === '/e/owner/folder/schedule' && $u('/', 'ha-watchdog') === '/e/owner/folder/watchers');
$ok('a module: its app page, else Settings; a tag of nobody stays "/"', $u('/', 'm-brief') === '/e/owner/m/m/mail' && $u('/', 'module-n') === '/e/owner/m/n/board'
    && $u('/', 'm-quiet') === '/e/owner/settings' && $u('/', 'module-ghost') === '/');
// the real lookup: the tag is the id of a module, or starts with it
co_module_set($db, $id, true, 'owner');
co_modules($db, true);
$ok('co_push_tag_module: by id, by prefix, off or unknown: none', co_push_tag_module($id, 'owner') === [$id, null] && co_push_tag_module("$id-briefing", 'owner') === [$id, null] && co_push_tag_module("module-$id", 'owner') === [$id, null]
    && co_push_tag_module('nothing-here', 'owner') === null && co_push_tag_module('', 'owner') === null);
co_module_person_set($db, $id, 'sam', 'off', 'sam');
co_modules($db, true);
$ok('co_push_tag_module: off for this person only', co_push_tag_module($id, 'sam') === null && co_push_tag_module($id, 'owner') === [$id, null]);
co_module_set($db, $id, false, 'owner');
co_modules($db, true);
$ok('co_push_tag_module: a module that is off', co_push_tag_module($id, 'owner') === null);
$ok('environment of a person with a space or slash is encoded', $u('/', 'bridge-down', 'a b/c') === '/e/a%20b%2Fc/settings?open=system');
$ok('no environment, all environments, a test push, an unknown tag: "/"', $u('/', 'bridge-down', '') === '/' && $u('/', 'bridge-down', '*') === '/' && $u('/', 'co-test') === '/' && $u('/', 'whatever') === '/');
$ok('a chat page, never "/p//c/"', co_push_chat_url('owner', 'P1', 'CHAT-1') === '/e/owner/p/P1/c/CHAT-1' && co_push_chat_url('owner', '', 'CHAT-1') === '/e/owner' && co_push_chat_url('owner', 'P1', '') === '/e/owner');
// through the sender: co_push_notify puts the page into the payload
$got = null;
co_push_notify('owner', 'T', 'b', '/', 'schedule-stuck-x', static function (callable $filter, array $payload) use (&$got): array { $got = $payload; return ['sent' => 0]; });
$ok('co_push_notify: Bridge\'s "/" becomes the page of its tag', ($got['url'] ?? '') === '/e/owner/folder/schedule');
co_push_notify('owner', 'T', 'b', '//evil.example', 'bridge-down', static function (callable $filter, array $payload) use (&$got): array { $got = $payload; return ['sent' => 0]; });
$ok('co_push_notify: an address of another origin is dropped, then by tag', ($got['url'] ?? '') === '/e/owner/settings?open=system');
co_push_notify('owner', 'T', 'b', '/e/owner/p/P/c/CHAT-9', 'CHAT-9', static function (callable $filter, array $payload) use (&$got): array { $got = $payload; return ['sent' => 0]; });
$ok('co_push_notify: a chat page stays', ($got['url'] ?? '') === '/e/owner/p/P/c/CHAT-9');

co_module_rmtree($dst);
echo $fail ? "FAILED: $fail\n" : "ALL OK\n";
exit($fail ? 1 : 0);
