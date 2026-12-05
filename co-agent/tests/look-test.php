<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// look-lib.php (CO Web 0.169.0) against a throwaway MariaDB (never production): the person's own look (kv env/<env> look)
// with the expected revision (409 and the stored copy), the skin checks of parseSkin (v1, v2, unknown fields, BOM), the
// family gallery (shared skins, author name only, wearing = a copy) and the core app `appearance` of app_list /
// app_action (the job's own environment only, not in a restricted or read-only job).
// Driver: python co-agent/tests/actions-test.py --test look-test.php (seeds owner, sam, alex)
declare(strict_types=1);
require __DIR__ . '/../web/agent/apps-lib.php';

$db = co_db();
$fail = 0;
$ok = static function (string $name, bool $cond) use (&$fail): void {
    if (!$cond) $fail++;
    echo ($cond ? 'ok   ' : 'FAIL ') . $name . "\n";
};
$bad = static function (callable $f): bool {
    try { $f(); return false; } catch (InvalidArgumentException) { return true; }
};
$colors = array_combine(CO_LOOK_COLOR_KEYS, array_fill(0, count(CO_LOOK_COLOR_KEYS), '#112233'));
$skin = static fn(string $name, array $more = []): array => $more + ['name' => $name, 'scheme' => 'dark', 'radius' => 4, 'colors' => $colors];

// ---- skin checks ----
$ok('v1 skin passes, id custom when missing', co_look_skin($skin('A'))['id'] === 'custom');
$v2 = co_look_skin($skin('B', ['id' => 'custom-b', 'style' => 'grunge', 'font' => 'grenze', 'icons' => 'drawn', 'accents' => ['#aa0000', '#00BB00'],
    'wallpaper' => 'stars', 'density' => 'compact']));
$ok('v2 fields kept', $v2['font'] === 'grenze' && $v2['icons'] === 'drawn' && $v2['accents'] === ['#aa0000', '#00BB00'] && $v2['wallpaper'] === 'stars' && $v2['density'] === 'compact');
$ok('unknown field refused', $bad(fn() => co_look_skin($skin('C', ['css' => 'body{}']))));
$ok('unknown font / wallpaper / icons refused', $bad(fn() => co_look_skin($skin('C', ['font' => 'Comic']))) && $bad(fn() => co_look_skin($skin('C', ['wallpaper' => 'url(x)'])))
    && $bad(fn() => co_look_skin($skin('C', ['icons' => 'emoji']))));
$ok('accents: 7 or a non-colour refused', $bad(fn() => co_look_skin($skin('C', ['accents' => array_fill(0, 7, '#000000')]))) && $bad(fn() => co_look_skin($skin('C', ['accents' => ['red']]))));
$ok('colour as url refused', $bad(fn() => co_look_skin($skin('C', ['colors' => ['bg' => 'url(https://example.com)'] + $colors]))));
$ok('radius 25, scheme dim, empty name refused', $bad(fn() => co_look_skin($skin('C', ['radius' => 25]))) && $bad(fn() => co_look_skin(['scheme' => 'dim'] + $skin('C')))
    && $bad(fn() => co_look_skin($skin('  '))));
$ok('more than 16 KB refused', $bad(fn() => co_look_skin($skin(str_repeat('x', 50), ['id' => 'custom-' . str_repeat('a', 20000)]))));

// ---- look_get / look_put ----
$g = co_look_get($db, 'sam');
$ok('no look yet: null, revision 0', $g['look'] === null && $g['rev'] === 0);
$r = co_look_put($db, 'sam', ['expectRev' => 0, 'look' => ['selected' => 'custom-s1', 'custom' => [$skin('Sam pink', ['id' => 'custom-s1'])]]]);
$ok('first put: revision 1, selected kept', $r['rev'] === 1 && $r['look']['selected'] === 'custom-s1' && co_look_get($db, 'sam')['look']['custom'][0]['name'] === 'Sam pink');
try {
    co_look_put($db, 'sam', ['expectRev' => 0, 'look' => ['selected' => 'system', 'custom' => []]]);
    $ok('stale put: conflict', false);
} catch (CoLookConflict $e) {
    $ok('stale put: conflict with the stored copy', $e->look['rev'] === 1 && $e->look['selected'] === 'custom-s1');
}
$ok('expectRev required', $bad(fn() => co_look_put($db, 'sam', ['look' => ['selected' => 'system']])));
$ok('selected must exist', $bad(fn() => co_look_put($db, 'sam', ['expectRev' => 1, 'look' => ['selected' => 'custom-none', 'custom' => []]]))
    && $bad(fn() => co_look_put($db, 'sam', ['expectRev' => 1, 'look' => ['selected' => 'neon', 'custom' => []]])));
$ok('own skin ids: custom-…, unique', $bad(fn() => co_look_put($db, 'sam', ['expectRev' => 1, 'look' => ['selected' => 'system', 'custom' => [$skin('X', ['id' => 'amber'])]]]))
    && $bad(fn() => co_look_put($db, 'sam', ['expectRev' => 1, 'look' => ['selected' => 'system', 'custom' => [$skin('X', ['id' => 'custom-x']), $skin('Y', ['id' => 'custom-x'])]]])));
$many = array_map(fn(int $i): array => $skin("S$i", ['id' => "custom-$i"]), range(1, 31));
$ok('at most 30 own skins', $bad(fn() => co_look_put($db, 'sam', ['expectRev' => 1, 'look' => ['selected' => 'system', 'custom' => $many]])));
$ok('a built-in skin may be selected', co_look_put($db, 'sam', ['expectRev' => 1, 'look' => ['selected' => 'midnight', 'custom' => [$skin('Sam pink', ['id' => 'custom-s1']), $skin('Sam hidden', ['id' => 'custom-s2', 'shared' => false])]]])['rev'] === 2);
$ok('another environment is untouched', co_look_get($db, 'alex')['look'] === null);

// ---- gallery ----
co_look_put($db, 'alex', ['expectRev' => 0, 'look' => ['selected' => 'system', 'custom' => [$skin('Alex star', ['id' => 'custom-a1', 'font' => 'grenze'])]]]);
$gal = co_look_gallery($db, 'owner')['skins'];
$names = array_map(fn(array $g): string => $g['skin']['name'], $gal);
sort($names);
$ok('gallery: shared skins of everyone, hidden one not', $names === ['Alex star', 'Sam pink']);
$one = array_values(array_filter($gal, fn(array $g): bool => $g['skin']['name'] === 'Sam pink'))[0];
$ok('gallery item: author name, opaque id, nothing of the environment', $one['author'] === 'Сэм' && str_starts_with($one['id'], 'g-')
    && array_keys($one) === ['id', 'author', 'mine', 'skin'] && !str_contains(json_encode($one), 'sam') && !isset($one['skin']['shared']));
$ok('own skins marked mine', array_values(array_filter(co_look_gallery($db, 'sam')['skins'], fn($g) => $g['mine']))[0]['skin']['name'] === 'Sam pink');

// ---- the core app `appearance` ----
$job = static function (string $id, string $env, array $req = []) use ($db): void {
    $st = $db->prepare("INSERT INTO jobs (job_id, env, project_id, chat_id, state, request, result, sha, synced_utc)
                        VALUES (?, ?, 'PRJ-T', ?, 'claimed', ?, NULL, '', UTC_TIMESTAMP(3))");
    $chat = 'CHAT-' . $id;
    $r = json_encode((object)$req);
    $st->bind_param('ssss', $id, $env, $chat, $r);
    $st->execute();
    $st->close();
};
$job('J-OWN', 'owner');
$job('J-ALEX', 'alex');
$job('J-RESTR', 'owner', ['restricted' => true]);
$job('J-RO', 'owner', ['permissions' => ['files' => 'read']]);
$act = static fn(string $job, string $op, array $args = []): array => co_app_action($db, ['jobId' => $job, 'app' => 'appearance', 'action' => $op, 'args' => $args]);

$l = co_app_list($db, ['jobId' => 'J-OWN']);
$app = array_values(array_filter($l['apps'], fn($a) => $a['app'] === 'appearance'))[0] ?? [];
$ops = array_column($app['actions'] ?? [], 'outward', 'op');
$ok('app_list: core app appearance, 12 actions (0.171.0: desk and own widgets), none outward', ($app['core'] ?? false) === true && count($ops) === 12 && !in_array(true, $ops, true)
    && isset($ops['skin_save'], $ops['gallery_wear'], $ops['look_reset']));
$ok('restricted job: no apps, no action', co_app_list($db, ['jobId' => 'J-RESTR'])['apps'] === [] && $act('J-RESTR', 'look_get')['error'] === 'not_allowed');
$ok('read-only job: no action', $act('J-RO', 'look_reset')['error'] === 'read_only');

$json = json_encode($skin('Agent made', ['font' => 'serif', 'wallpaper' => 'grid']));
$r = $act('J-OWN', 'skin_save', ['json' => "\u{FEFF}" . $json]);
$saved = $r['result']['saved'] ?? '';
$ok('skin_save (with BOM): a new own skin, selected', $r['ok'] && str_starts_with($saved, 'custom-') && co_look_get($db, 'owner')['look']['selected'] === $saved);
$ev = co_app_events($db, 'owner', 0);
$ok('pages of the env get a refresh event for appearance', in_array('appearance', array_column($ev['events'], 'app'), true));
$ok('skin_save refuses bad json and css', !$act('J-OWN', 'skin_save', ['json' => '{bad'])['ok'] && !$act('J-OWN', 'skin_save', ['json' => json_encode($skin('X', ['css' => 'a']))])['ok']);
$ok('skin_select: built-in, unknown refused', $act('J-OWN', 'skin_select', ['id' => 'forest'])['ok'] && co_look_get($db, 'owner')['look']['selected'] === 'forest'
    && !$act('J-OWN', 'skin_select', ['id' => 'custom-s1'])['ok']);
$ok('look_reset: standard, own skins stay', $act('J-OWN', 'look_reset')['ok'] && ($o = co_look_get($db, 'owner')['look'])['selected'] === 'system' && count($o['custom']) === 1);
$gid = $one['id'];
$w = $act('J-OWN', 'gallery_wear', ['id' => $gid]);
$o = co_look_get($db, 'owner')['look'];
$ok('gallery_wear: a copy, selected, not shared further', $w['ok'] && $o['selected'] === $w['result']['worn'] && count($o['custom']) === 2
    && end($o['custom'])['name'] === 'Sam pink' && end($o['custom'])['shared'] === false);
$ok('the author\'s skin unchanged', co_look_get($db, 'sam')['look']['rev'] === 2);
$ok('gallery_wear of an unknown id refused', !$act('J-OWN', 'gallery_wear', ['id' => 'g-nope'])['ok']);
$ok('skin_delete: selected one goes, standard selected', $act('J-OWN', 'skin_delete', ['id' => $w['result']['worn']])['ok']
    && ($o = co_look_get($db, 'owner')['look'])['selected'] === 'system' && count($o['custom']) === 1);
$ok('skin_delete of another person\'s skin id: not found here', !$act('J-OWN', 'skin_delete', ['id' => 'custom-a1'])['ok'] && co_look_get($db, 'alex')['look']['custom'][0]['id'] === 'custom-a1');
$ok('the agent of alex changes only alex', $act('J-ALEX', 'skin_select', ['id' => 'amber'])['ok'] && co_look_get($db, 'alex')['look']['selected'] === 'amber'
    && co_look_get($db, 'owner')['look']['selected'] === 'system');
$ok('unknown action / bad args refused', $act('J-OWN', 'look_nuke')['error'] === 'unknown_action'
    && (static function () use ($act): bool { try { $act('J-OWN', 'skin_select', ['id' => 5]); return false; } catch (InvalidArgumentException) { return true; } })());
$r = $act('J-OWN', 'look_get');
$ok('look_get: look and built-in ids', $r['ok'] && $r['result']['look']['selected'] === 'system' && in_array('grunge', $r['result']['builtin'], true));

echo $fail ? "FAILED: $fail\n" : "ALL OK\n";
exit($fail ? 1 : 0);
