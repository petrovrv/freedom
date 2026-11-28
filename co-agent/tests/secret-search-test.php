<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// F16a-2 "secret" (SPEC §3.4a п. 9a.2) outside the cards: a secret chat or project of another environment stays out of
// the chat search (aiwb-chat find, CO Web search and its owner's preview of an env), the secretary's related hints, the
// status lists, family rooms and their pushes - even when it is shared. Against a throwaway MariaDB (never production).
// Driver: python co-agent/tests/actions-test.py --test secret-search-test.php
declare(strict_types=1);
require __DIR__ . '/../web/agent/db-lib.php';
require __DIR__ . '/../web/agent/share-lib.php';
require __DIR__ . '/../web/agent/objstore-lib.php';
require __DIR__ . '/../web/agent/dossier-lib.php';
require __DIR__ . '/../web/agent/search-lib.php';
require __DIR__ . '/../web/agent/family-lib.php';

$db = co_db();
$fail = 0;
$ok = static function (string $name, bool $cond) use (&$fail): void {
    if (!$cond) $fail++;
    echo ($cond ? 'ok   ' : 'FAIL ') . $name . "\n";
};
$q = static fn(string $sql, array $p = []): array => co_search_q($db, $sql, $p);

foreach (['events', 'protocol', 'chats', 'projects', 'shares', 'objects', 'modules'] as $t) $db->query("DELETE FROM $t");
co_modules($db, true);

// owner: project P-o (shared with sam) with chats CHAT-A (plain) and CHAT-B (to be secret); a second project
// (shared, to be secret as a whole) with CHAT-X; a family project P-f with the room CHAT-F (shared)
$px = 'P-x';
$q("INSERT INTO projects (project_id, env, title, data, sha, synced_utc) VALUES
    ('P-o', 'owner', 'Open', '{}', 'x', UTC_TIMESTAMP(3)), (?, 'owner', 'Hidden project', '{}', 'x', UTC_TIMESTAMP(3)),
    ('P-f', 'owner', 'Family', '{\"family\":true}', 'x', UTC_TIMESTAMP(3))", [$px]);
$q("INSERT INTO chats (chat_id, project_id, title, created_utc, updated_utc, data, sha, synced_utc) VALUES
    ('CHAT-A', 'P-o', 'Plain zeppelin', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), '{}', 'x', UTC_TIMESTAMP(3)),
    ('CHAT-B', 'P-o', 'Secret zeppelin', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), '{}', 'x', UTC_TIMESTAMP(3)),
    ('CHAT-X', ?, 'Project zeppelin', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), '{}', 'x', UTC_TIMESTAMP(3)),
    ('CHAT-F', 'P-f', 'Family room', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), '{\"family\":true}', 'x', UTC_TIMESTAMP(3))", [$px]);
foreach (['CHAT-A', 'CHAT-B', 'CHAT-X', 'CHAT-F'] as $i => $c) {
    $q("INSERT INTO events (event_id, chat_id, seq, type, text, data, sha, synced_utc) VALUES (?, ?, 1, 'assistant_message', ?, '{}', 'x', UTC_TIMESTAMP(3))",
        ["E$i", $c, 'The zeppelin hangar near Friedrichshafen needs a new mooring mast for the airship?']);
    $q("INSERT INTO protocol (chat_id, entry_no, section, text, msg_seq, created_utc, updated_utc) VALUES (?, 1, 'facts', ?, 1, UTC_TIMESTAMP(), UTC_TIMESTAMP())",
        [$c, 'Zeppelin hangar Friedrichshafen mooring mast airship decision']);
}
share_set($db, 'project', 'P-o', 'sam', 'viewer', 'test');
share_set($db, 'project', $px, 'sam', 'viewer', 'test');
share_set($db, 'project', 'P-f', 'sam', 'editor', 'test');

$owner = ['myEnv' => 'owner', 'admin' => true];
$find = static fn(string $env): array => array_column(co_search_find($db, ['q' => 'zeppelin hangar', 'env' => $env, 'limit' => 30])['chats'], 'chatId');
$related = static fn(string $env, ?string $reader = null): array => array_values(array_unique(array_column(
    co_related_candidates($db, $env, 'zeppelin hangar Friedrichshafen mooring mast airship', 'CHAT-NONE', null, $reader), 'chatId')));
$visible = static function (string $reader, bool $secretAware = true) use ($db, $q): array {
    $sql = 'SELECT c.chat_id FROM chats c JOIN projects p ON p.project_id = c.project_id WHERE '
        . ($secretAware ? share_visible_sql('p', 'c', $db, $reader) : share_visible_sql('p', 'c')) . ' ORDER BY c.chat_id';
    return array_column($q($sql, [$reader, $reader, $reader]), 'chat_id');
};

// before any mark: sam sees all four, nothing hidden
$ok('no marks: hidden sets empty', share_secret_hidden($db, 'sam') === ['chats' => [], 'projects' => []] && share_secret_sql($db, 'sam') === '');
$ok('no marks: sam finds every shared chat', count(array_intersect($find('sam'), ['CHAT-A', 'CHAT-B', 'CHAT-X', 'CHAT-F'])) === 4);
$ok('no marks: family room listed for sam', array_column(co_family_list($db, 'sam'), 'chatId') === ['CHAT-F']);

co_obj_set_secret($db, $owner, 'aiwb://owner/co/chat/CHAT-B', true);
co_obj_set_secret($db, $owner, co_obj_project_addr('owner', $px), true);
co_obj_set_secret($db, $owner, 'aiwb://owner/co/chat/CHAT-F', true);

$h = share_secret_hidden($db, 'sam');
$ok('hidden set: secret chats and the secret project', isset($h['chats']['CHAT-B'], $h['chats']['CHAT-F'], $h['projects'][$px]) && count($h['chats']) === 2);
$ok('hidden set: nothing of its own for the owner', share_secret_hidden($db, 'owner') === ['chats' => [], 'projects' => []]);
$ok('visibility fragment: sam keeps only the plain chat', $visible('sam') === ['CHAT-A']);
$ok('visibility fragment without a reader stays as before', $visible('sam', false) === ['CHAT-A', 'CHAT-B', 'CHAT-F', 'CHAT-X']);
$ok('visibility fragment: the owner keeps all own chats', $visible('owner') === ['CHAT-A', 'CHAT-B', 'CHAT-F', 'CHAT-X']);

$f = $find('sam');
$ok('find (aiwb-chat): sam gets the plain chat', in_array('CHAT-A', $f, true));
$ok('find (aiwb-chat): no secret chat, no chat of a secret project, no secret room', !array_intersect($f, ['CHAT-B', 'CHAT-X', 'CHAT-F']));
$ok('find (aiwb-chat): the owner still finds own secret chats', count(array_intersect($find('owner'), ['CHAT-A', 'CHAT-B', 'CHAT-X', 'CHAT-F'])) === 4);

$ok('related: sam gets hints only from the plain chat', $related('sam') === ['CHAT-A']);
$ok('related: the owner gets hints from own secret chats', count(array_intersect($related('owner'), ['CHAT-B', 'CHAT-X'])) === 2);
$ok('related: the owner previewing sam (reader owner) - own chats count', count(array_intersect($related('sam', 'owner'), ['CHAT-B', 'CHAT-X'])) === 2);

// CO Web search of an env (op search_chats): the owner of the installation previewing sam's env does not see sam's secrets
$q("INSERT INTO projects (project_id, env, title, data, sha, synced_utc) VALUES ('P-s', 'sam', 'Sams', '{}', 'x', UTC_TIMESTAMP(3))");
$q("INSERT INTO chats (chat_id, project_id, title, created_utc, updated_utc, data, sha, synced_utc) VALUES
    ('CHAT-S1', 'P-s', 'Sams zeppelin', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), '{}', 'x', UTC_TIMESTAMP(3)),
    ('CHAT-S2', 'P-s', 'Sams secret zeppelin', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), '{}', 'x', UTC_TIMESTAMP(3))");
co_obj_set_secret($db, ['myEnv' => 'sam', 'admin' => false], 'aiwb://sam/co/chat/CHAT-S2', true);
$q("INSERT INTO events (event_id, chat_id, seq, type, text, data, sha, synced_utc) VALUES ('ES2', 'CHAT-S2', 1, 'user_message', 'zeppelin hangar again', '{}', 'x', UTC_TIMESTAMP(3))");
$scope = static fn(string $reader): array => ['sql' => 'p.env = ? AND p.archived = 0' . share_secret_sql($db, $reader), 'params' => ['sam']];
$all = static fn(string $reader): array => array_column($q('SELECT c.chat_id FROM chats c JOIN projects p ON p.project_id = c.project_id
    WHERE p.env = ? AND p.archived = 0' . share_secret_sql($db, $reader) . ' ORDER BY c.chat_id', ['sam']), 'chat_id');
$ok('search_chats list: the owner previewing sam gets no secret of sam', $all('owner') === ['CHAT-S1']);
$ok('search_chats list: sam sees own secret chat', $all('sam') === ['CHAT-S1', 'CHAT-S2']);
$ok('search_chats hits: the owner previewing sam gets no secret of sam',
    !isset(co_search_chats($db, 'sam', $scope('owner'), 'zeppelin hangar')['chats']['CHAT-S2']));
$ok('search_chats hits: sam finds own secret chat', isset(co_search_chats($db, 'sam', $scope('sam'), 'zeppelin hangar')['chats']['CHAT-S2']));

// family: a secret room of the owner is not sam's room any more, gets no push to sam, sam's state has no room
$ok('family list: secret room left out for sam', co_family_list($db, 'sam') === []);
$ok('family list: the owner keeps the room', array_column(co_family_list($db, 'owner'), 'chatId') === ['CHAT-F']);
$chat = co_family_chat($db, 'CHAT-F');
$ok('family members: only the owner while the room is secret', co_family_members($db, 'CHAT-F', $chat) === ['owner']);
$pushed = [];
$push = static function (callable $match, array $msg, string $tag) use (&$pushed): void {
    foreach (['owner', 'sam'] as $e) if ($match(['env' => $e])) $pushed[] = $e;
};
co_family_notify($db, [['type' => 'user_message', 'chatId' => 'CHAT-F', 'text' => 'hi', 'author' => 'owner@example.test']], 'owner', $push);
$ok('family push: none to sam from a secret room', $pushed === []);
$st = co_family_state($db, 'sam', 'sam@example.test');
$ok('family state: sam gets no secret room', $st['chat'] === null);
co_obj_set_secret($db, $owner, co_obj_project_addr('owner', 'P-f'), true);
$st = co_family_state($db, 'sam', 'sam@example.test');
$ok('family state: no secret family project for sam either', $st['project'] === null && $st['chat'] === null);
co_obj_set_secret($db, $owner, co_obj_project_addr('owner', 'P-f'), false);
co_obj_set_secret($db, $owner, 'aiwb://owner/co/chat/CHAT-F', false);
$ok('family list: room back for sam once the mark is cleared', array_column(co_family_list($db, 'sam'), 'chatId') === ['CHAT-F']);
$ok('family members: sam back once the mark is cleared', co_family_members($db, 'CHAT-F', $chat) === ['owner', 'sam']);

// fail closed: a database error other than "no table objects" is not taken for "nothing is secret"
$db->query('RENAME TABLE objects TO objects_off');
$ok('no table objects (before schema 29): nothing hidden', share_secret_hidden($db, 'sam') === ['chats' => [], 'projects' => []]);
$db->query('RENAME TABLE objects_off TO objects');
$db->query('ALTER TABLE objects CHANGE secret secret_off TINYINT(1) NOT NULL DEFAULT 0');
$threw = false;
try { share_secret_hidden($db, 'sam'); } catch (mysqli_sql_exception) { $threw = true; }
$ok('other database error: raised, not an empty hidden set', $threw);
$threw = false;
try { share_secret($db, 'owner', 'co', 'chat', 'CHAT-B'); } catch (mysqli_sql_exception) { $threw = true; }
$ok('other database error: share_secret raises too', $threw);
$db->query('ALTER TABLE objects CHANGE secret_off secret TINYINT(1) NOT NULL DEFAULT 0');

echo $fail === 0 ? "ALL OK\n" : "$fail FAILED\n";
exit($fail === 0 ? 0 : 1);
