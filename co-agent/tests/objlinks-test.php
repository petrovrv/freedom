<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// objlinks-lib.php (schema 30, Freedom F16c, SPEC §3.4a п. 3.6-3.7, 4.4, 9a) against a throwaway MariaDB (never production): the
// secretary's proposed links (facts only, idempotent, private chats only, a "no" never comes back), the weight of a link
// (person raises, agent does not, cron fades proposed links, confirmed ones stay), and "everything about X" (rights of the reader,
// level 0 = no object, home keepers to ask, nothing of a home address kept here).
// Driver: python co-agent/tests/actions-test.py --test objlinks-test.php
declare(strict_types=1);
require __DIR__ . '/../web/agent/db-lib.php';
require __DIR__ . '/../web/agent/share-lib.php';
require __DIR__ . '/../web/agent/objstore-lib.php';
require __DIR__ . '/../web/agent/objlinks-lib.php';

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

$q("INSERT INTO projects (project_id, env, title, data, sha, synced_utc) VALUES
    ('P-own', 'owner', 'Mine', '{}', 'x', UTC_TIMESTAMP(3)), ('P-own2', 'owner', 'Mine too', '{}', 'x', UTC_TIMESTAMP(3)),
    ('P-sam', 'sam', 'Sams', '{}', 'x', UTC_TIMESTAMP(3))");
$chat = static function (string $id, string $p, string $title, ?string $summary = null, string $data = '{}') use ($q): string {
    $q("INSERT INTO chats (chat_id, project_id, title, summary, created_utc, data, sha, synced_utc) VALUES (?, ?, ?, ?, '2026-11-20 10:00:00', ?, 'x', UTC_TIMESTAMP(3))", [$id, $p, $title, $summary, $data]);
    $q("INSERT INTO events (event_id, chat_id, seq, type, data, sha, synced_utc) VALUES (?, ?, 1, 'user_message', '{}', 'x', UTC_TIMESTAMP(3))", ["E-$id", $id]);
    return co_obj_chat_addr($p === 'P-sam' ? 'sam' : 'owner', $id);
};
$entry = static function (string $chatId, int $no, string $text) use ($q): void {
    $q("INSERT INTO protocol (chat_id, entry_no, section, text, msg_seq, created_utc, updated_utc) VALUES (?, ?, 'fact', ?, 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))", [$chatId, $no, $text]);
};
$links = static fn(): array => $q('SELECT * FROM links ORDER BY at_utc, id');
$secLinks = static fn(): array => $q("SELECT * FROM links WHERE by_who = 'secretary' ORDER BY id");
$sec = static fn(string $id): array => co_obj_secretary_chat($db, $id);

// A is the chat the secretary works on; B shares three rare words with it, C one; PARENT started A as a subtask
$a = $chat('CHAT-A', 'P-own', 'Zorbulax rollout', 'Quenderin and tamarix notes of the zorbulax rollout.');
$b = $chat('CHAT-B', 'P-own', 'Old plan');
$c = $chat('CHAT-C', 'P-own', 'Other plan');
$parent = $chat('CHAT-PARENT', 'P-own', 'Parent');
$other = $chat('CHAT-OTHERPROJ', 'P-own2', 'Another project');
$samChat = $chat('CHAT-SAM', 'P-sam', 'Sam chat');
$entry('CHAT-B', 1, 'zorbulax quenderin tamarix cutover agreed');
$entry('CHAT-C', 1, 'zorbulax was mentioned once');
$entry('CHAT-OTHERPROJ', 1, 'quenderin was also a word of another project');
for ($i = 1; $i <= 60; $i++) $entry('CHAT-NOISE', $i, "routine note number $i about plumbing heating ventilation and cabling variant$i");
$q("INSERT INTO job_stats (job_id, chat_id, parent_chat_id, outcome, job_sha, built_utc) VALUES ('J1', 'CHAT-A', 'CHAT-PARENT', 'completed', 'x', UTC_TIMESTAMP(3)),
    ('J2', 'CHAT-A', 'CHAT-SAM', 'completed', 'x', UTC_TIMESTAMP(3))");

// 1. the secretary
$r = $sec('CHAT-A');
$ok('two proposals: the subtask parent and the related chat of the same project', count($r['added']) === 2 && $r['skipped'] === null);
$l = $secLinks();
$byType = array_column($l, null, 'type');
$ok('subtask: part-of base, rule secretary.subtask', ($byType['co.subtask-of']['to_addr'] ?? '') === $parent && $byType['co.subtask-of']['base'] === 'part-of'
    && $byType['co.subtask-of']['rule'] === 'secretary.subtask');
$ok('related chat B: related base, rule secretary.related-chat', ($byType['related']['to_addr'] ?? '') === $b && $byType['related']['base'] === 'related'
    && $byType['related']['rule'] === 'secretary.related-chat');
$ok('every proposal: by secretary, state proposed, weight 0.5, env of the chat, from the chat', count(array_filter($l, static fn($x) => $x['by_who'] === 'secretary' && $x['state'] === 'proposed'
    && abs((float)$x['w'] - 0.5) < 1e-9 && $x['env'] === 'owner' && $x['from_addr'] === 'aiwb://owner/co/chat/CHAT-A' && (int)$x['deleted'] === 0)) === 2);
$ok('one rare word (C), another project (OTHERPROJ) and another environment (SAM) are not proposed', !in_array($c, array_column($l, 'to_addr'), true)
    && !in_array($other, array_column($l, 'to_addr'), true) && !in_array($samChat, array_column($l, 'to_addr'), true));
$ok('only addresses of this keeper: nothing of the home', count(array_filter($l, static fn($x) => !str_starts_with($x['to_addr'], 'aiwb://owner/co/'))) === 0);
$seq1 = $q('SELECT MAX(change_seq) AS m FROM links')[0]['m'];
$r = $sec('CHAT-A');
$ok('second run: idempotent, nothing added, no new sequence number', $r['added'] === [] && count($secLinks()) === 2 && $q('SELECT MAX(change_seq) AS m FROM links')[0]['m'] === $seq1);
$r = $sec('CHAT-B');
$ok('the other direction (B → A): the pair already has a link, nothing added', $r['added'] === [] && count($secLinks()) === 2);

// 2. a person says no: the link is not offered again, deleted or not
$lb = $byType['related'];
$res = co_obj_link_change($db, $owner, $lb['id'], 'rejected', null);
$ok('reject: state rejected', $res['link']['state'] === 'rejected');
$sec('CHAT-A');
$ok('a rejected link does not come back (no new row, not revived)', count($secLinks()) === 2 && $q('SELECT state FROM links WHERE id = ?', [$lb['id']])[0]['state'] === 'rejected');
$q("UPDATE links SET deleted = 1 WHERE id = ?", [$lb['id']]);
$sec('CHAT-A');
$ok('even a deleted row blocks the pair', count($secLinks()) === 2);
$q("UPDATE links SET deleted = 0 WHERE id = ?", [$lb['id']]);

// 3. who the secretary does not touch
$s = $chat('CHAT-SECRET', 'P-own', 'Zorbulax secret', 'Quenderin tamarix zorbulax private.');
$entry('CHAT-SECRET', 1, 'zorbulax quenderin tamarix secret entry');
$q("INSERT INTO job_stats (job_id, chat_id, parent_chat_id, outcome, job_sha, built_utc) VALUES ('J3', 'CHAT-SECRET', 'CHAT-PARENT', 'completed', 'x', UTC_TIMESTAMP(3))");
co_obj_set_secret($db, $owner, $s, true);
$ok('a secret chat: no proposals from it', $sec('CHAT-SECRET')['added'] === [] && !$q("SELECT 1 FROM links WHERE from_addr = ?", [$s]));
$d = $chat('CHAT-D', 'P-own', 'Zorbulax draft', 'Quenderin tamarix zorbulax draft.');
$entry('CHAT-D', 1, 'zorbulax quenderin tamarix draft');
$q("INSERT INTO job_stats (job_id, chat_id, parent_chat_id, outcome, job_sha, built_utc) VALUES ('J4', 'CHAT-D', 'CHAT-SECRET', 'completed', 'x', UTC_TIMESTAMP(3))");
$sec('CHAT-D');
$ok('a secret chat is not a target either (parent and related)', !in_array($s, array_column($q("SELECT to_addr FROM links WHERE from_addr = ?", [$d]), 'to_addr'), true));
co_obj_set_secret($db, $owner, $s, false);
$e = $chat('CHAT-E', 'P-own', 'Zorbulax shared', 'Quenderin tamarix zorbulax shared.');
share_set($db, 'chat', 'CHAT-E', 'sam', 'viewer', 'test');
$ok('a shared chat: no proposals from it', $sec('CHAT-E')['added'] === []);
$f = $chat('CHAT-F', 'P-own', 'Family room', 'Quenderin tamarix zorbulax room.', json_encode(['family' => true]));
$ok('a family room: no proposals from it', $sec('CHAT-F')['added'] === []);
$g = $chat('CHAT-G', 'P-own', 'Zorbulax of a shared project', 'Quenderin tamarix zorbulax project.');
$q("INSERT INTO projects (project_id, env, title, data, sha, synced_utc) VALUES ('P-shared', 'owner', 'Shared', '{}', 'x', UTC_TIMESTAMP(3))");
$h = $chat('CHAT-H', 'P-shared', 'Inside a shared project', 'Quenderin tamarix zorbulax project.');
share_set($db, 'project', 'P-shared', 'sam', 'viewer', 'test');
$ok('a chat of a shared project: no proposals from it', $sec('CHAT-H')['added'] === []);
$ok('a chat that does not exist: skipped', $sec('CHAT-NONE')['skipped'] === 'no chat');
$q("INSERT INTO job_stats (job_id, chat_id, parent_chat_id, outcome, job_sha, built_utc) VALUES ('J5', 'CHAT-G', 'CHAT-PARENT', 'completed', 'x', UTC_TIMESTAMP(3))");
co_obj_tombstone_chat($db, 'CHAT-PARENT', 'keep', 'owner');
$q("DELETE FROM chats WHERE chat_id = 'CHAT-PARENT'");
$before = count($secLinks());
$sec('CHAT-G');
$ok('a deleted chat (stone) is not a target: nothing was added from G', count($secLinks()) === $before && !$q("SELECT 1 FROM links WHERE from_addr = ?", [$g]));
$ok('sam may not list the links of the owner chat at all', $raises(fn() => co_obj_links($db, $sam, $a), CoObjNotFound::class));

// 4. weight: a person's own link weighs 1, confirmation lifts, a click raises, the agent does not
$p1 = co_obj_link_put($db, $owner, ['from' => $a, 'to' => $c, 'type' => 'related']);
$ok('a person\'s link: confirmed, weight 1', $p1['link']['state'] === 'confirmed' && (float)$p1['link']['w'] === 1.0);
$subtask = $byType['co.subtask-of'];
$w = static fn(string $id): float => (float)$q('SELECT w FROM links WHERE id = ?', [$id])[0]['w'];
$rev0 = (int)$q('SELECT rev FROM links WHERE id = ?', [$subtask['id']])[0]['rev'];
$seq0 = $q('SELECT change_seq FROM links WHERE id = ?', [$subtask['id']])[0]['change_seq'];
$ok('a click through the link by the owner raises a proposed link by one step', co_obj_link_use($db, $owner, $a, $parent)['raised'] === 1 && abs($w($subtask['id']) - 0.65) < 1e-9);
$ok('the other direction counts too', co_obj_link_use($db, $owner, $parent, $a)['raised'] === 1 && abs($w($subtask['id']) - 0.8) < 1e-9);
$ok('the weight moves no revision and no change sequence', (int)$q('SELECT rev FROM links WHERE id = ?', [$subtask['id']])[0]['rev'] === $rev0
    && $q('SELECT change_seq FROM links WHERE id = ?', [$subtask['id']])[0]['change_seq'] === $seq0);
co_obj_link_use($db, $owner, $a, $parent);
co_obj_link_use($db, $owner, $a, $parent);
$ok('the weight stops at 1 and the link stays proposed', abs($w($subtask['id']) - 1.0) < 1e-9 && $q('SELECT state FROM links WHERE id = ?', [$subtask['id']])[0]['state'] === 'proposed');
$ok('a click through a rejected or a confirmed link raises nothing', co_obj_link_use($db, $owner, $a, $b)['raised'] === 0 && co_obj_link_use($db, $owner, $a, $c)['raised'] === 0);
$ok('a click through an address of nowhere: not_found', $raises(fn() => co_obj_link_use($db, $owner, $a, 'aiwb://owner/concierge-mail/thread/a.b'), CoObjNotFound::class));
// a proposed link of the owner, clicked by another environment, is not theirs to raise
$q("UPDATE links SET w = 0.5 WHERE id = ?", [$subtask['id']]);
$ok('another environment\'s click raises nothing', co_obj_link_use($db, $sam, $a, $parent)['raised'] === 0 && abs($w($subtask['id']) - 0.5) < 1e-9);
// the agent reads (search, about, get) and never raises a weight
$accJob = ['myEnv' => 'owner', 'admin' => false, 'scopeChat' => null];
$snap = $q('SELECT id, w, w_utc FROM links ORDER BY id');
co_obj_search($db, $accJob, $a, 2, 50);
co_obj_about($db, $accJob, $a, 2, 50);
co_obj_get($db, $accJob, $parent);
$ok('agent reads leave every weight alone', $q('SELECT id, w, w_utc FROM links ORDER BY id') == $snap);
// confirmation by the person lifts to 1
$res = co_obj_link_change($db, $owner, $subtask['id'], 'confirmed', null);
$ok('confirm: state confirmed, weight 1', $res['link']['state'] === 'confirmed' && (float)$res['link']['w'] === 1.0 && abs($w($subtask['id']) - 1.0) < 1e-9);

// 5. fade (cron): proposed and unused only
$q("INSERT INTO links (id, env, from_hash, from_addr, to_hash, to_addr, type, base, by_who, rule, state, rev, deleted, at_utc, change_seq, updated_utc, w, w_utc)
    VALUES ('lnk_FADE000000000000000000001', 'owner', ?, ?, ?, ?, 'related', 'related', 'secretary', 'secretary.related-chat', 'proposed', 1, 0, UTC_TIMESTAMP(3) - INTERVAL 20 DAY, 9000, UTC_TIMESTAMP(3), 0.5, UTC_TIMESTAMP(3) - INTERVAL 10 DAY)",
    [hash('sha256', $c), $c, hash('sha256', $d), $d]);
$q("INSERT INTO links (id, env, from_hash, from_addr, to_hash, to_addr, type, base, by_who, rule, state, rev, deleted, at_utc, change_seq, updated_utc, w, w_utc)
    VALUES ('lnk_FADE000000000000000000002', 'owner', ?, ?, ?, ?, 'related', 'related', 'secretary', 'secretary.related-chat', 'proposed', 1, 0, UTC_TIMESTAMP(3), 9001, UTC_TIMESTAMP(3), 0.5, UTC_TIMESTAMP(3) - INTERVAL 1 DAY)",
    [hash('sha256', $d), $d, hash('sha256', $b), $b]);
$q("UPDATE links SET w = 0.5, w_utc = UTC_TIMESTAMP(3) - INTERVAL 30 DAY WHERE id = ?", [$lb['id']]);  // rejected, old
$q("UPDATE links SET w_utc = UTC_TIMESTAMP(3) - INTERVAL 30 DAY WHERE id = ?", [$subtask['id']]);     // confirmed, old
$n = co_obj_links_fade($db, true);
$ok('fade: only the old proposed link lost a step', $n === 1 && abs($w('lnk_FADE000000000000000000001') - 0.4) < 1e-9 && abs($w('lnk_FADE000000000000000000002') - 0.5) < 1e-9);
$ok('fade: confirmed and rejected keep their weight', abs($w($subtask['id']) - 1.0) < 1e-9 && abs($w($lb['id']) - 0.5) < 1e-9);
$ok('fade: throttled to once a day', co_obj_links_fade($db) === 0);
$ok('fade: no row deleted, no revision moved', (int)$q('SELECT deleted FROM links WHERE id = ?', ['lnk_FADE000000000000000000001'])[0]['deleted'] === 0
    && (int)$q('SELECT rev FROM links WHERE id = ?', ['lnk_FADE000000000000000000001'])[0]['rev'] === 1 && (int)$q('SELECT change_seq FROM links WHERE id = ?', ['lnk_FADE000000000000000000001'])[0]['change_seq'] === 9000);
for ($i = 0; $i < 8; $i++) {
    $q("UPDATE links SET w_utc = UTC_TIMESTAMP(3) - INTERVAL 30 DAY WHERE id = 'lnk_FADE000000000000000000001'");
    co_obj_links_fade($db, true);
}
$ok('fade: not below the floor', abs($w('lnk_FADE000000000000000000001') - CO_OBJ_W_FLOOR) < 1e-9);
$q("UPDATE links SET w = 0.2, w_utc = UTC_TIMESTAMP(3) - INTERVAL 30 DAY WHERE id = 'lnk_FADE000000000000000000001'");
co_obj_link_use($db, $owner, $c, $d);
$ok('a click lifts a faded link again', abs($w('lnk_FADE000000000000000000001') - 0.35) < 1e-9);

// 6. everything about X: rights of the reader
$q("UPDATE links SET w = 0.9 WHERE by_who = 'secretary' AND state = 'proposed' AND w > 0.5 AND id <> 'lnk_FADE000000000000000000001'");
$res = co_obj_search($db, $accJob, $a, 1, 50);
$ok('search: the card at level 4 and the links of this keeper, none of them rejected', $res['card']['level'] === 4 && $res['x']['keeper'] === 'co'
    && count(array_filter($res['links'], static fn($x) => $x['state'] === 'rejected')) === 0 && count($res['links']) >= 2);
$ws = array_map(static fn($x) => (float)$x['w'], $res['links']);
$sorted = $ws;
rsort($sorted);
$ok('search: heaviest first (w in every link)', $ws === $sorted && !in_array(null, $ws, true));
$resD = co_obj_search($db, $accJob, $d, 1, 50);
$ok('search: proposed links say so (state proposed, by secretary, weight below 1)', count(array_filter($resD['links'], static fn($x) => $x['state'] === 'proposed' && $x['by'] === 'secretary' && $x['w'] < 1)) === 2);
$res = co_obj_search($db, $accJob, $parent, 1, 50);
$ok('search: a stone is found by what it keeps (its card, no foreign links)', isset($res['card']) && $res['x']['keeper'] === 'co');
// level 0 = no object
$ok('level 0 (no access): not_found', $raises(fn() => co_obj_search($db, ['myEnv' => 'sam', 'admin' => false, 'scopeChat' => null], $a), CoObjNotFound::class));
$ok('a missing chat: the same not_found', $raises(fn() => co_obj_search($db, $accJob, co_obj_chat_addr('owner', 'CHAT-NOPE')), CoObjNotFound::class));
$ok('a secret chat for another member: not_found', (static function () use ($db, $owner, $s, $raises): bool {
    co_obj_set_secret($db, $owner, $s, true);
    $r = $raises(fn() => co_obj_search($db, ['myEnv' => 'sam', 'admin' => false, 'scopeChat' => null], $s), CoObjNotFound::class);
    co_obj_set_secret($db, $owner, $s, false);
    return $r;
})());
$ok('the admin of the installation does not read a member\'s chat through search', $raises(fn() => co_obj_search($db, ['myEnv' => 'owner', 'admin' => false, 'scopeChat' => null], $samChat), CoObjNotFound::class));
$ok('a restricted job: only its own chat', $raises(fn() => co_obj_search($db, ['myEnv' => 'owner', 'admin' => false, 'scopeChat' => 'CHAT-B'], $a), CoObjNotFound::class)
    && co_obj_search($db, ['myEnv' => 'owner', 'admin' => false, 'scopeChat' => 'CHAT-A'], $a)['card']['level'] === 4);
$ok('a restricted job sees none of the links that lead out of its chat', co_obj_search($db, ['myEnv' => 'owner', 'admin' => false, 'scopeChat' => 'CHAT-A'], $a)['links'] === []);
// a family member with a viewer share of the chat sees the chat, but a link only if the other end is open to them too
share_set($db, 'chat', 'CHAT-A', 'sam', 'viewer', 'test');
$res = co_obj_search($db, ['myEnv' => 'sam', 'admin' => false, 'scopeChat' => null], $a, 1, 50);
$ok('a member with a share: the card, but links to chats they cannot open are hidden', $res['card']['level'] === 4 && count(array_filter($res['links'], static fn($x) => in_array($x['other']['addr'], [$parent, $b, $c, $d], true))) === 0);
share_set($db, 'chat', 'CHAT-C', 'sam', 'viewer', 'test');
$res = co_obj_search($db, ['myEnv' => 'sam', 'admin' => false, 'scopeChat' => null], $a, 1, 50);
$ok('... and the link shows once the other end is open to them (the owner\'s link, both ends visible)', count(array_filter($res['links'], static fn($x) => $x['other']['addr'] === $c)) === 1);
share_delete_target($db, 'chat', 'CHAT-C');
share_delete_target($db, 'chat', 'CHAT-A');
// level 1 (a plate): no links
co_obj_set_level($db, $owner, $b, 'sam', 1);
$res = co_obj_search($db, ['myEnv' => 'sam', 'admin' => false, 'scopeChat' => null], $b, 1, 50);
$ok('level 1 (raised plate): the card is a plate, no links', $res['card']['level'] === 1 && $res['links'] === []);

// 7. home keepers and an address of the home
$mod = static function (string $id, int $enabled, array $man) use ($db): void {
    $st = $db->prepare("INSERT INTO modules (id, version, enabled, standard, manifest_json, files_json, installed_utc, updated_utc) VALUES (?, '1.0.0', ?, 1, ?, '{}', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))");
    $json = json_encode(['id' => $id] + $man);
    $st->bind_param('sis', $id, $enabled, $json);
    $st->execute();
};
$home = ['requires' => ['modules' => ['carrier']], 'provides' => ['objects' => ['keeper' => 'carrier']]];
$mod('carrier', 1, []);
$mod('concierge-mail', 1, $home);
$mod('calendar', 1, $home + ['envs' => ['owner']]);
$mod('photos', 0, $home);
$mod('geo', 1, []);
co_modules($db, true);
$tables = static fn(): array => [$q('SELECT COUNT(*) AS n FROM links')[0]['n'], $q('SELECT COUNT(*) AS n FROM objects')[0]['n'], $q('SELECT COUNT(*) AS n FROM kv')[0]['n'], $q('SELECT COUNT(*) AS n FROM job_events')[0]['n']];
$t0 = $tables();
$mail = 'aiwb://owner/concierge-mail/thread/0123456789ab.18c4f00aa/msg/3';
$res = co_obj_search($db, $accJob, $mail);
$mods = array_column($res['keepers'], 'module');
sort($mods);
$ok('home address: no card, no links, only the keeper', $res['card'] === null && $res['links'] === [] && $res['x']['keeper'] === 'home' && $res['x']['reach'] === true);
$ok('keepers: the home modules the person has on (carrier-only, off and server-only modules are not there)', $mods === ['calendar', 'concierge-mail']);
$ok('keepers carry their prefix and carrier, not an object', $res['keepers'][0]['prefix'] === 'aiwb://owner/' . $res['keepers'][0]['module'] . '/' && $res['keepers'][0]['via'] === 'carrier');
$ok('the object part of a home address is not in the answer', !str_contains(json_encode($res), '0123456789ab') && !str_contains(json_encode($res), '18c4f00aa'));
$ok('nothing was written for it: links, objects, kv, job_events as before', $tables() === $t0);
$res = co_obj_search($db, $accJob, $a);
$ok('a co address also lists the keepers', count($res['keepers']) === 2);
$res = co_obj_search($db, ['myEnv' => 'sam', 'admin' => false, 'scopeChat' => null], 'aiwb://owner/concierge-mail/thread/x.y');
$ok('mail of another environment: answered as an unknown module (no keeper, no reach), the keepers list is the reader\'s own', $res['x']['keeper'] === null && $res['x']['reach'] === false
    && !isset($res['x']['via']) && array_column($res['keepers'], 'module') === ['concierge-mail']);
$ok('an unknown module: nobody, still no error and no card', co_obj_search($db, $accJob, 'aiwb://owner/nope/x/1')['x']['keeper'] === null);
$ok('a bad address: 400', $raises(fn() => co_obj_search($db, $accJob, 'https://example.org/x'), InvalidArgumentException::class));

// 8. a restricted job (shared chat) gets no keepers and no home answer
$accR = ['myEnv' => 'owner', 'admin' => false, 'scopeChat' => 'CHAT-A'];
$res = co_obj_search($db, $accR, $a);
$ok('restricted job: keepers are empty', $res['keepers'] === [] && $res['x']['keeper'] === 'co');
$res = co_obj_search($db, $accR, $mail);
$ok('restricted job, own mail address: answered as an unknown module, no keepers', $res['x']['keeper'] === null && $res['x']['reach'] === false && $res['keepers'] === []);

// 9. order by weight above the limit, rejected ones do not eat the quota, an honest more
$hub = $chat('CHAT-HUB', 'P-own', 'Hub');
$leaf = [];
for ($i = 1; $i <= 6; $i++) $leaf[$i] = $chat("CHAT-LEAF$i", 'P-own', "Leaf $i");
$rawLink = static function (string $id, string $from, string $to, string $state, float $w, int $seq) use ($q): void {
    $q("INSERT INTO links (id, env, from_hash, from_addr, to_hash, to_addr, type, base, by_who, rule, state, rev, deleted, at_utc, change_seq, updated_utc, w, w_utc)
        VALUES (?, 'owner', ?, ?, ?, ?, 'related', 'related', 'secretary', 'secretary.related-chat', ?, 1, 0, UTC_TIMESTAMP(3), ?, UTC_TIMESTAMP(3), ?, UTC_TIMESTAMP(3))",
        [$id, hash('sha256', $from), $from, hash('sha256', $to), $to, $state, $seq, $w]);
};
// oldest sequence number = the heaviest; the first two (in sequence order) are rejected
$rawLink('lnk_ORDER00000000000000000001', $hub, $leaf[1], 'rejected', 0.5, 10000);
$rawLink('lnk_ORDER00000000000000000002', $hub, $leaf[2], 'rejected', 0.5, 10001);
$rawLink('lnk_ORDER00000000000000000003', $hub, $leaf[3], 'proposed', 0.3, 10002);
$rawLink('lnk_ORDER00000000000000000004', $hub, $leaf[4], 'proposed', 0.5, 10003);
$rawLink('lnk_ORDER00000000000000000005', $hub, $leaf[5], 'proposed', 0.2, 10004);
$rawLink('lnk_ORDER00000000000000000006', $hub, $leaf[6], 'confirmed', 1.0, 10005);
$res = co_obj_search($db, $accJob, $hub, 1, 2);
$ok('limit 2 of 4 live links: the two heaviest (1.0, 0.5), not the two oldest, more = true', array_column($res['links'], 'w') === [1.0, 0.5] && $res['more'] === true);
$res = co_obj_search($db, $accJob, $hub, 1, 3);
$ok('limit 3: 1.0, 0.5, 0.3 - the rejected links did not eat the quota, more = true', array_column($res['links'], 'w') === [1.0, 0.5, 0.3] && $res['more'] === true);
$res = co_obj_search($db, $accJob, $hub, 1, 4);
$ok('limit 4: all live links, more = false, none rejected', count($res['links']) === 4 && $res['more'] === false
    && count(array_filter($res['links'], static fn($x) => $x['state'] === 'rejected')) === 0);
$res = co_obj_search($db, $accJob, $hub, 2, 2);
$ok('depth 2 keeps working with the ranked links', count($res['links']) === 2 && isset($res['next']));

// 10. limits of the secretary
$many = $chat('CHAT-MANY', 'P-own', 'Many proposals');
for ($i = 1; $i <= CO_OBJ_SECRETARY_MAX_PER_CHAT; $i++) {
    $t = $chat("CHAT-FULL$i", 'P-own', "Full $i");
    $rawLink(sprintf('lnk_FULL%022d', $i), $many, $t, 'proposed', 0.5, 11000 + $i);
}
$q("INSERT INTO job_stats (job_id, chat_id, parent_chat_id, outcome, job_sha, built_utc) VALUES ('JM1', 'CHAT-MANY', 'CHAT-HUB', 'completed', 'x', UTC_TIMESTAMP(3))");
$cnt = count($links());
$r = $sec('CHAT-MANY');
$ok('MAX_PER_CHAT: a chat that already has ten proposals gets no more, and the search for candidates is not run', $r['added'] === [] && $r['skipped'] === 'limit' && count($links()) === $cnt);
$run = $chat('CHAT-RUN', 'P-own', 'Vexalon rollout', 'Quimbrel and dorsine of the vexalon rollout.');
$kin = [$chat('CHAT-KIN1', 'P-own', 'Kin one'), $chat('CHAT-KIN2', 'P-own', 'Kin two')];
$entry('CHAT-KIN1', 1, 'vexalon quimbrel dorsine first');
$entry('CHAT-KIN2', 1, 'vexalon quimbrel dorsine second');
foreach (['CHAT-P1', 'CHAT-P2', 'CHAT-P3'] as $i => $pid) {
    $chat($pid, 'P-own', "Parent $i");
    $q("INSERT INTO job_stats (job_id, chat_id, parent_chat_id, outcome, job_sha, built_utc) VALUES (?, 'CHAT-RUN', ?, 'completed', 'x', UTC_TIMESTAMP(3))", ["JR$i", $pid]);
}
$r = $sec('CHAT-RUN');
$ok('MAX_PER_RUN: five candidates (3 parents, 2 related), four proposals written', count($r['added']) === CO_OBJ_SECRETARY_MAX_PER_RUN);
$r = $sec('CHAT-RUN');
$ok('the next run adds the rest (fifth), then nothing', count($r['added']) === 1 && $sec('CHAT-RUN')['added'] === []);

// 11. the target is held to the same rules as the source: shared, family room
$shT = $chat('CHAT-SHT', 'P-own', 'Shared target');
share_set($db, 'chat', 'CHAT-SHT', 'sam', 'viewer', 'test');
$famT = $chat('CHAT-FAMT', 'P-own', 'Family target', null, json_encode(['family' => true]));
$src = $chat('CHAT-SRC', 'P-own', 'Source of proposals');
foreach (['CHAT-SHT', 'CHAT-FAMT'] as $i => $tid) {
    $q("INSERT INTO job_stats (job_id, chat_id, parent_chat_id, outcome, job_sha, built_utc) VALUES (?, 'CHAT-SRC', ?, 'completed', 'x', UTC_TIMESTAMP(3))", ["JS$i", $tid]);
}
$ok('a shared chat and a family room are not targets', $sec('CHAT-SRC')['added'] === [] && !$q("SELECT 1 FROM links WHERE from_addr = ?", [$src]));

// 12. a failing secretary does not fail the caller (protocol.php), and the weight fade is taken once
$q('RENAME TABLE links TO links_x');
$r = null;
$thrown = false;
try { $r = co_obj_secretary_safe($db, 'CHAT-RUN'); } catch (Throwable) { $thrown = true; }
$q('RENAME TABLE links_x TO links');
$ok('co_obj_secretary_safe swallows a database failure (the batch of protocol.php stays done)', !$thrown && is_array($r) && $r['added'] === [] && str_starts_with((string)$r['skipped'], 'error'));
$proto = (string)file_get_contents(__DIR__ . '/../cron/protocol.php');
$ok('protocol.php calls the secretary only through co_obj_secretary_safe, after the cursor and the failure counter are cleared',
    strpos($proto, 'co_obj_secretary_safe($db, $chatId)') > strpos($proto, 'co_protocol_meta_delete($db, co_protocol_fail_key($chatId))')
    && !str_contains($proto, 'co_obj_secretary_chat('));
$q("UPDATE meta SET v = '1970-01-01 00:00:00' WHERE k = 'obj_links_fade_utc'");
$q("UPDATE links SET w = 0.5, w_utc = UTC_TIMESTAMP(3) - INTERVAL 10 DAY WHERE id = 'lnk_ORDER00000000000000000004'");
$f1 = co_obj_links_fade($db);
$q("UPDATE links SET w = 0.5, w_utc = UTC_TIMESTAMP(3) - INTERVAL 10 DAY WHERE id = 'lnk_ORDER00000000000000000004'");
$f2 = co_obj_links_fade($db);
$ok('fade: the day is taken atomically - the second run of the same day fades nothing', $f1 >= 1 && $f2 === 0);
$ok('schema 30 has the index of the fade', (bool)$q("SHOW INDEX FROM links WHERE Key_name = 'ix_links_state_w'"));

// 13. obj_link_use is a user op only: not a host op, not among the agent ops, after the session check
$dbp = (string)file_get_contents(__DIR__ . '/../web/agent/db.php');
$ok('db.php: obj_link_use is no host op and no obj_job op', !preg_match("/'obj_job_get'[^\n]*'obj_link_use'/", $dbp) && !preg_match("/in_array\(\$op, \['obj_job_get'[^\n]*obj_link_use/", $dbp));
$ok('db.php: obj_link_use is a core user op served after co_require_api_call()', (bool)preg_match("/'obj_types', 'obj_link_use'\]/", $dbp)
    && strpos($dbp, "'obj_link_use'     => co_obj_link_use") > strpos($dbp, 'co_require_api_call();'));

echo $fail ? "FAILED: $fail\n" : "all ok\n";
exit($fail ? 1 : 0);
