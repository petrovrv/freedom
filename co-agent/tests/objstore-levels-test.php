<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// objstore-lib.php levels 1-3 (Freedom F16b-2, SPEC §3.4a п. 9a) against a throwaway MariaDB (never production): the
// closed door by a lawful path (the reader's own link), the book of a stone for its former readers, the level raised by
// the owner (obj_level), posthumous links of a stone, redirect_to and following it (rights on every step, cycles).
// Driver: python co-agent/tests/actions-test.py --test objstore-levels-test.php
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
$raises = static function (callable $f, string $cls): bool {
    try { $f(); return false; } catch (Throwable $e) { return $e instanceof $cls; }
};
$q = static fn(string $sql, array $p = []): array => co_obj_q($db, $sql, $p);

// owner, sam and alex are the household of the driver; zed is not a member
$owner = ['myEnv' => 'owner', 'admin' => true];
$sam = ['myEnv' => 'sam', 'admin' => false];
$alex = ['myEnv' => 'alex', 'admin' => false];
$zed = ['myEnv' => 'zed', 'admin' => false];
$level = static function (array $acc, string $a) use ($db): int {
    try {
        return co_obj_get($db, $acc, $a)['level'];
    } catch (CoObjNotFound) {
        return 0;
    }
};

$q("INSERT INTO projects (project_id, env, title, data, sha, synced_utc) VALUES
    ('P-own', 'owner', 'Mine', '{}', 'x', UTC_TIMESTAMP(3)), ('P-sam', 'sam', 'Sams', '{}', 'x', UTC_TIMESTAMP(3)),
    ('P-fam', 'owner', 'Family', '{\"family\":true}', 'x', UTC_TIMESTAMP(3))");
$chat = static function (string $id, string $p, string $t) use ($q): string {
    $q("INSERT INTO chats (chat_id, project_id, title, created_utc, data, sha, synced_utc) VALUES (?, ?, ?, '2026-11-20 10:00:00', '{}', 'x', UTC_TIMESTAMP(3))", [$id, $p, $t]);
    $q("INSERT INTO events (event_id, chat_id, seq, type, data, sha, synced_utc) VALUES (?, ?, 1, 'user_message', '{}', 'x', UTC_TIMESTAMP(3))", ["E-$id", $id]);
    return co_obj_chat_addr($p === 'P-sam' ? 'sam' : 'owner', $id);
};
$delete = static function (string $id, string $mode) use ($db): void {
    co_obj_write($db, static function () use ($db, $id, $mode): void {
        co_obj_tombstone_chat($db, $id, $mode, 'person:owner');
        co_obj_q($db, 'DELETE FROM events WHERE chat_id = ?', [$id]);
        co_obj_q($db, 'DELETE FROM chats WHERE chat_id = ?', [$id]);
        co_obj_q($db, "DELETE FROM shares WHERE kind = 'chat' AND target_id = ?", [$id]);
    });
};

// 1. the closed door: sam links a chat of their own to a chat the owner shared, the share is taken back
$plan = $chat('CHAT-PLAN', 'P-own', 'Trip plan');
$notes = $chat('CHAT-NOTES', 'P-sam', 'Sam notes');
$room = $chat('CHAT-ROOM', 'P-fam', 'Family room');
$mri = $chat('CHAT-MRI', 'P-own', 'MRI results');
share_set($db, 'chat', 'CHAT-PLAN', 'sam', 'viewer', 'test');
share_set($db, 'project', 'P-fam', 'sam', 'editor', 'test');
share_set($db, 'project', 'P-fam', 'alex', 'editor', 'test');
co_obj_link_put($db, $sam, ['from' => $notes, 'to' => $plan, 'type' => 'related']);
$q("DELETE FROM shares WHERE kind = 'chat' AND target_id = 'CHAT-PLAN'");
$d = co_obj_get($db, $sam, $plan);
$ok('unshared chat behind sam\'s own link: closed door, plate only', $d['level'] === 1 && $d['status'] === 'closed' && $d['fn'] === 'Trip plan'
    && !isset($d['note']) && !isset($d['place']) && !isset($d['custodian']) && !isset($d['rev']));
$ok('its message by the address alone: nothing (no lawful path to it)', $level($sam, $plan . '/msg/1') === 0);
$ls = co_obj_links($db, $sam, $notes)['links'];
$ok('sam\'s link does not break: the other end is the closed door', count($ls) === 1 && $ls[0]['other']['status'] === 'closed' && $ls[0]['other']['level'] === 1);
$ok('alex without a path: nothing', $level($alex, $plan) === 0);
$ok('zed (not a member) even with a link row: nothing', (static function () use ($q, $level, $zed, $plan): bool {
    $q("INSERT INTO links (id, env, from_hash, from_addr, to_hash, to_addr, type, base, by_who, rule, state, rev, deleted, at_utc, change_seq, updated_utc)
        VALUES ('lnk_ZED0000000000000000000000', 'zed', ?, ?, ?, ?, 'zed-link', NULL, 'person:zed', NULL, 'confirmed', 1, 0, UTC_TIMESTAMP(3), 999999, UTC_TIMESTAMP(3))",
        [co_obj_hash('aiwb://sam/co/chat/CHAT-NOTES'), 'aiwb://sam/co/chat/CHAT-NOTES', co_obj_hash($plan), $plan]);
    return $level($zed, $plan) === 0;
})());
$ok('a restricted job of sam: nothing', $level(['myEnv' => 'sam', 'admin' => false, 'scopeChat' => 'CHAT-NOTES'], $plan) === 0);
$ok('a plate does not list links', $raises(fn() => co_obj_links($db, $sam, $plan), CoObjNotFound::class));
$ok('a door takes no links', $raises(fn() => co_obj_link_put($db, $sam, ['from' => $notes, 'to' => $plan, 'type' => 'other']), CoObjNotFound::class));

// a link of another environment is no path (п. 9.5): the owner's link from the family room to the MRI chat
co_obj_link_put($db, $owner, ['from' => $room, 'to' => $mri, 'type' => 'related']);
$ok('owner\'s link in the family room: no door for sam, the link stays hidden', $level($sam, $mri) === 0 && co_obj_links($db, $sam, $room)['links'] === []);

// "secret" beats the path
co_obj_set_secret($db, $owner, $plan, true);
$ok('secret: sam\'s own link shows nothing', $level($sam, $plan) === 0 && co_obj_links($db, $sam, $notes)['links'] === []);
co_obj_set_secret($db, $owner, $plan, false);
$ok('mark cleared: the door is back', $level($sam, $plan) === 1);

// 2. the owner raises the level (obj_level)
$ok('raise for alex to links', co_obj_set_level($db, $owner, $mri, 'alex', 2)['result'] === 'updated');
$m = co_obj_get($db, $alex, $mri);
$ok('alex: level 2, custodian, no note', $m['level'] === 2 && $m['status'] === 'closed' && $m['custodian'] === [['env' => 'owner']] && !isset($m['note']));
$ok('alex lists the links of the raised door (each checked: the room is his)', count(co_obj_links($db, $alex, $mri)['links']) === 1);
$ok('sam not raised: nothing', $level($sam, $mri) === 0);
co_obj_set_level($db, $owner, $mri, '*', 3);
$b = co_obj_get($db, $sam, $mri);
$ok('household raised to book: sam sees note, not the project he cannot open', $b['level'] === 3 && $b['note'] === 'CO chat' && !isset($b['place']));
$ok('zed is no household', $level($zed, $mri) === 0);
$ok('a raise never gives full', $raises(fn() => co_obj_set_level($db, $owner, $mri, 'sam', 4), InvalidArgumentException::class));
$ok('only the owner\'s environment raises', $raises(fn() => co_obj_set_level($db, $sam, $room, 'alex', 2), CoObjForbidden::class));
$ok('not of a closed object', $raises(fn() => co_obj_set_level($db, $alex, $plan, 'sam', 2), CoObjNotFound::class));
$ok('only a member', $raises(fn() => co_obj_set_level($db, $owner, $mri, 'zed', 2), InvalidArgumentException::class));
co_obj_set_secret($db, $owner, $mri, true);
$ok('secret beats a raise', $level($sam, $mri) === 0 && $level($alex, $mri) === 0);
co_obj_set_secret($db, $owner, $mri, false);
co_obj_set_level($db, $owner, $mri, '*', 0);
$ok('raise for all taken away: alex keeps his own', $level($alex, $mri) === 2 && $level($sam, $mri) === 0);
co_obj_set_level($db, $owner, co_obj_project_addr('owner', 'P-own'), 'sam', 1);
$ok('a raise on the project reaches its chats', $level($sam, $mri) === 1 && $level($sam, $plan) === 1);
co_obj_set_level($db, $owner, co_obj_project_addr('owner', 'P-own'), 'sam', 0);
co_obj_set_level($db, $owner, $mri, 'alex', 0);

// 3. posthumous links and redirect_to
$old = $chat('CHAT-OLD', 'P-own', 'Old budget');
$new = $chat('CHAT-NEW', 'P-own', 'New budget');
$src = $chat('CHAT-SRC', 'P-own', 'Sources');
share_set($db, 'chat', 'CHAT-OLD', 'sam', 'viewer', 'test');
co_obj_link_put($db, $owner, ['from' => $old, 'to' => $new, 'type' => 'successor']);
co_obj_link_put($db, $owner, ['from' => $old, 'to' => $src, 'type' => 'see-also']);
co_obj_link_put($db, $owner, ['from' => $old, 'to' => $room, 'type' => 'related']);
// not kept (review F16b-2): a proposed link, an agent's link, a link of another environment - only what a person of the
// chat's environment set and confirmed stays
$raw = static function (string $id, string $env, string $from, string $to, string $type, string $by, string $state) use ($q): void {
    $q("INSERT INTO links (id, env, from_hash, from_addr, to_hash, to_addr, type, base, by_who, rule, state, rev, deleted, at_utc, change_seq, updated_utc)
        VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, NULL, ?, 1, 0, UTC_TIMESTAMP(3), ?, UTC_TIMESTAMP(3))",
        [$id, $env, co_obj_hash($from), $from, co_obj_hash($to), $to, $type, $by, $state, 900000 + crc32($id) % 1000]);
};
$raw('lnk_PROP0000000000000000000000', 'owner', $old, $mri, 'see-also', 'agent:x@JOB-1', 'proposed');
$raw('lnk_AGNT0000000000000000000000', 'owner', $old, $plan, 'derived-from', 'agent:x@JOB-1', 'confirmed');
$raw('lnk_OTHR0000000000000000000000', 'sam', $old, $notes, 'merged-into', 'person:sam', 'confirmed');
$delete('CHAT-OLD', 'plate');
$s = co_obj_get($db, $owner, $old);
$ok('stone for the owner: book with redirect_to, diedBy, place', $s['level'] === 3 && $s['status'] === 'tombstone'
    && ($s['redirect_to']['addr'] ?? '') === $new && $s['diedBy'] === 'person:owner' && ($s['place']['addr'] ?? '') === co_obj_project_addr('owner', 'P-own'));
$pl = co_obj_links($db, $owner, $old)['links'];
$ok('posthumous links stay (successor, see-also), the ordinary one is gone', array_column($pl, 'type') === ['successor', 'see-also']
    && array_column($pl, 'base') === ['replaced-by', 'related']);
$f = co_obj_get($db, $owner, $old, true);
$ok('follow: the live successor, via the stone', $f['status'] === 'live' && $f['addr'] === $new && $f['via'] === [$old]);
$ss = co_obj_get($db, $sam, $old);
$ok('sam (former reader): book; the closed successor as a plate through the stone', $ss['level'] === 3
    && ($ss['redirect_to']['status'] ?? '') === 'closed' && ($ss['redirect_to']['fn'] ?? '') === 'New budget');
$sl = co_obj_links($db, $sam, $old)['links'];
$ok('sam sees both posthumous links, the targets as plates', count($sl) === 2 && $sl[0]['other']['level'] === 1);
$fs = co_obj_get($db, $sam, $old, true);
$ok('sam follows to the closed door of the successor', $fs['status'] === 'closed' && $fs['addr'] === $new && $fs['via'] === [$old]);
co_obj_set_secret($db, $owner, $new, true);
$ss = co_obj_get($db, $sam, $old, true);
$ok('secret successor: no redirect_to and no link for sam, follow stays on the stone', !isset($ss['redirect_to']) && $ss['addr'] === $old
    && !isset($ss['via']) && count(co_obj_links($db, $sam, $old)['links']) === 1);
co_obj_set_secret($db, $owner, $new, false);
$ok('alex (never a reader, no path): nothing', $level($alex, $old) === 0);
// a plate-only reader of the stone: sam's own link to it after the share is gone from the readers' view
$q("UPDATE objects SET card_json = JSON_SET(card_json, '$.readers', JSON_ARRAY('owner')) WHERE addr = ?", [$old]);
co_obj_q($db, "INSERT INTO links (id, env, from_hash, from_addr, to_hash, to_addr, type, base, by_who, rule, state, rev, deleted, at_utc, change_seq, updated_utc)
    VALUES ('lnk_SAM0000000000000000000000', 'sam', ?, ?, ?, ?, 'related', 'related', 'person:sam', NULL, 'confirmed', 1, 0, UTC_TIMESTAMP(3), 999998, UTC_TIMESTAMP(3))",
    [co_obj_hash($notes), $notes, co_obj_hash($old), $old]);
$p = co_obj_get($db, $sam, $old);
$ok('not a former reader, own link: plate of the stone with redirect_to, no links', $p['level'] === 1 && isset($p['redirect_to'])
    && $raises(fn() => co_obj_links($db, $sam, $old), CoObjNotFound::class));
$ok('the posthumous links are not shown to a plate reader through the target either', (static function () use ($db, $sam, $new): bool {
    share_set($db, 'chat', 'CHAT-NEW', 'sam', 'viewer', 'test');
    $r = array_filter(co_obj_links($db, $sam, $new)['links'], static fn($l) => $l['type'] === 'successor');
    co_obj_q($db, "DELETE FROM shares WHERE kind = 'chat' AND target_id = 'CHAT-NEW'");
    return $r === [];
})());

// writing posthumous links on a stone
$merged = $chat('CHAT-MERGED', 'P-own', 'All budgets');
$ok('an ordinary link from a stone is refused', $raises(fn() => co_obj_link_put($db, $owner, ['from' => $old, 'to' => $merged, 'type' => 'related']), InvalidArgumentException::class));
$ok('sam may not write on the stone', $raises(fn() => co_obj_link_put($db, $sam, ['from' => $old, 'to' => $merged, 'type' => 'see-also']), CoObjNotFound::class));
$mi = co_obj_link_put($db, $owner, ['from' => $old, 'to' => $merged, 'type' => 'merged-into']);
$row = co_obj_row($db, $old);
$ok('merged-into: redirect_to and reason merged', $mi['link']['base'] === 'replaced-by' && $row['redirect_to'] === $merged && $row['reason'] === 'merged');
co_obj_link_change($db, $owner, $mi['link']['id'], 'delete', null);
$row = co_obj_row($db, $old);
$ok('merged-into deleted: back to the successor, reason deleted', $row['redirect_to'] === $new && $row['reason'] === 'deleted');
$ok('posthumous link of a message is refused (stone of a chat only)', $raises(fn() => co_obj_link_put($db, $owner, ['from' => $old . '/msg/1', 'to' => $merged, 'type' => 'see-also']), CoObjNotFound::class)
    || $raises(fn() => co_obj_link_put($db, $owner, ['from' => $old . '/msg/1', 'to' => $merged, 'type' => 'see-also']), CoObjForbidden::class));

$ok('obj_level is a core op of db.php (not a module op)', (bool)preg_match("/'obj_about', 'obj_level'\]/", (string)file_get_contents(__DIR__ . '/../web/agent/db.php')));
$ok('a raise on a chat does not reach its messages', (static function () use ($db, $owner, $mri, $level, $alex): bool {
    co_obj_set_level($db, $owner, $mri, 'alex', 1);
    $r = $level($alex, $mri) === 1 && $level($alex, $mri . '/msg/1') === 0 && $level($alex, $mri . '/msg/2') === 0;
    co_obj_set_level($db, $owner, $mri, 'alex', 0);
    return $r;
})());

// a cycle of stones and the step limit
$x = $chat('CHAT-X', 'P-own', 'X');
$y = $chat('CHAT-Y', 'P-own', 'Y');
co_obj_link_put($db, $owner, ['from' => $x, 'to' => $y, 'type' => 'successor']);
co_obj_link_put($db, $owner, ['from' => $y, 'to' => $x, 'type' => 'successor']);
$delete('CHAT-X', 'plate');
$delete('CHAT-Y', 'plate');
$c = co_obj_get($db, $owner, $x, true);
$ok('cycle X -> Y -> X stops on Y', $c['addr'] === $y && $c['via'] === [$x]);
$prev = null;
$first = null;
for ($i = 0; $i < 20; $i++) {
    $a = $chat("CHAT-L$i", 'P-own', "L$i");
    $first ??= $a;
    if ($prev !== null) co_obj_link_put($db, $owner, ['from' => $prev[0], 'to' => $a, 'type' => 'successor']);
    $prev = [$a, "CHAT-L$i"];
}
for ($i = 0; $i < 19; $i++) $delete("CHAT-L$i", 'plate');
$c = co_obj_get($db, $owner, $first, true);
$ok('a chain of 19 stones stops after 16 steps, still a stone', count($c['via']) === 16 && $c['status'] === 'tombstone');

// erase keeps nothing
$e = $chat('CHAT-E', 'P-own', 'Erase');
co_obj_link_put($db, $owner, ['from' => $e, 'to' => $new, 'type' => 'successor']);
$delete('CHAT-E', 'erase');
$ok('erase: no posthumous link, no redirect', co_obj_q($db, 'SELECT COUNT(*) n FROM links WHERE from_addr = ? AND deleted = 0', [$e])[0]['n'] == 0
    && co_obj_row($db, $e)['redirect_to'] === null && $level($owner, $e) === 0);

// a raise on a chat survives its deletion
$k = $chat('CHAT-K', 'P-own', 'Kept raise');
co_obj_set_level($db, $owner, $k, 'alex', 2);
$delete('CHAT-K', 'plate');
$ok('raised level kept by the stone', $level($alex, $k) === 2);

// 5. F16b-3: a card in a message ([[card aiwb://…]] in an answer the reader may read) is a lawful path: the plate, no more
$priv = $chat('CHAT-PRIV', 'P-own', 'Private plans');
$samc = $chat('CHAT-SAMC', 'P-sam', 'Sam chat');
$ownm = $chat('CHAT-OWNM', 'P-own', 'Owner only');
$msg = static function (string $chatId, int $seq, string $type, string $text) use ($q): void {
    $q("INSERT INTO events (event_id, chat_id, seq, type, text, data, sha, synced_utc) VALUES (?, ?, ?, ?, ?, '{}', 'x', UTC_TIMESTAMP(3))", ["E-$chatId-$seq", $chatId, $seq, $type, $text]);
};
$ghost = 'aiwb://owner/co/chat/CHAT-GHOST';
$msg('CHAT-SAMC', 2, 'assistant_message', "Look:\n\n[[card $priv]]\n\n[[card $ghost]]\n\n[[card $priv/msg/1]]");
$msg('CHAT-SAMC', 3, 'assistant_message', 'No marker here, only ' . $priv);
$msg('CHAT-SAMC', 4, 'user_message', "[[card $priv]]");
$msg('CHAT-OWNM', 2, 'assistant_message', "[[card $priv]]");
$msg('CHAT-SAMC', 5, 'assistant_message', '[[card aiwb://owner/co/chat/CHAT-%50RIV]]');
$via = static fn(array $acc, string $a, mixed $v): int => (static function () use ($db, $acc, $a, $v): int {
    try { return co_obj_get($db, $acc, $a, false, $v)['level']; } catch (CoObjNotFound) { return 0; }
})();
$ok('no card path: sam sees nothing of the private chat', $level($sam, $priv) === 0);
$d = co_obj_get($db, $sam, $priv, false, ['chatId' => 'CHAT-SAMC', 'seq' => 2]);
$ok('card in a readable answer: the plate (closed door, name only)', $d['level'] === 1 && $d['status'] === 'closed' && $d['fn'] === 'Private plans'
    && !isset($d['note']) && !isset($d['place']) && !isset($d['custodian']) && !isset($d['rev']));
$ok('seq as a numeric string', $via($sam, $priv, ['chatId' => 'CHAT-SAMC', 'seq' => '2']) === 1);
$ok('the marker is compared by the normalized address', $via($sam, $priv, ['chatId' => 'CHAT-SAMC', 'seq' => 5]) === 1);
$ok('an answer without the marker (the bare address only): nothing', $via($sam, $priv, ['chatId' => 'CHAT-SAMC', 'seq' => 3]) === 0);
$ok('a user message with the marker: nothing', $via($sam, $priv, ['chatId' => 'CHAT-SAMC', 'seq' => 4]) === 0);
$ok('a message sam cannot read: nothing', $via($sam, $priv, ['chatId' => 'CHAT-OWNM', 'seq' => 2]) === 0);
$ok('alex cannot use sam\'s message', $via($alex, $priv, ['chatId' => 'CHAT-SAMC', 'seq' => 2]) === 0);
$ok('a message address in the marker gets no path', $via($sam, $priv . '/msg/1', ['chatId' => 'CHAT-SAMC', 'seq' => 2]) === 0);
$ok('a missing message / chat / bad via: nothing', $via($sam, $priv, ['chatId' => 'CHAT-SAMC', 'seq' => 99]) === 0
    && $via($sam, $priv, ['chatId' => 'CHAT-NONE', 'seq' => 2]) === 0 && $via($sam, $priv, ['chatId' => 'CHAT-SAMC', 'seq' => 0]) === 0
    && $via($sam, $priv, ['chatId' => ['x'], 'seq' => 2]) === 0 && $via($sam, $priv, 'CHAT-SAMC/2') === 0 && $via($sam, $priv, null) === 0);
$ok('a missing address with a marker: the same as level 0', $raises(fn() => co_obj_get($db, $sam, $ghost, false, ['chatId' => 'CHAT-SAMC', 'seq' => 2]), CoObjNotFound::class)
    && $raises(fn() => co_obj_get($db, $sam, $ghost), CoObjNotFound::class));
$ok('a restricted job of sam: nothing', $via(['myEnv' => 'sam', 'admin' => false, 'scopeChat' => 'CHAT-SAMC'], $priv, ['chatId' => 'CHAT-SAMC', 'seq' => 2]) === 0);
$ok('zed (not a member) reading nothing of it: nothing', $via($zed, $priv, ['chatId' => 'CHAT-SAMC', 'seq' => 2]) === 0);
co_obj_set_secret($db, $owner, $priv, true);
$ok('secret beats the card path', $via($sam, $priv, ['chatId' => 'CHAT-SAMC', 'seq' => 2]) === 0);
co_obj_set_secret($db, $owner, $priv, false);
$ok('the path gives the plate only, never more than level 1', co_obj_get($db, $owner, $priv, false, ['chatId' => 'CHAT-SAMC', 'seq' => 2])['level'] === 4
    && $via($sam, $priv, ['chatId' => 'CHAT-SAMC', 'seq' => 2]) === 1);

echo $fail ? "FAILED: $fail\n" : "ALL OK\n";
exit($fail ? 1 : 0);
