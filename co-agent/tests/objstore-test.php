<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// objstore-lib.php (Freedom F16a-2, SPEC §3.4a п. 3, 9a) against a throwaway MariaDB (never production): cards by level
// (0 = same answer as a missing address), links (idempotent put, expected revision, confirm/reject/delete, visibility by
// both ends), the change list by cursor with deletions, "secret", the stone of a chat deleted for good and the ban on
// bringing it back. Driver: python tests/actions-test.py --test objstore-test.php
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

$db->query("INSERT INTO projects (project_id, env, title, data, sha, synced_utc) VALUES
    ('P-own', 'owner', 'Mine', '{}', 'x', UTC_TIMESTAMP(3)), ('P-sam', 'sam', 'Sams', '{}', 'x', UTC_TIMESTAMP(3))");
$db->query("INSERT INTO chats (chat_id, project_id, title, created_utc, data, sha, synced_utc) VALUES
    ('CHAT-1', 'P-own', 'First', '2026-11-01 10:00:00', '{}', 'x', UTC_TIMESTAMP(3)),
    ('CHAT-2', 'P-own', 'Shared one', '2026-11-02 10:00:00', '{}', 'x', UTC_TIMESTAMP(3)),
    ('CHAT-3', 'P-own', 'Erase me', '2026-11-03 10:00:00', '{}', 'x', UTC_TIMESTAMP(3)),
    ('CHAT-S', 'P-sam', 'Sams chat', '2026-11-04 10:00:00', '{}', 'x', UTC_TIMESTAMP(3))");
$db->query("INSERT INTO events (event_id, chat_id, seq, type, data, sha, synced_utc) VALUES
    ('E1', 'CHAT-1', 1, 'user_message', '{}', 'x', UTC_TIMESTAMP(3)),
    ('E2', 'CHAT-1', 2, 'assistant_message', '{\"deleted\":{\"at\":\"2026-11-28T00:00:00Z\"}}', 'x', UTC_TIMESTAMP(3)),
    ('E3', 'CHAT-2', 1, 'user_message', '{}', 'x', UTC_TIMESTAMP(3))");
share_set($db, 'chat', 'CHAT-2', 'sam', 'viewer', 'test');

$owner = ['myEnv' => 'owner', 'admin' => true];
$sam = ['myEnv' => 'sam', 'admin' => false];
$alex = ['myEnv' => 'alex', 'admin' => false];
$c1 = 'aiwb://owner/co/chat/CHAT-1';
$c2 = 'aiwb://owner/co/chat/CHAT-2';
$c3 = 'aiwb://owner/co/chat/CHAT-3';
$cs = 'aiwb://sam/co/chat/CHAT-S';
$nf = static fn(array $acc, string $a): bool => $raises(fn() => co_obj_get($db, $acc, $a), CoObjNotFound::class);

// cards and levels
$card = co_obj_get($db, $owner, $c1);
$ok('own chat: full card', $card['level'] === 4 && $card['fn'] === 'First' && $card['kind'] === 'chat' && $card['secret'] === false);
$ok('address normalized in the card', co_obj_get($db, $owner, 'AIWB://owner/co/chat/%43HAT-1')['addr'] === $c1);
$ok('message card', co_obj_get($db, $owner, "$c1/msg/1")['kind'] === 'message');
$ok('hidden message: not found', $nf($owner, "$c1/msg/2"));
$ok('missing message: not found', $nf($owner, "$c1/msg/9"));
$ok('missing chat: not found', $nf($owner, 'aiwb://owner/co/chat/CHAT-404'));
$ok('chat under a wrong env: not found', $nf($owner, 'aiwb://sam/co/chat/CHAT-1'));
$ok('another keeper (mail): not found here', $nf($owner, 'aiwb://owner/concierge-mail/thread/abc'));
$ok('another installation: remote without object data', co_obj_get($db, $owner, 'aiwb://owner@OTHER.example/co/chat/CHAT-1')['status'] === 'remote');
$ok('garbage: not found', $nf($owner, 'not an address'));
$ok('not shared: not found for sam (same answer as missing)', $nf($sam, $c1));
$ok('shared: full for sam, no secret flag', ($x = co_obj_get($db, $sam, $c2))['level'] === 4 && !array_key_exists('secret', $x));
$ok('project card', co_obj_get($db, $owner, 'aiwb://owner/co/project/P-own')['fn'] === 'Mine');

// links
$r = co_obj_link_put($db, $owner, ['from' => $c1, 'to' => $c2, 'type' => 'about']);
$id = $r['link']['id'];
$ok('link inserted, base from a base type, by from the session', $r['result'] === 'inserted' && $r['link']['base'] === 'about'
    && $r['link']['by'] === 'person:owner' && $r['link']['state'] === 'confirmed' && preg_match('/^lnk_[0-9A-Z]{26}$/', $id) === 1);
$ok('same link again: same', co_obj_link_put($db, $owner, ['from' => $c1, 'to' => $c2, 'type' => 'about', 'by' => 'person:sam'])['result'] === 'same');
$ok('expectRev 0 on an existing link: conflict', $raises(fn() => co_obj_link_put($db, $owner, ['from' => $c1, 'to' => $c2, 'type' => 'about', 'expectRev' => 0, 'rule' => 'x']), CoObjConflict::class));
$ok('expectRev right: updated', co_obj_link_put($db, $owner, ['from' => $c1, 'to' => $c2, 'type' => 'about', 'expectRev' => 1, 'rule' => 'test.rule'])['link']['rev'] === 2);
$ok('free type with module prefix', co_obj_link_put($db, $owner, ['from' => "$c1/msg/1", 'to' => $c2, 'type' => 'owner.мой-тип', 'base' => 'related'])['result'] === 'inserted');
$ok('bad base refused', $raises(fn() => co_obj_link_put($db, $owner, ['from' => $c1, 'to' => $c2, 'type' => 'x', 'base' => 'nope']), InvalidArgumentException::class));
$ok('bad type refused', $raises(fn() => co_obj_link_put($db, $owner, ['from' => $c1, 'to' => $c2, 'type' => ' a b']), InvalidArgumentException::class));
$ok('self link refused', $raises(fn() => co_obj_link_put($db, $owner, ['from' => $c1, 'to' => 'aiwb://owner/co/chat/%43HAT-1', 'type' => 'x']), InvalidArgumentException::class));
$ok('link to another keeper refused as not found', $raises(fn() => co_obj_link_put($db, $owner, ['from' => $c1, 'to' => 'aiwb://owner/concierge-mail/thread/abc', 'type' => 'about']), CoObjNotFound::class));
$ok('sam: from an end he cannot read - not found', $raises(fn() => co_obj_link_put($db, $sam, ['from' => $c1, 'to' => $c2, 'type' => 'x']), CoObjNotFound::class));
$ok('sam: viewer cannot write links of the chat', $raises(fn() => co_obj_link_put($db, $sam, ['from' => $c2, 'to' => $cs, 'type' => 'x']), CoObjForbidden::class));
$ok('sam: own chat to the shared one', co_obj_link_put($db, $sam, ['from' => $cs, 'to' => $c2, 'type' => 'related'])['link']['by'] === 'person:sam');

$l1 = co_obj_links($db, $owner, $c1, 'out');
$ok('out links of chat 1', count($l1['links']) === 1 && $l1['links'][0]['other']['fn'] === 'Shared one');
$in2o = co_obj_links($db, $owner, $c2, 'in');
$ok('in links of chat 2 for the owner (not sams link from his own chat: no admin right, 29.11)', count($in2o['links']) === 2);
$in2s = co_obj_links($db, $sam, $c2, 'in');
$ok('sam sees only links whose both ends he can read', count($in2s['links']) === 1 && $in2s['links'][0]['from'] === $cs);
$ok('links of an object at level 0: not found', $raises(fn() => co_obj_links($db, $sam, $c1), CoObjNotFound::class));

$ok('sam cannot delete a link he does not see', $raises(fn() => co_obj_link_change($db, $sam, $id, 'delete', null), CoObjNotFound::class));
$samLink = $in2s['links'][0]['id'];
$ok('owner cannot delete a link from sams own chat (not found: no admin right)', $raises(fn() => co_obj_link_change($db, $owner, $samLink, 'delete', null), CoObjNotFound::class));
$ok('owner cannot reject it either', $raises(fn() => co_obj_link_change($db, $owner, $samLink, 'rejected', null), CoObjNotFound::class));
$ok('wrong rev on delete: conflict', $raises(fn() => co_obj_link_change($db, $owner, $id, 'delete', 99), CoObjConflict::class));
$ok('owner deletes own link', co_obj_link_change($db, $owner, $id, 'delete', 2)['link']['deleted'] === true);
$ok('deleted link gone from the list', count(co_obj_links($db, $owner, $c1, 'out')['links']) === 0);
$back = co_obj_link_put($db, $owner, ['from' => $c1, 'to' => $c2, 'type' => 'about', 'expectRev' => 0]);
$ok('re-put of a deleted link: same id back', $back['link']['id'] === $id && $back['link']['deleted'] === false);
$ok('bad link id: not found', $raises(fn() => co_obj_link_change($db, $owner, 'lnk_x', 'delete', null), CoObjNotFound::class));

// F16b-1: note, place, abstract at level 4; pages of links; obj_about; the scope of a restricted job
$db->query("UPDATE chats SET summary = 'Talked about the plan.', summary_utc = '2026-11-02 12:00:00', updated_utc = '2026-11-03 12:00:00' WHERE chat_id = 'CHAT-1'");
$d = co_obj_get($db, $owner, $c1);
$ok('describe: note, place = project, abstract of the secretary (stale: the chat moved on)', $d['note'] === 'CO chat'
    && $d['place']['addr'] === 'aiwb://owner/co/project/P-own' && $d['place']['fn'] === 'Mine'
    && $d['abstract'][0]['text'] === 'Talked about the plan.' && $d['abstract'][0]['by'] === 'secretary'
    && $d['abstract'][0]['state'] === 'proposed' && $d['abstract'][0]['stale'] === true && $d['abstract'][0]['tainted'] === false);
$ok('message: place = its chat', co_obj_get($db, $owner, "$c1/msg/1")['place']['addr'] === $c1);
$ds = co_obj_get($db, $sam, $c2);
$ok('sam on the shared chat: no place (the project is not his), no abstract (none written)', !isset($ds['place']) && !isset($ds['abstract']));
$db->query("UPDATE chats SET summary = REPEAT('я', 2000) WHERE chat_id = 'CHAT-2'");
$ok('abstract cut to 1500 characters', mb_strlen(co_obj_get($db, $sam, $c2)['abstract'][0]['text']) === 1500);
$db->query("UPDATE chats SET summary = NULL WHERE chat_id = 'CHAT-2'");
$p1 = co_obj_links($db, $owner, $c2, 'in', null, 1);
$p2 = co_obj_links($db, $owner, $c2, 'in', null, 1, $p1['cursor']);
$p3 = co_obj_links($db, $owner, $c2, 'in', null, 1, $p2['cursor']);
$ok('links paged: 1 + 1, then nothing; sams hidden link never counted', count($p1['links']) === 1 && $p1['more'] === true
    && count($p2['links']) === 1 && $p2['links'][0]['id'] !== $p1['links'][0]['id'] && $p3['links'] === [] && $p3['more'] === false);
$pS = co_obj_links($db, $sam, $c2, 'in', null, 1);
$ok('sam: one page, no more, the cursor is his own link (the hidden ones after it give nothing away)', count($pS['links']) === 1
    && $pS['more'] === false && $pS['cursor'] === (int)share_q($db, 'SELECT change_seq FROM links WHERE id = ?', [$pS['links'][0]['id']])[0]['change_seq']);
$ok('links filtered by base', count(co_obj_links($db, $owner, $c2, 'in', 'related')['links']) === 1);
$ab = co_obj_about($db, $owner, $c1, 2);
$ok('obj_about depth 1+2: card, the link to chat 2, and chat 2\'s other link (from msg 1 of chat 1 is not "seen"... )',
    $ab['card']['addr'] === $c1 && count($ab['links']) === 1 && $ab['links'][0]['other']['addr'] === $c2
    && count($ab['next']) === 1 && $ab['next'][0]['addr'] === $c2 && count($ab['next'][0]['links']) === 1
    && $ab['next'][0]['links'][0]['other']['addr'] === "$c1/msg/1");
$ok('obj_about of an object at level 0: not found', $raises(fn() => co_obj_about($db, $sam, $c1), CoObjNotFound::class));
$abS = co_obj_about($db, $sam, $c2, 2);
$ok('obj_about for sam: only the link from his own chat', count($abS['links']) === 1 && $abS['links'][0]['other']['addr'] === $cs);
$scoped = ['myEnv' => 'sam', 'admin' => false, 'scopeChat' => 'CHAT-2'];
$ok('restricted job of chat 2: chat 2 in full', co_obj_get($db, $scoped, $c2)['level'] === 4);
$ok('restricted job: its own private chat is level 0', $nf($scoped, $cs));
$ok('restricted job: the link from the private chat is hidden', co_obj_about($db, $scoped, $c2)['links'] === []);
$ok('restricted job: projects are level 0', $nf(['myEnv' => 'owner', 'admin' => false, 'scopeChat' => 'CHAT-1'], 'aiwb://owner/co/project/P-own'));
$ok('restricted job: no place outside its chat', !isset(co_obj_get($db, ['myEnv' => 'owner', 'admin' => false, 'scopeChat' => 'CHAT-1'], $c1)['place']));
$db->query("INSERT INTO jobs (job_id, env, chat_id, state, request, sha, synced_utc) VALUES
    ('JOB-own', 'owner', 'CHAT-1', 'running', '{}', 'x', UTC_TIMESTAMP(3)), ('JOB-shared', 'sam', 'CHAT-2', 'running', '{}', 'x', UTC_TIMESTAMP(3)),
    ('JOB-done', 'owner', 'CHAT-1', 'completed', '{}', 'x', UTC_TIMESTAMP(3))");
$ja = co_obj_job_acc($db, ['jobId' => 'JOB-own', 'env' => 'sam', 'admin' => true]);
$ok('job reader: env from the job row, never admin, not restricted', $ja === ['myEnv' => 'owner', 'admin' => false, 'scopeChat' => null]);
$ok('job reader of a shared chat: restricted to it', co_obj_job_acc($db, ['jobId' => 'JOB-shared'])['scopeChat'] === 'CHAT-2');
$ok('finished job refused', $raises(fn() => co_obj_job_acc($db, ['jobId' => 'JOB-done']), InvalidArgumentException::class));
co_obj_q($db, 'INSERT INTO job_events (job_id, first_seq, last_seq, data, created_utc) VALUES (?, 1, 1, ?, UTC_TIMESTAMP(3))',
    ['JOB-own', json_encode(['events' => [['source' => 'guard', 'type' => 'read_guard']]])]);
$ok('a chat whose job met read-guard: tainted abstract', co_obj_get($db, $owner, $c1)['abstract'][0]['tainted'] === true);

// change list by cursor
$ch = co_obj_changes($db, $owner, null, 0, '', 1);
$ok('changes: page of 1, more', count($ch['items']) === 1 && $ch['more'] === true);
$all = $ch['items'];
$cur = $ch['cursor'];
while ($ch['more']) { $ch = co_obj_changes($db, $owner, null, $cur, '', 1); $all = array_merge($all, $ch['items']); $cur = $ch['cursor']; }
$ok('changes: the owner env links (the one of sam is in sams list)', count($all) >= 2 && !array_filter($all, fn($i) => ($i['link']['by'] ?? '') === 'person:sam'));
$ok('changes: nothing new after the cursor', co_obj_changes($db, $owner, null, $cur)['items'] === []);
$ok('changes of another env: only the owner of the installation', $raises(fn() => co_obj_changes($db, $sam, 'owner', 0), CoObjForbidden::class)
    && count(co_obj_changes($db, $sam, null, 0)['items']) === 1);
$ok('owner of the installation: no change list of another env', $raises(fn() => co_obj_changes($db, $owner, 'sam', 0), CoObjForbidden::class));
$ok('changes by prefix', count(co_obj_changes($db, $owner, null, 0, "$c1/msg")['items']) === 1);

// review fix: the author of a live link stays when someone else re-puts it
$samTo1 = co_obj_link_put($db, $sam, ['from' => $cs, 'to' => $c2, 'type' => 'mentions']);
// sam shares his chat with the owner as an editor (no admin right since 29.11: the owner writes there only by a share)
$db->query("INSERT INTO shares (kind, target_id, env, role, created_utc) VALUES ('chat', 'CHAT-S', 'owner', 'editor', UTC_TIMESTAMP(3))");
$re = co_obj_link_put($db, $owner, ['from' => $cs, 'to' => $c2, 'type' => 'mentions', 'rule' => 'other.rule']);
$ok('re-put by another person keeps the author', $re['link']['id'] === $samTo1['link']['id'] && $re['link']['by'] === 'person:sam');
$ok('so the other person still cannot delete it', $raises(fn() => co_obj_link_change($db, $owner, $re['link']['id'], 'delete', null), CoObjForbidden::class));
// secret
$ok('sam cannot mark the owners chat', $raises(fn() => co_obj_set_secret($db, $sam, $c2, true), CoObjForbidden::class));
$samCur = co_obj_changes($db, $sam, null, 0)['cursor'];
co_obj_set_secret($db, $owner, $c2, true);
$inc = co_obj_changes($db, $sam, null, $samCur)['items'];
$ok('secret: sams feed from his old cursor gets his links to it as bare deletions', count($inc) >= 1
    && !array_filter($inc, fn($i) => isset($i['link']['from'])));
$ok('secret chat: not found for sam', $nf($sam, $c2) && $raises(fn() => co_obj_links($db, $sam, $c2), CoObjNotFound::class));
$ok('secret chat: the share gives sam no role (events, protocol)', share_chat_role($db, 'sam', false, 'CHAT-2') === null);
$ok('secret chat: not in sams shared projects', !array_filter(share_shared_projects($db, 'sam'), fn($x) => in_array('CHAT-2', $x['chatIds'], true)));
$ok('secret chat: no role for the owner of the installation either', share_chat_role($db, 'sam', true, 'CHAT-2') === null
    && share_chat_role($db, 'owner', false, 'CHAT-2') === 'owner');
$ok('secret chat: owner sees it marked', co_obj_get($db, $owner, $c2)['secret'] === true);
$ok('secret chat: sams link to it hidden from sam', count(co_obj_links($db, $sam, $cs)['links']) === 0);
$feed = co_obj_changes($db, $sam, null, 0)['items'];
$ok('secret end: sams own feed gives his links to it as bare deletions', $feed && !array_filter($feed, fn($i) => isset($i['link']['to']) && $i['link']['to'] === $c2)
    && (bool)array_filter($feed, fn($i) => ($i['link']['deleted'] ?? false) === true && !isset($i['link']['from'])));
$samCur = co_obj_changes($db, $sam, null, 0)['cursor'];
co_obj_set_secret($db, $owner, $c2, false);
$ok('secret off: the links come back in sams feed', (bool)array_filter(co_obj_changes($db, $sam, null, $samCur)['items'], fn($i) => ($i['link']['to'] ?? '') === $c2));
$ok('secret off: sam sees it again', co_obj_get($db, $sam, $c2)['level'] === 4);
co_obj_set_secret($db, $owner, 'aiwb://owner/co/project/P-own', true);
$ok('secret folder (project): its chats hidden from sam', $nf($sam, $c2));
$ok('secret project: no role for sam on its shared chat', share_chat_role($db, 'sam', false, 'CHAT-2') === null
    && share_project_role($db, 'sam', true, 'P-own') === null);
co_obj_set_secret($db, $owner, 'aiwb://owner/co/project/P-own', false);
$ok('message cannot be marked', $raises(fn() => co_obj_set_secret($db, $owner, "$c1/msg/1", true), InvalidArgumentException::class));

// the stone: chat 2 deleted for good with the plate
$delete = static function (string $chatId, string $mode) use ($db): ?string {
    co_obj_lock($db);
    $db->begin_transaction();
    $st = co_obj_tombstone_chat($db, $chatId, $mode, 'person:owner');
    $db->prepare("DELETE FROM shares WHERE kind = 'chat' AND target_id = ?")->execute([$chatId]);
    $db->prepare('DELETE FROM events WHERE chat_id = ?')->execute([$chatId]);
    $db->prepare('DELETE FROM chats WHERE chat_id = ?')->execute([$chatId]);
    $db->commit();
    co_obj_unlock($db);
    return $st;
};
co_obj_link_put($db, $owner, ['from' => $c2, 'to' => $c1, 'type' => 'related']);
$ok('tombstone state', $delete('CHAT-2', 'plate') === 'tombstone');
$p = co_obj_get($db, $owner, $c2);
$ok('owner: book (F16b-2: former full access)', $p['level'] === 3 && $p['status'] === 'tombstone' && $p['fn'] === 'Shared one' && $p['reason'] === 'deleted'
    && str_starts_with((string)$p['born'], '2026-11-02') && $p['died'] !== null && !isset($p['rev']));
$ok('sam had read access before: book', co_obj_get($db, $sam, $c2)['level'] === 3);
$ok('alex never had it: not found', $nf($alex, $c2));
$ok('message of the dead chat: plate with the chat name', co_obj_get($db, $owner, "$c2/msg/1")['fn'] === '#1 · Shared one');
$out1 = co_obj_links($db, $owner, $c1, 'out')['links'];
$ok('link to the dead chat stays, shows the stone', count($out1) === 1 && $out1[0]['other']['status'] === 'tombstone');
$ok('links from the dead chat deleted with it', count(co_obj_links($db, $owner, $c1, 'in')['links']) === 0);
$ok('no new link to a stone', $raises(fn() => co_obj_link_put($db, $owner, ['from' => $c1, 'to' => $c2, 'type' => 'mentions']), CoObjNotFound::class));
$ok('tombstone in the change list', (bool)array_filter(co_obj_changes($db, $owner, null, $cur)['items'], fn($i) => ($i['object']['state'] ?? '') === 'tombstone'));

// a re-import does not bring it back
$res = co_db_put(['chats' => [['chatId' => 'CHAT-2', 'projectId' => 'P-own', 'title' => 'Shared one']],
    'events' => [['eventId' => 'E3', 'chatId' => 'CHAT-2', 'branchId' => 'B', 'sequence' => 1, 'type' => 'user_message']]]);
$reasons = array_column($res['rejected'], 'reason');
$ok('re-import of the chat and its event refused', in_array('deleted for good', $reasons, true) && in_array('chat deleted for good', $reasons, true)
    && !share_q($db, "SELECT 1 FROM chats WHERE chat_id = 'CHAT-2'", []));
$ok('other chats still written', co_db_put(['chats' => [['chatId' => 'CHAT-N', 'projectId' => 'P-own', 'title' => 'New']]])['rejected'] === []);

// erase everything
$ok('erase', $delete('CHAT-3', 'erase') === 'erased');
$ok('erased: not found even for the owner', $nf($owner, $c3));
$row = co_obj_row($db, $c3);
$ok('erased: no name kept, address banned', $row['fn'] === '' && $row['card_json'] === '{}'
    && in_array('deleted for good', array_column(co_db_put(['chats' => [['chatId' => 'CHAT-3', 'projectId' => 'P-own', 'title' => 'x']]])['rejected'], 'reason'), true));

// secret survives the deletion
co_obj_set_secret($db, $owner, $c1, true);
share_set($db, 'chat', 'CHAT-1', 'sam', 'viewer', 'test');
$delete('CHAT-1', 'plate');
$ok('stone of a secret chat: nothing for the ex-reader', $nf($sam, $c1) && co_obj_get($db, $owner, $c1)['level'] === 3);

echo $fail ? "FAILED: $fail\n" : "all ok\n";
exit($fail ? 1 : 0);
