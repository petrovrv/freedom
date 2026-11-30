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

$ok('obj_level is a core op of db.php (not a module op)', (bool)preg_match("/'obj_about', 'obj_level'(?:, 'obj_[a-z_]+')*\]/", (string)file_get_contents(__DIR__ . '/../web/agent/db.php')));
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

// 5. F16b-3: a card in a message ([[card aiwb://…]] in an answer an agent job wrote, which the reader may read) is a lawful
// path: the plate, no more. A client writes events itself, so only an answer the server wrote for a job (data.answerOf =
// {env, job}, set by co_db_put($in, true) from finalize) counts, for what that job's environment could open in full
$priv = $chat('CHAT-PRIV', 'P-own', 'Private plans');
$shr = $chat('CHAT-SHR', 'P-own', 'Shared with sam');
$samc = $chat('CHAT-SAMC', 'P-sam', 'Sam chat');
$ownm = $chat('CHAT-OWNM', 'P-own', 'Owner only');
share_set($db, 'chat', 'CHAT-SHR', 'sam', 'editor', 'test');
$job = static function (string $id, string $env, string $chatId, string $request = '{}') use ($q): void {
    $q("INSERT INTO jobs (job_id, env, chat_id, state, request, sha, synced_utc) VALUES (?, ?, ?, 'completed', ?, 'x', UTC_TIMESTAMP(3))", [$id, $env, $chatId, $request]);
};
$job('JOB-OWN', 'owner', 'CHAT-SHR');
$job('JOB-RES', 'owner', 'CHAT-SHR', '{"restricted":true}');
$job('JOB-SAM', 'sam', 'CHAT-SAMC');
$job('JOB-OTHER', 'owner', 'CHAT-OWNM');
$seqOf = 10;
// an answer as a client puts it ($server false) or as finalize does ($server true)
$answer = static function (string $chatId, string $text, ?array $writer, bool $server, ?string $jobId = null, string $type = 'assistant_message') use ($db, &$seqOf): int {
    $seq = ++$seqOf;
    $ev = ['eventId' => "E-W$seq", 'chatId' => $chatId, 'branchId' => 'BR-root', 'sequence' => $seq, 'type' => $type, 'jobId' => $jobId, 'text' => $text];
    if ($writer !== null) $ev['answerOf'] = $writer;
    co_db_put(['events' => [$ev]], $server);
    return $seq;
};
$marker = static fn(string $a): string => "Look:\n\n[[card $a]]\n\nDone.";
$via = static fn(array $acc, string $a, mixed $v): int => (static function () use ($db, $acc, $a, $v): int {
    try { return co_obj_get($db, $acc, $a, false, $v)['level']; } catch (CoObjNotFound) { return 0; }
})();
$on = static fn(string $chatId, int $seq): array => ['chatId' => $chatId, 'seq' => $seq];
$writerOf = static fn(int $seq): mixed => co_obj_q($db, "SELECT JSON_EXTRACT(data, '\$.answerOf') AS w FROM events WHERE event_id = ?", ["E-W$seq"])[0]['w'];
$wo = ['env' => 'owner', 'job' => 'JOB-OWN'];

$ok('no card path: sam sees nothing of the private chat', $level($sam, $priv) === 0);
$s1 = $answer('CHAT-SHR', $marker($priv), $wo, true);
$d = co_obj_get($db, $sam, $priv, false, $on('CHAT-SHR', $s1));
$ok('answer of the owner\'s job in a chat sam reads, card of a chat sam cannot see: the plate (closed door, name only)',
    $d['level'] === 1 && $d['status'] === 'closed' && $d['fn'] === 'Private plans'
    && !isset($d['note']) && !isset($d['place']) && !isset($d['custodian']) && !isset($d['rev']));
$ok('the server wrote answerOf', json_decode((string)$writerOf($s1), true) === $wo);
$ok('seq as a numeric string, the marker compared by the normalized address',
    $via($sam, $priv, ['chatId' => 'CHAT-SHR', 'seq' => (string)$s1]) === 1
    && $via($sam, $priv, $on('CHAT-SHR', $answer('CHAT-SHR', $marker('aiwb://owner/co/chat/CHAT-%50RIV'), $wo, true))) === 1);
$ok('the owner still sees it in full; the path never gives more than the plate', co_obj_get($db, $owner, $priv, false, $on('CHAT-SHR', $s1))['level'] === 4);
$ok('alex does not read that chat: nothing', $via($alex, $priv, $on('CHAT-SHR', $s1)) === 0);
$ok('zed (not a member): nothing', $via($zed, $priv, $on('CHAT-SHR', $s1)) === 0);

// a client cannot make an answer count
$s2 = $answer('CHAT-SHR', $marker($priv), $wo, false, 'JOB-OWN'); // attack: a client\'s own "answer" naming the owner\'s job and writer
$ok('put drops a client\'s answerOf', $writerOf($s2) === null && $via($sam, $priv, $on('CHAT-SHR', $s2)) === 0);
$s3 = $answer('CHAT-SHR', $marker($priv), null, false, null);
$ok('an answer a person wrote (no job, no answerOf): nothing', $via($sam, $priv, $on('CHAT-SHR', $s3)) === 0);
$s4 = $answer('CHAT-SAMC', $marker($priv), ['env' => 'sam', 'job' => 'JOB-SAM'], false, 'JOB-SAM');
$ok('sam\'s own answer in his own chat: nothing', $via($sam, $priv, $on('CHAT-SAMC', $s4)) === 0);
$s5 = $answer('CHAT-SAMC', $marker($priv), ['env' => 'sam', 'job' => 'JOB-SAM'], true);
$ok('even a server-written answer of sam\'s job: the job could not open the private chat itself', $via($sam, $priv, $on('CHAT-SAMC', $s5)) === 0);
$old = $answer('CHAT-SHR', $marker($priv), null, true);
$ok('an old event without answerOf: nothing', $via($sam, $priv, $on('CHAT-SHR', $old)) === 0);
// forged answerOf values (server-side values that do not match a real job of this chat and environment)
foreach ([['env' => 'owner', 'job' => 'JOB-NONE'], ['env' => 'owner', 'job' => 'JOB-OTHER'], ['env' => 'sam', 'job' => 'JOB-OWN'], ['env' => 'owner'], ['job' => 'JOB-OWN'], ['env' => ['owner'], 'job' => 'JOB-OWN']] as $i => $w) {
    $ok("answerOf that does not match its job #$i: nothing", $via($sam, $priv, $on('CHAT-SHR', $answer('CHAT-SHR', $marker($priv), $w, true))) === 0);
}
// a client rewriting a server\'s answer: answerOf stays only while the text is the server\'s
$e = ['eventId' => "E-W$s1", 'chatId' => 'CHAT-SHR', 'branchId' => 'BR-root', 'sequence' => $s1, 'type' => 'assistant_message', 'jobId' => null, 'text' => $marker($priv)];
co_db_put(['events' => [$e]]);
$ok('a client\'s re-put of the same answer keeps the server\'s answerOf', $via($sam, $priv, $on('CHAT-SHR', $s1)) === 1);
co_db_put(['events' => [['text' => $marker($ghost = 'aiwb://owner/co/chat/CHAT-GHOST') . ' edited'] + $e]]);
$ok('an edited text drops answerOf', $writerOf($s1) === null && $via($sam, $priv, $on('CHAT-SHR', $s1)) === 0);

// a job queued restricted (a shared chat) sees only its own chat: no path to anything else
$sr = $answer('CHAT-SHR', $marker($priv), ['env' => 'owner', 'job' => 'JOB-RES'], true);
$ok('answer of a restricted job: nothing outside its chat', $via($sam, $priv, $on('CHAT-SHR', $sr)) === 0);
// the rule of the markers: a paragraph of its own, outside code
$ok('marker in a ``` block: nothing', $via($sam, $priv, $on('CHAT-SHR', $answer('CHAT-SHR', "```\n[[card $priv]]\n```", $wo, true))) === 0);
$ok('marker in an unclosed fence: nothing', $via($sam, $priv, $on('CHAT-SHR', $answer('CHAT-SHR', "text\n\n~~~\n\n[[card $priv]]\n", $wo, true))) === 0);
$ok('marker after a closed fence: the plate', $via($sam, $priv, $on('CHAT-SHR', $answer('CHAT-SHR', "```\ncode\n```\n\n[[card $priv]]", $wo, true))) === 1);
$ok('marker inside a line, a list item, a quote, indented code: nothing',
    $via($sam, $priv, $on('CHAT-SHR', $answer('CHAT-SHR', "see [[card $priv]] here", $wo, true))) === 0
    && $via($sam, $priv, $on('CHAT-SHR', $answer('CHAT-SHR', "- [[card $priv]]", $wo, true))) === 0
    && $via($sam, $priv, $on('CHAT-SHR', $answer('CHAT-SHR', "> [[card $priv]]", $wo, true))) === 0
    && $via($sam, $priv, $on('CHAT-SHR', $answer('CHAT-SHR', "text\n\n    [[card $priv]]\n", $wo, true))) === 0
    && $via($sam, $priv, $on('CHAT-SHR', $answer('CHAT-SHR', "before\n[[card $priv]]\nafter", $wo, true))) === 0);
$ok('the bare address in an answer: nothing', $via($sam, $priv, $on('CHAT-SHR', $answer('CHAT-SHR', "only $priv here", $wo, true))) === 0);
// the client draws 3 cards (MAX_CARDS): the server takes 3 markers, duplicates once (by the normalized address)
$d1 = 'aiwb://owner/co/chat/CHAT-D1';
$d2 = 'aiwb://owner/co/chat/CHAT-D2';
$d3 = 'aiwb://owner/co/chat/CHAT-D3';
$cards = static fn(array $as): string => implode("\n\n", array_map(static fn($a) => "[[card $a]]", $as));
$ok('the 4th marker gets no path', $via($sam, $priv, $on('CHAT-SHR', $answer('CHAT-SHR', $cards([$d1, $d2, $d3, $priv]), $wo, true))) === 0);
$ok('the 3rd marker does', $via($sam, $priv, $on('CHAT-SHR', $answer('CHAT-SHR', $cards([$d1, $d2, $priv]), $wo, true))) === 1);
$ok('duplicates count once (by the normalized address): the 4th line is the 3rd card',
    $via($sam, $priv, $on('CHAT-SHR', $answer('CHAT-SHR', $cards([$d1, $d1, 'aiwb://owner/co/chat/CHAT-%44' . '1', $d2, $priv]), $wo, true))) === 1);
$ok('a user message with the marker: nothing', $via($sam, $priv, $on('CHAT-SHR', $answer('CHAT-SHR', $marker($priv), $wo, true, null, 'user_message'))) === 0);
$ok('a message address in the marker gets no path', $via($sam, $priv . '/msg/1', $on('CHAT-SHR', $answer('CHAT-SHR', $marker($priv . '/msg/1'), $wo, true))) === 0);
$s6 = $answer('CHAT-SHR', $marker($priv), $wo, true);
$ok('a message sam cannot read: nothing', $via($sam, $priv, $on('CHAT-OWNM', $answer('CHAT-OWNM', $marker($priv), ['env' => 'owner', 'job' => 'JOB-OTHER'], true))) === 0);
$ok('a missing message / chat / bad via: nothing', $via($sam, $priv, $on('CHAT-SHR', 9999)) === 0
    && $via($sam, $priv, $on('CHAT-NONE', 2)) === 0 && $via($sam, $priv, $on('CHAT-SHR', 0)) === 0
    && $via($sam, $priv, ['chatId' => ['x'], 'seq' => 2]) === 0 && $via($sam, $priv, 'CHAT-SHR/2') === 0 && $via($sam, $priv, null) === 0);
$s7 = $answer('CHAT-SHR', $marker($ghost) . "\n\n[[card $priv]]", $wo, true);
$ok('a missing address with a marker: the same as level 0', $raises(fn() => co_obj_get($db, $sam, $ghost, false, $on('CHAT-SHR', $s7)), CoObjNotFound::class)
    && $raises(fn() => co_obj_get($db, $sam, $ghost), CoObjNotFound::class));
$ok('a restricted job of sam: nothing', $via(['myEnv' => 'sam', 'admin' => false, 'scopeChat' => 'CHAT-SAMC'], $priv, $on('CHAT-SHR', $s6)) === 0);
$ok('the path works with a second marker in the answer', $via($sam, $priv, $on('CHAT-SHR', $s7)) === 1);
co_obj_set_secret($db, $owner, $priv, true);
$ok('secret beats the card path', $via($sam, $priv, $on('CHAT-SHR', $s6)) === 0);
co_obj_set_secret($db, $owner, $priv, false);
$ok('mark cleared: the plate is back', $via($sam, $priv, $on('CHAT-SHR', $s6)) === 1);

echo $fail ? "FAILED: $fail\n" : "ALL OK\n";
exit($fail ? 1 : 0);
