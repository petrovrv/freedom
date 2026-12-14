<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// applink-lib.php (Freedom F17a.3, SPEC §3.6c п. 5) against a throwaway MariaDB (never production): an app is an end of links
// (level 4 for its own environment only), the project hint of a ui.page, the link a module proposes to the project of the
// environment with that name (once; a refusal and a removal are kept), the person's own link of type co.app-for, confirming
// and refusing it, what another environment, a restricted job and a module switched off see. Driver:
// python co-agent/tests/actions-test.py --test applink-test.php (seeds owner, sam, alex)
declare(strict_types=1);
require __DIR__ . '/../web/agent/modules-lib.php';
require __DIR__ . '/../web/agent/share-lib.php';
require __DIR__ . '/../web/agent/objstore-lib.php';
require __DIR__ . '/../web/agent/desk-lib.php';
require __DIR__ . '/../web/agent/applink-lib.php';

$db = co_db();
$fail = 0;
$ok = static function (string $name, bool $cond) use (&$fail): void {
    if (!$cond) $fail++;
    echo ($cond ? 'ok   ' : 'FAIL ') . $name . "\n";
};
$raises = static function (callable $f, string $cls): bool {
    try { $f(); return false; } catch (Throwable $e) { return $e instanceof $cls; }
};
$q = static fn(string $sql, array $p = []): array => co_obj_q($db, $sql, $p);

$owner = ['myEnv' => 'owner', 'admin' => true];
$sam = ['myEnv' => 'sam', 'admin' => false];
$alex = ['myEnv' => 'alex', 'admin' => false];

$q("INSERT INTO projects (project_id, env, title, archived, created_utc, data, sha, synced_utc) VALUES
    ('P-home', 'owner', 'Умный  дом', 0, '2026-11-01 10:00:00', '{}', 'x', UTC_TIMESTAMP(3)),
    ('P-other', 'owner', 'Garden', 0, '2026-11-02 10:00:00', '{}', 'x', UTC_TIMESTAMP(3)),
    ('P-old', 'owner', 'Calendar', 1, '2026-11-03 10:00:00', '{}', 'x', UTC_TIMESTAMP(3)),
    ('P-sam', 'sam', 'Smart home', 0, '2026-11-04 10:00:00', '{}', 'x', UTC_TIMESTAMP(3))");
$q("INSERT INTO chats (chat_id, project_id, title, created_utc, data, sha, synced_utc) VALUES
    ('CHAT-H', 'P-home', 'Lights', '2026-11-05 10:00:00', '{}', 'x', UTC_TIMESTAMP(3))");

// the module smart-home as it is in the tree (page "home", the hint «Умный дом», the link type smart-home.app-for)
$mdir = realpath(__DIR__ . '/../modules/smart-home');
$dst = co_module_home('smart-home');
co_module_rmtree($dst);
$files = [];
foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($mdir, FilesystemIterator::SKIP_DOTS)) as $f) {
    $rel = str_replace('\\', '/', substr($f->getPathname(), strlen($mdir) + 1));
    @mkdir(dirname("$dst/$rel"), 0700, true);
    copy($f->getPathname(), "$dst/$rel");
    if ($rel !== 'module.json' && $rel !== 'README.md') $files[$rel] = hash_file('sha256', "$dst/$rel");
}
$ok('module installs', co_module_install($db, ['manifest' => json_decode((string)file_get_contents("$mdir/module.json"), true), 'files' => $files, 'standard' => true])['ok']);
co_modules($db, true);
$app = 'aiwb://owner/smart-home/app/home';
$samApp = 'aiwb://sam/smart-home/app/home';
$prj = 'aiwb://owner/co/project/P-home';
$links = static fn(array $acc, string $addr, string $dir = 'both'): array => co_obj_links($db, $acc, $addr, $dir)['links'];

// ---- the hint in the manifest ----
$m = co_modules($db)['smart-home'];
$page = array_values(array_filter(co_module_ui($m), static fn(array $u): bool => $u['slot'] === 'ui.page'))[0];
$ok('ui.page project hint: names in every language and the match list', ($page['project']['fn']['ru'] ?? '') === 'Умный дом' && ($page['project']['fn']['en'] ?? '') === 'Smart home'
    && in_array('Smart home', $page['project']['match'], true));
$ok('the module declares its link type', isset(co_module_object_types($m)['linkTypes']['smart-home.app-for']) && co_module_object_types($m)['linkTypes']['smart-home.app-for']['base'] === 'related');
$ok('a hint that is no object, or without en: none', co_module_project_hint('x') === null && co_module_project_hint(['fn' => ['ru' => 'Дом']]) === null
    && co_module_project_hint(['fn' => ['en' => 'Home'], 'match' => 'x']) === ['fn' => ['en' => 'Home'], 'match' => []]);
$ok('names are compared in lower case with one space between words', co_applink_norm("  Умный \n ДОМ ") === 'умный дом');

// ---- nothing before the module is on ----
$ok('module off: nothing is proposed', co_applink_sync($db, $owner)['proposed'] === 0);
$ok('module off: the app is no object', $raises(fn() => co_obj_get($db, $owner, $app), CoObjNotFound::class)
    && $raises(fn() => co_obj_link_put($db, $owner, ['from' => $app, 'to' => $prj, 'type' => 'co.app-for', 'base' => 'related']), CoObjNotFound::class));
co_module_set($db, 'smart-home', true, 'owner');
co_modules($db, true);

// ---- the proposal ----
$ok('the app is an end of links: its card at level 4, nothing for another environment or a restricted job',
    co_obj_get($db, $owner, $app)['fn'] === 'Дом' && $raises(fn() => co_obj_get($db, $sam, $app), CoObjNotFound::class)
    && co_obj_level($db, $owner + ['scopeChat' => 'CHAT-H'], co_obj_resolve($db, $app)) === CO_OBJ_NONE && co_obj_level($db, $sam, co_obj_resolve($db, $app)) === CO_OBJ_NONE);
$r = co_applink_sync($db, $owner);
$ok('owner: one link proposed (not to the archived project, not to the other)', $r['proposed'] === 1);
$l = $links($owner, $prj);
$ok('the project sees it: type, base, by the module, proposed, the app as the other end',
    count($l) === 1 && $l[0]['type'] === 'smart-home.app-for' && $l[0]['base'] === 'related' && $l[0]['by'] === 'module:smart-home' && $l[0]['state'] === 'proposed'
    && $l[0]['dir'] === 'in' && $l[0]['other']['addr'] === $app && $l[0]['other']['kind'] === 'app' && $l[0]['other']['level'] === 4 && $l[0]['from'] === $app && $l[0]['to'] === $prj);
$ok('the app sees it from its side, out', count($links($owner, $app, 'out')) === 1 && $links($owner, $app, 'out')[0]['other']['fn'] === 'Умный  дом'
    && $links($owner, $app, 'in') === []);
$ok('again: nothing new', co_applink_sync($db, $owner)['proposed'] === 0 && count($links($owner, $prj)) === 1);
// F17a: a proposal starts at 0.5 like the secretary's; search finds the app on the server as get/about do
$w = static fn(): float => (float)$q("SELECT w FROM links WHERE type = 'smart-home.app-for' AND from_hash = ?", [hash('sha256', $app)])[0]['w'];
$ok('a proposed app-for starts at 0.5 with w_utc set', abs($w() - 0.55) < 1e-9 && $q("SELECT w_utc FROM links WHERE type = 'smart-home.app-for' AND from_hash = ?", [hash('sha256', $app)])[0]['w_utc'] !== null);
$job = ['myEnv' => 'owner', 'admin' => false, 'scopeChat' => null];
$s = co_obj_search($db, $job, $app, 1, 50);
$ok('search of the app: the same card as get, its links, keeper co (not home/null)', $s['card'] !== null && $s['card']['fn'] === co_obj_get($db, $job, $app)['fn']
    && count($s['links']) === 1 && $s['x']['keeper'] === 'co' && $s['x']['module'] === 'smart-home');
$ok('search of the app: another environment and a restricted job get no card (as before)', co_obj_search($db, ['myEnv' => 'sam', 'admin' => false, 'scopeChat' => null], $app)['card'] === null
    && co_obj_search($db, array_merge($job, ['scopeChat' => 'CHAT-H']), $app)['card'] === null);
co_obj_link_use($db, $owner, $app, $prj);
$ok('the first click strengthens stability', (float)$q("SELECT stability FROM links WHERE type='smart-home.app-for' AND from_hash=?", [hash('sha256',$app)])[0]['stability'] > 7);
$q("UPDATE links SET w_utc = UTC_TIMESTAMP(3) - INTERVAL 400 DAY WHERE type = 'smart-home.app-for' AND from_hash = ?", [hash('sha256', $app)]);
co_obj_links_fade($db);
$ok('and an unused one fades', $w() < 1.0 && $w() >= 0.0);
// the schema file is re-run on every deploy: the fill of old proposed links touches only those without a weight date
preg_match('/^UPDATE links SET w = 0\.5, w_utc = [^;]+;/m', (string)file_get_contents(__DIR__ . '/../db/schema.sql'), $mm);
$ok('schema 30 fills old proposed links', isset($mm[0]));
$q("UPDATE links SET w = 1, w_utc = NULL WHERE type = 'smart-home.app-for' AND from_hash = ?", [hash('sha256', $app)]);
$q($mm[0]);
$ok('migration: an old proposed link (w 1, no date) becomes 0.5', abs($w() - 0.5) < 1e-9);
$q("UPDATE links SET w = 0.8 WHERE type = 'smart-home.app-for' AND from_hash = ?", [hash('sha256', $app)]);
$q($mm[0]);
$ok('migration run again: a risen weight stays', abs($w() - 0.8) < 1e-9);
$q("UPDATE links SET w = 0.5 WHERE type = 'smart-home.app-for' AND from_hash = ?", [hash('sha256', $app)]);
// push.php bootstrap (its own require lines), not only the function: the tag of a module opens its app
$src = (string)file_get_contents(__DIR__ . '/../web/agent/push.php');
preg_match_all("/^require_once __DIR__ \. '\/([a-z-]+\.php)';/m", $src, $req);
$tmp = tempnam(sys_get_temp_dir(), 'pushboot');
file_put_contents($tmp, "<?php\nforeach (" . var_export($req[1], true) . ' as $f) require_once ' . var_export(realpath(__DIR__ . '/../web/agent'), true) . " . '/' . \$f;\n"
    . "echo json_encode(co_push_tag_module('smart-home-briefing', 'owner'));\n");
$out = [];
$ini = ['extension_dir=' . ini_get('extension_dir'), 'extension=mysqli', 'extension=mbstring', 'extension=openssl', 'mysqli.default_port=' . ini_get('mysqli.default_port')];
exec(escapeshellarg(PHP_BINARY) . ' ' . implode(' ', array_map(static fn(string $d): string => '-d ' . escapeshellarg($d), $ini)) . ' ' . escapeshellarg($tmp) . ' 2>&1', $out);
unlink($tmp);
$ok('push.php bootstrap: a tag of a module resolves to its app page', json_decode(implode('', $out), true) === ['smart-home', 'home']);
co_obj_set_secret($db, $sam, 'aiwb://sam/co/project/P-sam', true);
$ok('sam has his own project of that name (a secret one: still his own): his own proposal, not owner\'s', co_applink_sync($db, $sam)['proposed'] === 1 && count($links($sam, 'aiwb://sam/co/project/P-sam')) === 1
    && $links($sam, 'aiwb://sam/co/project/P-sam')[0]['other']['addr'] === $samApp && count($links($owner, $prj)) === 1);
$ok('another environment sees nothing of the link: the project is level 0, the app too', $raises(fn() => co_obj_links($db, $alex, $prj), CoObjNotFound::class)
    && $raises(fn() => co_obj_links($db, $alex, $app), CoObjNotFound::class));

// ---- the person answers ----
$id = $l[0]['id'];
$ok('a restricted job cannot confirm it', $raises(fn() => co_obj_link_change($db, $owner + ['scopeChat' => 'CHAT-H'], $id, 'confirmed', null), CoObjNotFound::class));
$ok('another environment cannot confirm it', $raises(fn() => co_obj_link_change($db, $alex, $id, 'confirmed', null), CoObjNotFound::class)
    && $raises(fn() => co_obj_link_change($db, $sam, $id, 'rejected', null), CoObjNotFound::class));
$r = co_obj_link_change($db, $owner, $id, 'confirmed', null);
$ok('the person confirms: state confirmed, by stays the module', $r['link']['state'] === 'confirmed' && $r['link']['by'] === 'module:smart-home' && $links($owner, $app)[0]['state'] === 'confirmed');
$r = co_obj_link_change($db, $owner, $id, 'rejected', (int)$r['link']['rev']);
$ok('and refuses it: rejected (the no is kept)', $r['link']['state'] === 'rejected' && $links($owner, $prj)[0]['state'] === 'rejected');
$ok('a refused link is not proposed again', co_applink_sync($db, $owner)['proposed'] === 0 && $links($owner, $prj)[0]['state'] === 'rejected');

// ---- the person's own link ----
$gardenApp = 'aiwb://owner/co/project/P-other';
$p = co_obj_link_put($db, $owner, ['from' => $app, 'to' => $gardenApp, 'type' => 'co.app-for', 'base' => 'related']);
$ok('the person links the app to a project: confirmed, by the person, base related', $p['result'] === 'inserted' && $p['link']['state'] === 'confirmed' && $p['link']['by'] === 'person:owner'
    && $p['link']['type'] === 'co.app-for' && $p['link']['from'] === $app && $p['link']['to'] === $gardenApp);
$ok('the same again: same', co_obj_link_put($db, $owner, ['from' => $app, 'to' => $gardenApp, 'type' => 'co.app-for', 'base' => 'related'])['result'] === 'same');
$chat = 'aiwb://owner/co/chat/CHAT-H';
$ok('or to a chat', co_obj_link_put($db, $owner, ['from' => $app, 'to' => $chat, 'type' => 'co.app-for', 'base' => 'related'])['link']['to'] === $chat && count($links($owner, $chat)) === 1);
$ok('both ends are needed in full: another environment\'s app, an app of a module that is not there, a project of another environment',
    $raises(fn() => co_obj_link_put($db, $sam, ['from' => $app, 'to' => 'aiwb://sam/co/project/P-sam', 'type' => 'co.app-for']), CoObjNotFound::class)
    && $raises(fn() => co_obj_link_put($db, $owner, ['from' => 'aiwb://owner/nope/app/x', 'to' => $prj, 'type' => 'co.app-for']), CoObjNotFound::class)
    && $raises(fn() => co_obj_link_put($db, $owner, ['from' => $app, 'to' => 'aiwb://sam/co/project/P-sam', 'type' => 'co.app-for']), CoObjNotFound::class));
$ok('an app is not a "to" of an app link to itself', $raises(fn() => co_obj_link_put($db, $owner, ['from' => $app, 'to' => $app, 'type' => 'co.app-for']), InvalidArgumentException::class));
$ok('the person removes their link: not listed any more, and a sync does not bring anything back', co_obj_link_change($db, $owner, $p['link']['id'], 'delete', null)['link']['deleted'] === true
    && count($links($owner, $gardenApp)) === 0 && co_applink_sync($db, $owner)['proposed'] === 0);
$ok('a restricted job: no links of the app, no sync', $raises(fn() => co_obj_links($db, $owner + ['scopeChat' => 'CHAT-H'], $app), CoObjNotFound::class)
    && co_applink_sync($db, $owner + ['scopeChat' => 'CHAT-H'])['proposed'] === 0);
$ok('obj_about of the app: its card and its links', ($a = co_obj_about($db, $owner, $app))['card']['kind'] === 'app' && $a['card']['level'] === 4 && count($a['links']) >= 2);

// ---- what the reader may do with a link (the screen of links shows buttons only by these) ----
$own = array_values(array_filter($links($owner, $chat), static fn(array $x): bool => $x['type'] === 'co.app-for'))[0];
$prop = $links($sam, 'aiwb://sam/co/project/P-sam')[0];
$ok('flags: the writer of the app end may decide, only the one who set a link may delete it', $own['mayDecide'] === true && $own['mayDelete'] === true
    && $prop['mayDecide'] === true && $prop['mayDelete'] === false);

// ---- a pair that the person linked themselves is not proposed again; other environments' projects are not matched ----
$q("INSERT INTO projects (project_id, env, title, archived, created_utc, data, sha, synced_utc) VALUES
    ('P-alex', 'alex', 'smart home', 0, '2026-11-06 10:00:00', '{}', 'x', UTC_TIMESTAMP(3))");
share_set($db, 'project', 'P-home', 'alex', 'viewer', 'test');
$alexApp = 'aiwb://alex/smart-home/app/home';
$alexPrj = 'aiwb://alex/co/project/P-alex';
$ok('own link first (co.app-for): the proposal of the module for the same pair does not come, nor one for the shared project of another environment',
    co_obj_link_put($db, $alex, ['from' => $alexApp, 'to' => $alexPrj, 'type' => 'co.app-for', 'base' => 'related'])['result'] === 'inserted'
    && co_applink_sync($db, $alex)['proposed'] === 0 && count($links($alex, $alexApp, 'out')) === 1);
co_obj_link_change($db, $alex, $links($alex, $alexApp, 'out')[0]['id'], 'delete', null);
$ok('and not after the person removed it', co_applink_sync($db, $alex)['proposed'] === 0 && count($links($alex, $alexApp, 'out')) === 0);
$ok('not a member: nothing', co_applink_sync($db, ['myEnv' => 'zed', 'admin' => false])['proposed'] === 0);

// ---- the module switched off: the link stays in the database but nobody sees it ----
co_module_set($db, 'smart-home', false, 'owner');
co_modules($db, true);
$ok('module off again: no link on the project (the app end is level 0 for its own person too)', array_filter($links($owner, $prj), static fn(array $x): bool => $x['type'] === 'smart-home.app-for') === []
    && $raises(fn() => co_obj_get($db, $owner, $app), CoObjNotFound::class));

echo $fail ? "FAILED: $fail\n" : "ALL OK\n";
exit($fail ? 1 : 0);
