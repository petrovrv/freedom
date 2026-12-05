<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// desk-lib.php (Freedom F17a.1, SPEC §3.6c) against a throwaway MariaDB (never production): the cards of apps, Settings
// tiles and service folders (level 4 for the person's own environment only, everything else the same not_found as a
// missing address) and the desk ops (kv env/<env> desk): get, put with the expected revision (409 and the stored copy),
// limits, the order per device class, pins only of what the person reads in full, the desk of one environment never seen
// from another. Driver: python co-agent/tests/actions-test.py --test desk-test.php (seeds owner, sam, alex)
declare(strict_types=1);
require __DIR__ . '/../web/agent/modules-lib.php';
require __DIR__ . '/../web/agent/share-lib.php';
require __DIR__ . '/../web/agent/objstore-lib.php';
require __DIR__ . '/../web/agent/desk-lib.php';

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
$zed = ['myEnv' => 'zed', 'admin' => false];
$nf = static fn(array $acc, string $a): bool => $raises(fn() => co_obj_get($db, $acc, $a), CoObjNotFound::class);

$q("INSERT INTO projects (project_id, env, title, data, sha, synced_utc) VALUES
    ('P-own', 'owner', 'Mine', '{}', 'x', UTC_TIMESTAMP(3)), ('P-sam', 'sam', 'Sams', '{}', 'x', UTC_TIMESTAMP(3))");
$q("INSERT INTO chats (chat_id, project_id, title, created_utc, data, sha, synced_utc) VALUES
    ('CHAT-1', 'P-own', 'First', '2026-11-01 10:00:00', '{}', 'x', UTC_TIMESTAMP(3)),
    ('CHAT-S', 'P-sam', 'Sams chat', '2026-11-04 10:00:00', '{}', 'x', UTC_TIMESTAMP(3))");

// a module with an app (chat-import: page "import", Import, 📥), switched on for everybody
$mdir = realpath(__DIR__ . '/../modules/chat-import');
$dst = co_module_home('chat-import');
co_module_rmtree($dst);
$files = [];
foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($mdir, FilesystemIterator::SKIP_DOTS)) as $f) {
    $rel = str_replace('\\', '/', substr($f->getPathname(), strlen($mdir) + 1));
    @mkdir(dirname("$dst/$rel"), 0700, true);
    copy($f->getPathname(), "$dst/$rel");
    if ($rel !== 'module.json' && $rel !== 'README.md') $files[$rel] = hash_file('sha256', "$dst/$rel");
}
$ok('module installs', co_module_install($db, ['manifest' => json_decode((string)file_get_contents("$mdir/module.json"), true), 'files' => $files, 'standard' => true])['ok']);

// ---- cards of apps, tiles and folders ----
$app = static fn(string $env, string $mod, string $id): string => "aiwb://$env/$mod/app/$id";
$c = co_obj_get($db, $owner, $app('owner', 'co', 'explorer'));
$ok('core app: card at level 4, label, icon, module', $c['kind'] === 'app' && $c['level'] === 4 && $c['status'] === 'live'
    && $c['fn'] === 'Explorer' && $c['photo'] === '🗂' && $c['prodid'] === 'co');
$ok('family and settings apps', co_obj_get($db, $sam, $app('sam', 'co', 'family'))['fn'] === 'Family' && co_obj_get($db, $sam, $app('sam', 'co', 'settings'))['photo'] === '⚙️');
$ok('Settings tile', co_obj_get($db, $owner, 'aiwb://owner/co/setting/system')['kind'] === 'setting' && co_obj_get($db, $owner, 'aiwb://owner/co/setting/modules')['fn'] === 'Modules');
$ok('service folder waiting', ($f = co_obj_get($db, $owner, 'aiwb://owner/co/folder/waiting'))['kind'] === 'folder' && $f['fn'] === 'Waiting for you');
$ok('F15.4: folders recent and incoming (Inbox) have a card, so they can be pinned', ($f = co_obj_get($db, $owner, 'aiwb://owner/co/folder/recent'))['kind'] === 'folder' && $f['fn'] === 'Recent' && ($f = co_obj_get($db, $owner, 'aiwb://owner/co/folder/incoming'))['kind'] === 'folder' && $f['fn'] === 'Inbox');
$ok('address normalized in the card', co_obj_get($db, $owner, 'AIWB://owner/co/app/%65xplorer')['addr'] === $app('owner', 'co', 'explorer'));
$ok('module app is not there while the module is off', $nf($owner, $app('owner', 'chat-import', 'import')));
co_module_set($db, 'chat-import', true, 'owner');
co_modules($db, true);
$c = co_obj_get($db, $owner, $app('owner', 'chat-import', 'import'));
$ok('module app: label, icon and module from its manifest', $c['fn'] === 'Import' && $c['photo'] === '📥' && $c['prodid'] === 'chat-import' && $c['level'] === 4);
$ok('a page that is no app / no such page: not found', $nf($owner, $app('owner', 'chat-import', 'nope')) && $nf($owner, 'aiwb://owner/chat-import/setting/import'));
$ok('unknown core app, tile and folder: not found', $nf($owner, $app('owner', 'co', 'nope')) && $nf($owner, 'aiwb://owner/co/setting/nope') && $nf($owner, 'aiwb://owner/co/folder/nope'));
// F17a.6 (SPEC §3.6c п. 11): every installed module has its window (Settings → Modules → its icon), sections of System have a card
$ok('F17a.6: window of a module without settings: there for the owner of the installation, an unknown module not',
    co_obj_get($db, $owner, 'aiwb://owner/co/setting/module.chat-import')['fn'] !== '' && $nf($owner, 'aiwb://owner/co/setting/module.ghost'));
$ok('F17a.6: a section of System has a card, an unknown one not', ($c = co_obj_get($db, $owner, 'aiwb://owner/co/setting/system.models'))['kind'] === 'setting'
    && $c['fn'] === 'Models' && $c['photo'] === '🧠' && $nf($owner, 'aiwb://owner/co/setting/system.nope'));
$ok('only the own environment: another one, the owner of the installation too, a non-member: nothing (as a missing address)',
    $nf($sam, $app('owner', 'co', 'explorer')) && $nf($owner, $app('sam', 'co', 'explorer')) && $nf($zed, $app('zed', 'co', 'explorer')));
$ok('a restricted job: nothing', $nf($owner + ['scopeChat' => 'CHAT-1'], $app('owner', 'co', 'explorer')));
$ok('no path in an address / more path / version / installation: not found', $nf($owner, 'aiwb://owner/co/app') && $nf($owner, 'aiwb://owner/co/app/explorer/app/x')
    && $nf($owner, $app('owner', 'co', 'explorer') . '@2') && $nf($owner, 'aiwb://owner@other.example/co/app/explorer'));
$ok('apps do not disturb chats and projects', co_obj_get($db, $owner, 'aiwb://owner/co/chat/CHAT-1')['fn'] === 'First' && co_obj_get($db, $owner, 'aiwb://owner/co/project/P-own')['fn'] === 'Mine');

// ---- the desk ----
$e = $app('owner', 'co', 'explorer');
$s = 'aiwb://owner/co/app/settings';
$ch = 'aiwb://owner/co/chat/CHAT-1';
$pr = 'aiwb://owner/co/project/P-own';
$g = co_desk_get($db, $owner);
$ok('no desk yet: null, revision 0', $g['ok'] && $g['desk'] === null && $g['rev'] === 0);
$r = co_desk_put($db, $owner, ['expectRev' => 0, 'desk' => ['pins' => [['addr' => $e], ['addr' => $ch, 'title' => 'Chat', 'icon' => '💬'], ['addr' => $s]],
    'taskbar' => [$e], 'layout' => ['phone' => [$s, $e], 'pc' => [$ch]]]]);
$d = $r['desk'];
$ok('first put: revision 1, pins in order', $r['rev'] === 1 && $d['rev'] === 1 && array_column($d['pins'], 'addr') === [$e, $ch, $s]);
$ok('title and icon kept, taskbar kept', $d['pins'][1]['title'] === 'Chat' && $d['pins'][1]['icon'] === '💬' && $d['taskbar'] === [$e]);
$ok('every class lists every pin once (the missing at the end)', $d['layout']['phone'] === [$s, $e, $ch] && $d['layout']['pc'] === [$ch, $e, $s]);
$ok('get returns it', co_desk_get($db, $owner)['desk'] === $d && co_desk_get($db, $owner)['rev'] === 1);
$ok('another environment has none', co_desk_get($db, $sam)['desk'] === null && co_desk_get($db, $alex)['rev'] === 0);
$ok('stale expectRev: conflict with the stored copy', ($x = (function () use ($db, $owner, $d) {
    try { co_desk_put($db, $owner, ['expectRev' => 0, 'desk' => ['pins' => []]]); } catch (CoDeskConflict $e) { return $e->desk; }
    return null;
})()) !== null && $x['rev'] === 1 && count($x['pins']) === 3);
$ok('expectRev is required', $raises(fn() => co_desk_put($db, $owner, ['desk' => ['pins' => []]]), InvalidArgumentException::class)
    && $raises(fn() => co_desk_put($db, $owner, ['expectRev' => 'x', 'desk' => ['pins' => []]]), InvalidArgumentException::class));
$r = co_desk_put($db, $owner, ['expectRev' => 1, 'desk' => ['pins' => [['addr' => $ch], ['addr' => 'AIWB' . substr($ch, 4)], ['addr' => $pr]], 'taskbar' => [$e, $pr], 'layout' => ['phone' => [$pr]]]]);
$ok('second put: revision 2, repeats by normalized address dropped, the taskbar is its own list', $r['rev'] === 2 && array_column($r['desk']['pins'], 'addr') === [$ch, $pr] && $r['desk']['taskbar'] === [$e, $pr]);
$ok('a taskbar entry is checked like a pin: left out of a first put', ($x = co_desk_put($db, $alex, ['expectRev' => 0, 'desk' => ['pins' => [], 'taskbar' => [$ch]]]))['desk']['taskbar'] === [] && $x['dropped'] === [$ch] && $x['rev'] === 1);
$ok('a pin already on the desk is kept without a new check', co_desk_put($db, $owner, ['expectRev' => 2, 'desk' => ['pins' => [['addr' => $ch], ['addr' => $pr]]]])['rev'] === 3);

// what may be pinned
$rej = static function (array $acc, int $rev, array $pins) use ($db): ?array {
    try { co_desk_put($db, $acc, ['expectRev' => $rev, 'desk' => ['pins' => $pins]]); } catch (CoDeskRejected $e) { return $e->rejected; }
    return null;
};
$ok('a chat of another environment, not shared: the put is refused with the list', $rej($alex, 1, [['addr' => $ch], ['addr' => 'aiwb://alex/co/app/explorer']]) === [$ch]);
$ok('an app of another environment: refused with its address', $rej($alex, 1, [['addr' => $e]]) === [$e]);
$ok('a first put: what cannot be pinned is left out and listed, the rest stays', (static function () use ($db, $alex, $e): bool {
    $d = co_desk_put($db, ['myEnv' => 'sam', 'admin' => false], ['expectRev' => 0, 'desk' => ['pins' => [['addr' => 'aiwb://sam/co/app/explorer'], ['addr' => $e]], 'taskbar' => [$e], 'layout' => ['pc' => [$e]]]]);
    return array_column($d['desk']['pins'], 'addr') === ['aiwb://sam/co/app/explorer'] && $d['dropped'] === [$e] && $d['desk']['taskbar'] === [] && $d['desk']['layout']['pc'] === ['aiwb://sam/co/app/explorer'];
})());
$ok('a missing object and another keeper: not pinnable', $raises(fn() => co_desk_put($db, $owner, ['expectRev' => 3, 'desk' => ['pins' => [['addr' => 'aiwb://owner/co/chat/CHAT-404']]]]), InvalidArgumentException::class)
    && $raises(fn() => co_desk_put($db, $owner, ['expectRev' => 3, 'desk' => ['pins' => [['addr' => 'aiwb://owner/concierge-mail/thread/abc']]]]), InvalidArgumentException::class));
$ok('a failed put changes nothing', co_desk_get($db, $owner)['rev'] === 3 && co_desk_get($db, $sam)['rev'] === 1);
share_set($db, 'chat', 'CHAT-1', 'sam', 'viewer', 'test');
$ok('a shared chat is pinnable (full access)', co_desk_put($db, $sam, ['expectRev' => 1, 'desk' => ['pins' => [['addr' => $ch]]]])['desk']['pins'][0]['addr'] === $ch);
$q("DELETE FROM shares WHERE kind = 'chat' AND target_id = 'CHAT-1'");
$ok('the share withdrawn: the pin stays on the desk (it shows as a plate), a new put keeps it', co_desk_put($db, $sam, ['expectRev' => 2, 'desk' => ['pins' => [['addr' => $ch]], 'taskbar' => [$ch]]])['rev'] === 3);
$ok('the desks are separate', co_desk_get($db, $owner)['rev'] === 3 && array_column(co_desk_get($db, $sam)['desk']['pins'], 'addr') === [$ch] && co_desk_get($db, $sam)['rev'] === 3);

// a project shared with sam keeps the address of its owner's environment: that is what is pinned (SPEC §3.6c п. 9)
share_set($db, 'project', 'P-own', 'sam', 'viewer', 'test');
$r = co_desk_put($db, $sam, ['expectRev' => 3, 'desk' => ['pins' => [['addr' => $ch], ['addr' => $pr]]]]);
$ok('a shared project and a chat in it, by the owner\'s environment, are pinnable', $r['rev'] === 4 && array_column($r['desk']['pins'], 'addr') === [$ch, $pr] && !isset($r['dropped']));
$ok('the same project by sam\'s own environment is no object (level 0)', $nf($sam, 'aiwb://sam/co/project/P-own') && $rej($sam, 4, [['addr' => $ch], ['addr' => $pr], ['addr' => 'aiwb://sam/co/project/P-own']]) === ['aiwb://sam/co/project/P-own']);
$q("DELETE FROM shares WHERE kind = 'project' AND target_id = 'P-own'");
$ok('the share withdrawn: the pins stay (a plate), a put adding a pin of it is refused', co_desk_put($db, $sam, ['expectRev' => 4, 'desk' => ['pins' => [['addr' => $ch], ['addr' => $pr]]]])['rev'] === 5
    && $rej($sam, 5, [['addr' => $ch], ['addr' => $pr], ['addr' => 'aiwb://owner/co/chat/CHAT-S2']]) === ['aiwb://owner/co/chat/CHAT-S2']);

// a module's own kinds "folder" / "setting" are not ours (the card goes on to the module's keeper); "app" and the core's are
$ok('kinds app, setting, folder are reserved for modules', in_array('app', CO_OBJ_CORE_KINDS, true) && in_array('setting', CO_OBJ_CORE_KINDS, true) && in_array('folder', CO_OBJ_CORE_KINDS, true));
$ok('desk card: a module folder / setting is not intercepted (null), a core one and any app are', co_desk_card($db, $owner, 'aiwb://owner/chat-import/folder/x') === null
    && co_desk_card($db, $owner, 'aiwb://owner/chat-import/setting/x') === null && co_desk_card($db, $owner, 'aiwb://owner/co/chat/CHAT-1') === null
    && co_desk_card($db, $owner, 'aiwb://owner/co/folder/waiting')['kind'] === 'folder');

// the family room is a household's
$q("UPDATE members SET retired_utc = UTC_TIMESTAMP(3) WHERE env IN ('sam', 'alex')");
$ok('a household of one: no family room card', $nf($owner, $app('owner', 'co', 'family')));
$q("UPDATE members SET retired_utc = NULL WHERE env IN ('sam', 'alex')");
$ok('a household of three: the card', co_obj_get($db, $owner, $app('owner', 'co', 'family'))['fn'] === 'Family');

// format characters in a title or an icon
$ok('bidi override and zero width space refused, the zero width joiner of an emoji stays', $raises(fn() => co_desk_clean(['pins' => [['addr' => $e, 'title' => "a\u{202E}b"]]]), InvalidArgumentException::class)
    && $raises(fn() => co_desk_clean(['pins' => [['addr' => $e, 'icon' => "\u{200B}"]]]), InvalidArgumentException::class)
    && co_desk_clean(['pins' => [['addr' => $e, 'icon' => "\u{1F468}\u{200D}\u{1F469}"]]])['pins'][0]['icon'] === "\u{1F468}\u{200D}\u{1F469}");

// limits and shape
$many = static fn(int $n): array => array_map(static fn(int $i): array => ['addr' => "aiwb://owner/co/chat/CHAT-X$i"], range(1, $n));
$ok('61 pins refused before any lookup', $raises(fn() => co_desk_put($db, $owner, ['expectRev' => 3, 'desk' => ['pins' => $many(61)]]), InvalidArgumentException::class));
$ok('13 taskbar entries refused', $raises(fn() => co_desk_clean(['pins' => [], 'taskbar' => array_column($many(13), 'addr')]), InvalidArgumentException::class));
$ok('60 pins and 12 taskbar entries pass the shape check', count(co_desk_clean(['pins' => $many(60), 'taskbar' => array_column($many(12), 'addr')])['pins']) === 60);
$ok('title over 40 characters, markup in a title, an icon over 8: refused',
    $raises(fn() => co_desk_clean(['pins' => [['addr' => $e, 'title' => str_repeat('я', 41)]]]), InvalidArgumentException::class)
    && $raises(fn() => co_desk_clean(['pins' => [['addr' => $e, 'title' => '<b>x</b>']]]), InvalidArgumentException::class)
    && $raises(fn() => co_desk_clean(['pins' => [['addr' => $e, 'icon' => '123456789']]]), InvalidArgumentException::class));
$ok('title of 40 characters passes', co_desk_clean(['pins' => [['addr' => $e, 'title' => str_repeat('я', 40)]]])['pins'][0]['title'] === str_repeat('я', 40));
$ok('not an address, a pin without addr, pins not a list: refused', $raises(fn() => co_desk_clean(['pins' => [['addr' => 'x']]]), InvalidArgumentException::class)
    && $raises(fn() => co_desk_clean(['pins' => [['title' => 'x']]]), InvalidArgumentException::class)
    && $raises(fn() => co_desk_clean(['pins' => 'x']), InvalidArgumentException::class)
    && $raises(fn() => co_desk_clean('x'), InvalidArgumentException::class));
$ok('layout that is no object: refused', $raises(fn() => co_desk_clean(['pins' => [], 'layout' => 'x']), InvalidArgumentException::class));
$ok('an empty desk is a desk', co_desk_put($db, $owner, ['expectRev' => 3, 'desk' => []])['desk']['pins'] === []);
$ok('a revision given as a string of digits', co_desk_put($db, $owner, ['expectRev' => '4', 'desk' => ['pins' => []]])['rev'] === 5);

// ---- CO Web 0.170.0: pages of the desk (a grid per device class), widgets, recent_chats ----
$pin = static fn(string $id, string $addr, int $x, int $y): array => ['id' => $id, 'type' => 'pin', 'addr' => $addr, 'x' => $x, 'y' => $y, 'w' => 1, 'h' => 1];
$wg = static fn(string $id, string $type, int $x, int $y, int $w, int $h, ?array $cfg = null): array => ['id' => $id, 'type' => $type, 'x' => $x, 'y' => $y, 'w' => $w, 'h' => $h] + ($cfg ? ['cfg' => $cfg] : []);
$pages = static fn(array $pc, array $phone = []): array => ['pc' => [['id' => 'pg0', 'items' => $pc]], 'phone' => [['id' => 'pg0', 'items' => $phone]]];
$rev = co_desk_get($db, $owner)['rev'];
$r = co_desk_put($db, $owner, ['expectRev' => $rev, 'desk' => ['pins' => [['addr' => $e]], 'pages' => $pages(
    [$wg('w1', 'recent', 0, 0, 4, 3), $wg('w2', 'note', 4, 0, 2, 2, ['text' => "line 1\nline 2"]), $pin('p1', $e, 7, 5)], [$wg('w1', 'search', 0, 0, 4, 1)])]]);
$ok('pages stored per class: widgets, a note with its lines, a pin', count($r['desk']['pages']['pc'][0]['items']) === 3
    && $r['desk']['pages']['pc'][0]['items'][1]['cfg']['text'] === "line 1\nline 2" && $r['desk']['pages']['phone'][0]['items'][0]['type'] === 'search');
$ok('get returns the pages', co_desk_get($db, $owner)['desk']['pages'] === $r['desk']['pages']);
$bad = static fn(array $pg): bool => $raises(fn() => co_desk_clean(['pins' => [['addr' => $e]], 'pages' => $pg]), InvalidArgumentException::class);
$ok('overlapping items refused', $bad($pages([$wg('a', 'recent', 0, 0, 4, 3), $wg('b', 'clock', 3, 2, 2, 1)])));
$ok('outside the grid: 8×6 on a computer, 4×6 on a phone', $bad($pages([$wg('a', 'recent', 5, 0, 4, 3)])) && $bad($pages([], [$wg('a', 'recent', 1, 0, 4, 2)]))
    && $bad($pages([$wg('a', 'clock', 0, 5, 1, 2)])) && $bad($pages([$wg('a', 'clock', -1, 0, 1, 1)])));
$ok('a size out of the limits of a core widget', $bad($pages([$wg('a', 'clock', 0, 0, 5, 1)])) && $bad($pages([$wg('a', 'recent', 0, 0, 1, 1)])));
$ok('a pin item needs one of the pins, is one cell and is there once per class', $bad($pages([$pin('a', $s, 0, 0)]))
    && $bad($pages([['id' => 'a', 'type' => 'pin', 'addr' => $e, 'x' => 0, 'y' => 0, 'w' => 2, 'h' => 1]])) && $bad($pages([$pin('a', $e, 0, 0), $pin('b', $e, 1, 0)])));
$ok('repeated ids, an unknown type, a bad cfg, 13 pages, 41 items on a page: refused', $bad($pages([$wg('a', 'clock', 0, 0, 1, 1), $wg('a', 'clock', 1, 0, 1, 1)]))
    && $bad($pages([$wg('a', 'weather', 0, 0, 1, 1)])) && $bad($pages([$wg('a', 'note', 0, 0, 1, 1, ['text' => str_repeat('x', 2001)])]))
    && $bad($pages([$wg('a', 'note', 0, 0, 1, 1, ['text' => ['x']])])) && $bad($pages([$wg('a', 'note', 0, 0, 1, 1, ['text' => "a\u{202E}b"])]))
    && $bad(['pc' => array_map(static fn(int $i): array => ['id' => "pg$i", 'items' => []], range(1, 13)), 'phone' => []])
    && $bad($pages(array_map(static fn(int $i): array => $wg("c$i", 'clock', $i % 8, intdiv($i, 8), 1, 1), range(0, 40)))));
$ok('12 pages and 40 items on a page pass', !$bad(['pc' => array_map(static fn(int $i): array => ['id' => "pg$i", 'items' => []], range(1, 12)), 'phone' => []])
    && !$bad($pages(array_map(static fn(int $i): array => $wg("c$i", 'clock', $i % 8, intdiv($i, 8), 1, 1), range(0, 39)))));
$ok('a desk over 64 KB refused', $raises(fn() => co_desk_put($db, $owner, ['expectRev' => $r['rev'], 'desk' => ['pins' => [], 'pages' =>
    $pages(array_map(static fn(int $i): array => $wg("n$i", 'note', $i % 8, intdiv($i, 8), 1, 1, ['text' => str_repeat('z', 2000)]), range(0, 39)))]]), InvalidArgumentException::class));
$rev = $r['rev'];
$r = co_desk_put($db, $owner, ['expectRev' => $rev, 'desk' => ['pins' => [['addr' => $e]]]]);
$ok('a put without pages (an older CO Web) keeps the stored pages', $r['desk']['pages'] === co_desk_get($db, $owner)['desk']['pages'] && count($r['desk']['pages']['pc'][0]['items']) === 3);
$r = co_desk_put($db, $owner, ['expectRev' => $r['rev'], 'desk' => ['pins' => []]]);
$ok('... and drops the pin items of pins that are gone', array_column($r['desk']['pages']['pc'][0]['items'], 'id') === ['w1', 'w2']);

// a widget of a module: only of a module that is on for the person, within its manifest's size; kept when the module goes off
$man = json_decode((string)file_get_contents("$mdir/module.json"), true);
$man['provides']['ui'][] = ['slot' => 'ui.widget', 'id' => 'mini', 'entry' => $man['provides']['ui'][0]['entry'], 'title' => 'Mini',
    'size' => ['min' => [2, 1], 'max' => [4, 2], 'default' => [2, 1]], 'default' => true];
$man['provides']['ui'][] = ['slot' => 'ui.widget', 'id' => 'broken', 'entry' => $man['provides']['ui'][0]['entry'], 'size' => ['min' => [3, 1], 'max' => [4, 2], 'default' => [2, 1]]];
co_module_install($db, ['manifest' => $man, 'files' => $files, 'standard' => true]);
co_modules($db, true);
$wui = array_values(array_filter(co_module_ui(co_modules($db)['chat-import']), static fn(array $u): bool => $u['slot'] === 'ui.widget'));
$ok('ui.widget: size and default from the manifest, a widget with a bad size left out', count($wui) === 1 && $wui[0]['size']['default'] === [2, 1] && $wui[0]['default'] === true);
$rev = co_desk_get($db, $owner)['rev'];
$r = co_desk_put($db, $owner, ['expectRev' => $rev, 'desk' => ['pins' => [], 'pages' => $pages([$wg('m1', 'chat-import/mini', 0, 0, 2, 1)])]]);
$ok('a widget of a module that is on', $r['desk']['pages']['pc'][0]['items'][0]['type'] === 'chat-import/mini');
$ok('its size within the limits of the manifest, a widget the module does not have: refused',
    $raises(fn() => co_desk_put($db, $owner, ['expectRev' => $r['rev'], 'desk' => ['pins' => [], 'pages' => $pages([$wg('m1', 'chat-import/mini', 0, 0, 5, 1)])]]), InvalidArgumentException::class)
    && $raises(fn() => co_desk_put($db, $owner, ['expectRev' => $r['rev'], 'desk' => ['pins' => [], 'pages' => $pages([$wg('m9', 'chat-import/nope', 0, 0, 2, 1)])]]), InvalidArgumentException::class));
co_module_set($db, 'chat-import', false, 'owner');
co_modules($db, true);
$rev = $r['rev'];
$ok('the module off: the widget already on the desk stays, a new one is refused',
    co_desk_put($db, $owner, ['expectRev' => $rev, 'desk' => ['pins' => [], 'pages' => $pages([$wg('m1', 'chat-import/mini', 0, 0, 2, 1)])]])['rev'] === $rev + 1
    && $raises(fn() => co_desk_put($db, $owner, ['expectRev' => $rev + 1, 'desk' => ['pins' => [], 'pages' => $pages([$wg('m1', 'chat-import/mini', 0, 0, 2, 1), $wg('m2', 'chat-import/mini', 2, 0, 2, 1)])]]), InvalidArgumentException::class));
co_module_set($db, 'chat-import', true, 'owner');
co_modules($db, true);

// recent_chats: the newest chats of the person's own projects in one query
$q("UPDATE chats SET updated_utc = created_utc");
$q("INSERT INTO chats (chat_id, project_id, title, created_utc, updated_utc, data, sha, synced_utc) VALUES
    ('CHAT-2', 'P-own', 'Archived', '2026-11-02 10:00:00', '2026-11-05 10:00:00', '{\"archived\":true}', 'x', UTC_TIMESTAMP(3)),
    ('CHAT-3', 'P-own', 'Third', '2026-11-03 10:00:00', '2026-11-03 10:00:00', '{}', 'x', UTC_TIMESTAMP(3))");
$rc = co_desk_recent_chats($db, $owner, ['limit' => 5]);
$ok('recent chats: own projects only, newest first, an archived chat left out, the project title', array_column($rc['chats'], 'chatId') === ['CHAT-3', 'CHAT-1']
    && $rc['chats'][0]['projectTitle'] === 'Mine' && $rc['chats'][0]['updatedUtc'] !== null);
$q("INSERT INTO chats (chat_id, project_id, title, created_utc, updated_utc, data, sha, synced_utc) SELECT CONCAT('CHAT-A', seq), 'P-own', 'old archived',
    '2026-11-06 10:00:00', '2026-11-06 10:00:00', '{\"archived\":true}', 'x', UTC_TIMESTAMP(3) FROM seq_1_to_45");
$ok('recent chats: 45 newer archived chats (more than one batch) do not hide the older live ones', array_column(co_desk_recent_chats($db, $owner, ['limit' => 5])['chats'], 'chatId') === ['CHAT-3', 'CHAT-1']);
$ok('recent chats: the limit', count(co_desk_recent_chats($db, $owner, ['limit' => 1])['chats']) === 1);
$ok('recent chats: another environment sees its own only', array_column(co_desk_recent_chats($db, $sam, [])['chats'], 'chatId') === ['CHAT-S']);
$ok('recent chats: a restricted job gets nothing', $raises(fn() => co_desk_recent_chats($db, $owner + ['scopeChat' => 'CHAT-1'], []), CoObjNotFound::class));

echo $fail ? "FAILED: $fail\n" : "ALL OK\n";
exit($fail ? 1 : 0);
