<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// ownwidgets-lib.php (CO Web 0.171.0) against a throwaway MariaDB (never production): the person's own desk widgets and the
// desk through the core app `appearance` - desk_get / desk_put with the revision and the checks of desk_put, widget_save /
// widget_list / widget_delete (the item leaves the desk), the job's own environment only, not in a restricted job.
// Driver: python co-agent/tests/actions-test.py --test ownwidgets-test.php (seeds owner, sam, alex)
declare(strict_types=1);
require __DIR__ . '/../web/agent/apps-lib.php';

$db = co_db();
$fail = 0;
$ok = static function (string $name, bool $cond) use (&$fail): void {
    if (!$cond) $fail++;
    echo ($cond ? 'ok   ' : 'FAIL ') . $name . "\n";
};
$job = static function (string $id, string $env, array $req = []) use ($db): void {
    $st = $db->prepare("INSERT INTO jobs (job_id, env, project_id, chat_id, state, request, result, sha, synced_utc)
                        VALUES (?, ?, 'PRJ-T', ?, 'claimed', ?, NULL, '', UTC_TIMESTAMP(3))");
    $chat = 'CHAT-' . $id;
    $r = json_encode((object)$req);
    $st->bind_param('ssss', $id, $env, $chat, $r);
    $st->execute();
    $st->close();
};
$job('J-ALEX', 'alex');
$job('J-SAM', 'sam');
$job('J-RO', 'alex', ['permissions' => ['files' => 'read']]);
$act = static fn(string $job, string $op, array $args = []): array => co_app_action($db, ['jobId' => $job, 'app' => 'appearance', 'action' => $op, 'args' => $args]);

// ---- app_list ----
$names = array_column(co_app_list($db, ['jobId' => 'J-ALEX'])['apps'][array_key_last(co_app_list($db, ['jobId' => 'J-ALEX'])['apps'])]['actions'], 'op');
$ok('appearance lists desk and widget actions', !array_diff(['desk_get', 'desk_put', 'widget_list', 'widget_save', 'widget_delete'], $names));

// ---- widget_save ----
$w = ['title' => 'Countdown', 'icon' => '⏳', 'html' => '<p id=t></p><script>t.textContent=co.ctx.w</script>', 'size' => ['min' => [2, 1], 'max' => [4, 3], 'default' => [2, 2]]];
$r = $act('J-ALEX', 'widget_save', ['json' => json_encode($w)]);
$id = $r['result']['saved'] ?? '';
$ok('widget_save: new id and desk type', $r['ok'] && preg_match('/^w-[0-9a-f]{12}$/', $id) === 1 && $r['result']['type'] === "own/$id");
$ok('widget_save refuses: no html, markup in title, bad size, unknown field', !$act('J-ALEX', 'widget_save', ['json' => json_encode(['title' => 'x'])])['ok']
    && !$act('J-ALEX', 'widget_save', ['json' => json_encode(['title' => '<b>', 'html' => 'x'])])['ok']
    && !$act('J-ALEX', 'widget_save', ['json' => json_encode(['title' => 'x', 'html' => 'x', 'size' => ['min' => [3, 1], 'max' => [2, 1]]])])['ok']
    && !$act('J-ALEX', 'widget_save', ['json' => json_encode(['title' => 'x', 'html' => 'x', 'css' => 'a'])])['ok']);
$ok('widget_save refuses html over 32 KB', !$act('J-ALEX', 'widget_save', ['json' => json_encode(['title' => 'x', 'html' => str_repeat('a', CO_OWNW_HTML_MAX + 1)])])['ok']);
$r = $act('J-ALEX', 'widget_save', ['json' => json_encode(['id' => $id, 'title' => 'Countdown 2'] + $w)]);
$list = $act('J-ALEX', 'widget_list')['result']['items'];
$ok('widget_save with the id replaces it', $r['ok'] && $r['result']['saved'] === $id && count($list) === 1 && $list[0]['title'] === 'Countdown 2');
$ok('the widgets of alex are not sam\'s', $act('J-SAM', 'widget_list')['result']['items'] === [] && co_ownw_get($db, 'alex')['items'][0]['id'] === $id);
$ok('read-only job: no widget_save', $act('J-RO', 'widget_save', ['json' => json_encode($w)])['error'] === 'read_only');

// ---- desk_get / desk_put ----
$g = $act('J-ALEX', 'desk_get')['result'];
$types = array_column($g['widgets'], 'type');
$ok('desk_get: no desk yet, rev 0, catalogue has core and own widgets', $g['desk'] === null && $g['rev'] === 0 && in_array('todos', $types, true) && in_array("own/$id", $types, true));
$desk = ['pins' => [], 'taskbar' => [], 'layout' => ['phone' => [], 'pc' => []], 'pages' => [
    'pc' => [['id' => 'pg0', 'items' => [['id' => 'w0', 'type' => 'recent', 'x' => 0, 'y' => 0, 'w' => 3, 'h' => 3],
        ['id' => 'w1', 'type' => 'todos', 'x' => 3, 'y' => 0, 'w' => 3, 'h' => 3], ['id' => 'w2', 'type' => "own/$id", 'x' => 6, 'y' => 0, 'w' => 2, 'h' => 2]]]],
    'phone' => [['id' => 'm0', 'items' => [['id' => 'w3', 'type' => "own/$id", 'x' => 0, 'y' => 0, 'w' => 2, 'h' => 2]]]]]];
$r = $act('J-ALEX', 'desk_put', ['json' => json_encode($desk), 'expectRev' => 0]);
$ok('desk_put: stored with rev 1', $r['ok'] && $r['result']['rev'] === 1 && count(co_desk_read($db, 'alex')['pages']['pc'][0]['items']) === 3);
$ok('desk_put with an old rev: conflict', $act('J-ALEX', 'desk_put', ['json' => json_encode($desk), 'expectRev' => 0])['result']['error'] === 'conflict');
$over = $desk;
$over['pages']['pc'][0]['items'][1]['x'] = 2;
$ok('desk_put: overlap refused', $act('J-ALEX', 'desk_put', ['json' => json_encode($over), 'expectRev' => 1])['result']['error'] === 'bad_request');
$big = $desk;
$big['pages']['pc'][0]['items'][2]['w'] = 2;
$big['pages']['pc'][0]['items'][2]['h'] = 4;
$ok('desk_put: own widget outside its size limits refused', !$act('J-ALEX', 'desk_put', ['json' => json_encode($big), 'expectRev' => 1])['ok']);
$ok('desk_put: someone else\'s own widget refused', !$act('J-SAM', 'desk_put', ['json' => json_encode($desk), 'expectRev' => 0])['ok'] && co_desk_read($db, 'sam') === null);
$ok('desk_put: a widget of a module the person lacks refused', !$act('J-ALEX', 'desk_put', ['json' => json_encode(array_replace_recursive($desk,
    ['pages' => ['pc' => [['id' => 'pg0', 'items' => [2 => ['id' => 'w2', 'type' => 'nope/w', 'x' => 6, 'y' => 0, 'w' => 2, 'h' => 2]]]]]])), 'expectRev' => 1])['ok']);

$narrow = ['id' => $id, 'title' => 'Countdown'] + $w;
$narrow['size'] = ['min' => [2, 1], 'max' => [2, 1], 'default' => [2, 1]];
$ok('widget_save: new limits that misfit items on the desk refused', !$act('J-ALEX', 'widget_save', ['json' => json_encode($narrow)])['ok']
    && $act('J-ALEX', 'widget_list')['result']['items'][0]['size']['max'] === [4, 3]);
$wide = $narrow;
$wide['size'] = ['min' => [1, 1], 'max' => [8, 6], 'default' => [2, 2]];
$ok('widget_save: wider limits pass', $act('J-ALEX', 'widget_save', ['json' => json_encode($wide)])['ok']);

// ---- widget_delete ----
$r = $act('J-ALEX', 'widget_delete', ['id' => $id]);
$d = co_desk_read($db, 'alex');
$left = array_merge(...array_map(fn($p) => array_column($p['items'], 'type'), array_merge($d['pages']['pc'], $d['pages']['phone'])));
$ok('widget_delete: gone, its items left the desk, the rest stays', $r['ok'] && $act('J-ALEX', 'widget_list')['result']['items'] === []
    && !in_array("own/$id", $left, true) && in_array('todos', $left, true) && $d['rev'] === 2 && $r['result']['deskRev'] === 2);
$ok('widget_delete of an unknown id refused', !$act('J-ALEX', 'widget_delete', ['id' => 'w-000000000000'])['ok']);
$ok('desk_get and widget_list raise no app event', (static function () use ($db, $act): bool {
    $seq = static fn(): string => (string)($db->query("SELECT data FROM kv WHERE scope = 'env/alex' AND name = 'app-events'")->fetch_row()[0] ?? '');
    $n = $seq();
    $act('J-ALEX', 'desk_get');
    $act('J-ALEX', 'widget_list');
    return $n !== '' && $seq() === $n;
})());

echo $fail ? "FAILED: $fail\n" : "ALL OK\n";
exit($fail ? 1 : 0);
