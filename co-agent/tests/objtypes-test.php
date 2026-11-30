<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// provides.objects.kinds / linkTypes (modules-lib.php co_obj_types, Freedom F16b-5, SPEC §3.4a п. 3, 9a, 11) against a
// throwaway MariaDB (never production): the registry of the ENABLED modules plus the core's own link types, defensive
// reading of a bad declaration, the conflict of two modules on one link type, the narrowed plate (`generic`, level 1
// only), and the descriptions of the types met in an obj_about answer.
// Driver: python co-agent/tests/actions-test.py --test objtypes-test.php
declare(strict_types=1);
require __DIR__ . '/../web/agent/db-lib.php';
require __DIR__ . '/../web/agent/share-lib.php';
require __DIR__ . '/../web/agent/objstore-lib.php';

$db = co_db();
$fail = 0;
$ok = static function (string $name, bool $cond) use (&$fail): void {
    if (!$cond) $fail++;
    echo ($cond ? 'ok   ' : 'FAIL ') . $name . "\n";
};
$q = static fn(string $sql, array $p = []): array => co_obj_q($db, $sql, $p);
$mod = static function (string $id, int $enabled, array $man) use ($db): void {
    $st = $db->prepare("INSERT INTO modules (id, version, enabled, standard, manifest_json, files_json, installed_utc, updated_utc)
        VALUES (?, '1.0.0', ?, 1, ?, '{}', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE enabled = VALUES(enabled), manifest_json = VALUES(manifest_json)");
    $json = json_encode(['id' => $id] + $man, JSON_UNESCAPED_UNICODE);
    $st->bind_param('sis', $id, $enabled, $json);
    $st->execute();
};
$reg = static function () use ($db): array {
    co_modules($db, true);
    return co_obj_types($db, true);
};
$owner = ['myEnv' => 'owner', 'admin' => true];

// 1. the base table of the core: SPEC §3.4a п. 3.3 (every base type has titles and its inverse)
$core = $reg();
$ok('every base type is described by the core in en, ru and nl', count(array_filter(CO_OBJ_BASES, static fn($b) => isset($core['linkTypes'][$b]['title']['ru'], $core['linkTypes'][$b]['title']['nl'], $core['linkTypes'][$b]['title']['en']))) === count(CO_OBJ_BASES));
$ok('about / subject-of read each other', $core['linkTypes']['about']['inverseTitle'] === $core['linkTypes']['subject-of']['title']
    && $core['linkTypes']['subject-of']['inverseTitle'] === $core['linkTypes']['about']['title']);
$ok('same-as, knows, related are not directed', !$core['linkTypes']['same-as']['directed'] && !$core['linkTypes']['knows']['directed']
    && !$core['linkTypes']['related']['directed'] && $core['linkTypes']['about']['directed']);
$ok('posthumous types of the core are described too', ($core['linkTypes']['merged-into']['base'] ?? '') === 'replaced-by' && $core['kinds'] === []);

// 2. the modules' declarations
$gen = ['kind' => 'note', 'title' => ['en' => 'Note', 'ru' => 'Заметка'], 'icon' => '📝', 'plate' => 'generic'];
$att = ['type' => 'demo-objects.attached', 'base' => 'part-of', 'title' => ['en' => 'attached to', 'ru' => 'приложено к'],
    'inverseTitle' => ['en' => 'has attachment', 'ru' => 'есть вложение']];
$mod('demo-objects', 1, ['provides' => ['objects' => ['kinds' => [$gen, ['kind' => 'plain', 'title' => ['en' => 'Plain']]], 'linkTypes' => [$att]]]]);
$mod('demo-off', 0, ['provides' => ['objects' => ['kinds' => [['kind' => 'ghost', 'title' => ['en' => 'Ghost']]],
    'linkTypes' => [['type' => 'demo-off.ghosts', 'title' => ['en' => 'haunts'], 'inverseTitle' => ['en' => 'haunted by']]]]]]);
$r = $reg();
$k = $r['kinds']['demo-objects.note'] ?? null;
$ok('kind of an enabled module: title, icon, plate', $k !== null && $k['title']['ru'] === 'Заметка' && $k['icon'] === '📝' && $k['plate'] === 'generic' && $k['module'] === 'demo-objects');
$ok('plate without a value is default', ($r['kinds']['demo-objects.plain']['plate'] ?? '') === 'default' && array_key_exists('icon', $r['kinds']['demo-objects.plain']) && $r['kinds']['demo-objects.plain']['icon'] === null);
$l = $r['linkTypes']['demo-objects.attached'] ?? null;
$ok('link type of an enabled module: base, both titles, directed', $l !== null && $l['base'] === 'part-of' && $l['inverseTitle']['en'] === 'has attachment' && $l['directed'] === true && $l['module'] === 'demo-objects');
$ok('a switched-off module gives no types', !isset($r['kinds']['demo-off.ghost']) && !isset($r['linkTypes']['demo-off.ghosts']));
$q("UPDATE modules SET enabled = 1 WHERE id = 'demo-off'");
$ok('switched on: its types appear', isset($reg()['kinds']['demo-off.ghost']) && isset($reg()['linkTypes']['demo-off.ghosts']));
$q("UPDATE modules SET enabled = 0 WHERE id = 'demo-off'");
$ok('switched off again: gone', !isset($reg()['kinds']['demo-off.ghost']));

// 3. a declaration that slipped past the installer is read defensively
$mod('demo-bad', 1, ['provides' => ['objects' => [
    'kinds' => [['kind' => 'chat', 'title' => ['en' => 'Mine']], ['kind' => 'Upper', 'title' => ['en' => 'x']], ['kind' => 'nolang', 'title' => ['ru' => 'x']],
        ['kind' => 'longtitle', 'title' => ['en' => str_repeat('x', 61)]], ['kind' => 'wide', 'title' => ['en' => 'Wide'], 'plate' => 'full', 'icon' => 'ab'],
        ['kind' => 'fine', 'title' => ['en' => 'Fine', 'Russian' => 'x']]],
    'linkTypes' => [['type' => 'about', 'title' => ['en' => 'mine'], 'inverseTitle' => ['en' => 'mine']],
        ['type' => 'see-also', 'title' => ['en' => 'mine'], 'inverseTitle' => ['en' => 'mine']],
        ['type' => 'demo-bad.noinverse', 'title' => ['en' => 'x']],
        ['type' => 'demo-bad.undirected', 'directed' => false, 'base' => 'related', 'title' => ['en' => 'pairs with']],
        ['type' => 'demo-bad.badbase', 'base' => 'my-own', 'title' => ['en' => 'x'], 'inverseTitle' => ['en' => 'y']]]]]]);
$r = $reg();
$ok('a kind of the core, a bad name, no en, a long title: ignored', !isset($r['kinds']['demo-bad.chat']) && !isset($r['kinds']['demo-bad.Upper'])
    && !isset($r['kinds']['demo-bad.nolang']) && !isset($r['kinds']['demo-bad.longtitle']));
$ok('plate other than generic stays default, a bad icon is dropped', ($r['kinds']['demo-bad.wide']['plate'] ?? '') === 'default' && $r['kinds']['demo-bad.wide']['icon'] === null);
$ok('a title language that is no code is dropped', array_keys($r['kinds']['demo-bad.fine']['title'] ?? []) === ['en']);
$ok('a base type of the core cannot be redefined', $r['linkTypes']['about']['module'] === 'co' && $r['linkTypes']['about']['title']['en'] === 'about'
    && $r['linkTypes']['see-also']['module'] === 'co');
$ok('a directed type needs inverseTitle; undirected does not; a bad base is dropped',
    !isset($r['linkTypes']['demo-bad.noinverse']) && ($r['linkTypes']['demo-bad.undirected']['directed'] ?? true) === false
    && $r['linkTypes']['demo-bad.undirected']['inverseTitle'] === ['en' => 'pairs with'] && array_key_exists('base', $r['linkTypes']['demo-bad.badbase']) && $r['linkTypes']['demo-bad.badbase']['base'] === null);
$ok('the module id co belongs to the core', co_module_object_types(['id' => 'co', 'manifest' => ['provides' => ['objects' => ['kinds' => [$gen]]]]]) === ['kinds' => [], 'linkTypes' => []]);
$many = array_map(static fn($i) => ['kind' => "k$i", 'title' => ['en' => 'K']], range(1, 40));
$ok('at most 32 kinds are read', count(co_module_object_types(['id' => 'x', 'manifest' => ['provides' => ['objects' => ['kinds' => $many]]]])['kinds']) === 32);

// 4. a module's link type starts with its own id: nobody can take another module's or the core's type
$mod('demo-prefix', 1, ['provides' => ['objects' => ['linkTypes' => [
    ['type' => 'calendar.invite-for', 'title' => ['en' => 'x'], 'inverseTitle' => ['en' => 'y']],        // another module's prefix
    ['type' => 'co.app-for', 'title' => ['en' => 'x'], 'inverseTitle' => ['en' => 'y']],                 // the core's
    ['type' => 'demo-prefix.', 'title' => ['en' => 'x'], 'inverseTitle' => ['en' => 'y']],               // no name
    ['type' => "demo-prefix.nl\n", 'title' => ['en' => 'x'], 'inverseTitle' => ['en' => 'y']],           // trailing newline
    ['type' => "about\n", 'title' => ['en' => 'x'], 'inverseTitle' => ['en' => 'y']],
    ['type' => 'demo-prefix.mine', 'title' => ['en' => 'x'], 'inverseTitle' => ['en' => 'y']]],
    'kinds' => [['kind' => "chat\n", 'title' => ['en' => 'x']], ['kind' => "thing\n", 'title' => ['en' => 'x']], ['kind' => 'thing', 'title' => ['en' => 'x']]]]]]);
$r = $reg();
$ok('another module\'s prefix, co., an empty name and a trailing newline are not taken', !isset($r['linkTypes']['calendar.invite-for']) && ($r['linkTypes']['co.app-for']['module'] ?? '') === 'co' && ($r['linkTypes']['co.app-for']['title']['en'] ?? '') === 'App of the project'
    && !isset($r['linkTypes']['demo-prefix.']) && !isset($r['linkTypes']["demo-prefix.nl\n"]) && !isset($r['linkTypes']["about\n"]) && isset($r['linkTypes']['demo-prefix.mine']));
$ok('a kind with a trailing newline is no kind (neither is it a way round the core kinds)', !isset($r['kinds']["demo-prefix.chat\n"]) && !isset($r['kinds']["demo-prefix.thing\n"])
    && isset($r['kinds']['demo-prefix.thing']) && $r['kinds']['demo-prefix.thing']['kind'] === 'demo-prefix.thing');
$ok('the core\'s types stay with the core', $r['linkTypes']['about']['module'] === 'co');
$mod('demo-text', 1, ['provides' => ['objects' => ['kinds' => [
    ['kind' => 'bidi', 'title' => ['en' => "Note\u{202E}gnp"]], ['kind' => 'zwsp', 'title' => ['en' => "No\u{200B}te"]],
    ['kind' => 'okicon', 'title' => ['en' => 'Ok'], 'icon' => "👨\u{200D}👩"], ['kind' => 'zwicon', 'title' => ['en' => 'Z'], 'icon' => "\u{200B}"],
    ['kind' => 'bidiicon', 'title' => ['en' => 'B'], 'icon' => "\u{202E}📝"], ['kind' => 'nl', 'title' => ['en' => "Line\nbreak"]]]]]]);
$r = $reg();
$ok('control, bidi and zero-width characters in a title: the kind is dropped', !isset($r['kinds']['demo-text.bidi']) && !isset($r['kinds']['demo-text.zwsp']) && !isset($r['kinds']['demo-text.nl']));
$ok('an icon: a joiner sequence is fine, a bare zero-width space or a bidi mark is not', ($r['kinds']['demo-text.okicon']['icon'] ?? '') === "👨\u{200D}👩"
    && $r['kinds']['demo-text.zwicon']['icon'] === null && $r['kinds']['demo-text.bidiicon']['icon'] === null);
// obj_types by environment: the owner sees every enabled module, another person only those that work for them
$mod('demo-private', 1, ['envs' => ['owner'], 'provides' => ['objects' => ['kinds' => [['kind' => 'secret', 'title' => ['en' => 'Diagnosis']]]]]]);
$reg();
$own = co_obj_types_reply($db, null);
$sam = co_obj_types_reply($db, 'sam');
$ownerOf = co_obj_types_reply($db, 'owner');
$ok('obj_types: the owner sees a module of one environment, another person does not', isset($own['kinds']->{'demo-private.secret'}) && isset($ownerOf['kinds']->{'demo-private.secret'})
    && !isset($sam['kinds']->{'demo-private.secret'}) && isset($sam['kinds']->{'demo-objects.note'}) && isset($sam['linkTypes']->about));

// 5. the user op answer: the same for everybody, as objects
$a = co_obj_types_reply($db);
$ok('obj_types: kinds and linkTypes as JSON objects', json_encode($a) !== false && is_object($a['kinds']) && is_object($a['linkTypes'])
    && isset($a['linkTypes']->{'demo-objects.attached'}) && isset($a['kinds']->{'demo-objects.note'}));

// 6. the narrowed plate: level 1 only, only for a module's kind that says generic
$fake = static fn(string $module, string $kind): array => ['addr' => "aiwb://owner/$module/$kind/1", 'base' => "aiwb://owner/$module/$kind/1", 'env' => 'owner',
    'module' => $module, 'kind' => $kind, 'title' => 'Dentist, 12 May', 'live' => true];
$card = static fn(array $acc, array $r, int $lvl): array => co_obj_card($db, $acc, $r, null, $lvl);
$ok('generic kind, level 1: fn is the name of the kind', $card($owner, $fake('demo-objects', 'note'), 1)['fn'] === 'Note');
$ok('the language of the request, else en', $card($owner + ['lang' => 'ru'], $fake('demo-objects', 'note'), 1)['fn'] === 'Заметка'
    && $card($owner + ['lang' => 'nl'], $fake('demo-objects', 'note'), 1)['fn'] === 'Note');
$ok('level 2 and 3 are not changed', $card($owner, $fake('demo-objects', 'note'), 2)['fn'] === 'Dentist, 12 May' && $card($owner, $fake('demo-objects', 'note'), 3)['fn'] === 'Dentist, 12 May');
$ok('level 4 is not changed', $card($owner, $fake('demo-objects', 'note'), 4)['fn'] === 'Dentist, 12 May');
$ok('a default kind, an unknown kind and a core kind keep the name', $card($owner, $fake('demo-objects', 'plain'), 1)['fn'] === 'Dentist, 12 May'
    && $card($owner, $fake('demo-objects', 'nothing'), 1)['fn'] === 'Dentist, 12 May' && $card($owner, $fake('co', 'note'), 1)['fn'] === 'Dentist, 12 May');
$q("UPDATE modules SET enabled = 0 WHERE id = 'demo-objects'");
$reg();
$fnOff = $card($owner, $fake('demo-objects', 'note'), 1)['fn'];
$q("UPDATE modules SET enabled = 1 WHERE id = 'demo-objects'");
$reg();
$ok('a switched-off module no longer narrows (its objects are not served either)', $fnOff === 'Dentist, 12 May');

// 7. obj_about: the descriptions of the types met in the answer
$q("INSERT INTO projects (project_id, env, title, data, sha, synced_utc) VALUES ('P-own', 'owner', 'Mine', '{}', 'x', UTC_TIMESTAMP(3))");
$chat = static function (string $id, string $t) use ($q): string {
    $q("INSERT INTO chats (chat_id, project_id, title, created_utc, data, sha, synced_utc) VALUES (?, 'P-own', ?, '2026-11-20 10:00:00', '{}', 'x', UTC_TIMESTAMP(3))", [$id, $t]);
    $q("INSERT INTO events (event_id, chat_id, seq, type, data, sha, synced_utc) VALUES (?, ?, 1, 'user_message', '{}', 'x', UTC_TIMESTAMP(3))", ["E-$id", $id]);
    return co_obj_chat_addr('owner', $id);
};
$c1 = $chat('CHAT-ONE', 'One');
$c2 = $chat('CHAT-TWO', 'Two');
$c3 = $chat('CHAT-THREE', 'Three');
$c4 = $chat('CHAT-FOUR', 'Four');
co_obj_link_put($db, $owner, ['from' => $c1, 'to' => $c2, 'type' => 'demo-objects.unknown']);
co_obj_link_put($db, $owner, ['from' => $c1, 'to' => $c3, 'type' => 'about']);
co_obj_link_put($db, $owner, ['from' => $c2, 'to' => $c4, 'type' => 'demo-objects.attached']);
co_obj_link_put($db, $owner, ['from' => $c3, 'to' => $c4, 'type' => 'about']);
$about = co_obj_about($db, $owner, $c1);
$ok('types of an answer: the described link types met, nothing else', isset($about['types']['link']->{'about'}) && !isset($about['types']['link']->{'demo-objects.unknown'})
    && !isset($about['types']['link']->{'demo-off.ghosts'}) && !isset($about['types']['link']->{'demo-objects.attached'}));
$ok('kinds of the core are not in types.kind', (array)$about['types']['kind'] === []);
$deep = co_obj_about($db, $owner, $c1, 2);
// the described type is only on the link of the FIRST neighbour (next[0]); a merge that loses key 0 would drop it
$ok('depth 2: the types of the neighbours, also the first one', ($deep['next'][0]['links'][0]['type'] ?? '') === 'demo-objects.attached'
    && isset($deep['types']['link']->{'demo-objects.attached'}) && isset($deep['types']['link']->{'about'}));
$ok('the description has both titles and the module', ($deep['types']['link']->{'demo-objects.attached'}['inverseTitle']['ru'] ?? '') === 'есть вложение'
    && $deep['types']['link']->{'demo-objects.attached'}['module'] === 'demo-objects');
$ok('the answer is JSON', json_encode($deep) !== false && str_contains(json_encode($deep), '"types"'));
// a module's card in an answer (a stand-in card of the shape co_obj_about_link gives)
$t = co_obj_types_for($db, ['card' => ['addr' => 'aiwb://owner/demo-objects/note/7', 'kind' => 'note'], 'links' => [
    ['type' => 'demo-objects.attached', 'other' => ['addr' => 'aiwb://owner/demo-objects/plain/9']]]]);
$ok('kinds of the cards met: by module/kind', isset($t['kind']->{'demo-objects.note'}) && isset($t['kind']->{'demo-objects.plain'}) && count((array)$t['kind']) === 2);

echo $fail ? "FAILED: $fail\n" : "ALL OK\n";
exit($fail ? 1 : 0);
