<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// SPEC §11.28 "plates and family" on synthetic data against a throwaway MariaDB (never production): what the members of
// one household see of each other's objects through cards, links and the change list - gifts, health, family rooms,
// stones of chats deleted for good, revoked shares and "secret" after the deletion.
// Driver: python co-agent/tests/actions-test.py --test plates-family-test.php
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

// the household of the driver: owner (installation owner, admin), sam (partner), alex (child); zed is nobody's
$owner = ['myEnv' => 'owner', 'admin' => true];
$sam = ['myEnv' => 'sam', 'admin' => false];
$alex = ['myEnv' => 'alex', 'admin' => false];
$zed = ['myEnv' => 'zed', 'admin' => false];
$all = ['owner' => $owner, 'sam' => $sam, 'alex' => $alex, 'zed' => $zed];

$q("INSERT INTO projects (project_id, env, title, data, sha, synced_utc) VALUES
    ('P-fam', 'owner', 'Family', '{\"family\":true}', 'x', UTC_TIMESTAMP(3)),
    ('P-priv', 'owner', 'Private', '{}', 'x', UTC_TIMESTAMP(3)),
    ('P-pair', 'owner', 'With Sam', '{}', 'x', UTC_TIMESTAMP(3)),
    ('P-alex', 'alex', 'Alex own', '{}', 'x', UTC_TIMESTAMP(3))");
$chats = [
    'CHAT-ROOM' => ['P-fam', 'Family room'],
    'CHAT-GIFTFAM' => ['P-fam', 'Gift for Alex (in the family room)'],
    'CHAT-GIFTSAM' => ['P-priv', 'Gift for Sam'],
    'CHAT-MRI' => ['P-priv', 'MRI results'],
    'CHAT-PAIR1' => ['P-pair', 'Pair plans 1'],
    'CHAT-PAIR2' => ['P-pair', 'Pair plans 2'],
    'CHAT-ALEXGIFT' => ['P-alex', 'Gift for Dad'],
];
foreach ($chats as $id => [$p, $t]) {
    $q("INSERT INTO chats (chat_id, project_id, title, created_utc, data, sha, synced_utc) VALUES (?, ?, ?, '2026-11-20 10:00:00', '{}', 'x', UTC_TIMESTAMP(3))", [$id, $p, $t]);
    $q("INSERT INTO events (event_id, chat_id, seq, type, data, sha, synced_utc) VALUES (?, ?, 1, 'user_message', '{}', 'x', UTC_TIMESTAMP(3))", ["E-$id", $id]);
}
share_set($db, 'project', 'P-fam', 'sam', 'editor', 'test');
share_set($db, 'project', 'P-fam', 'alex', 'editor', 'test');
share_set($db, 'chat', 'CHAT-GIFTSAM', 'alex', 'viewer', 'test'); // the child helps to choose the gift for the partner
share_set($db, 'project', 'P-pair', 'sam', 'viewer', 'test');

$addr = static fn(string $id): string => co_obj_chat_addr($chats[$id][0] === 'P-alex' ? 'alex' : 'owner', $id);
$level = static function (array $acc, string $a) use ($db): int {
    try {
        return co_obj_get($db, $acc, $a)['level'];
    } catch (CoObjNotFound) {
        return 0;
    }
};
$levels = static function (string $a) use ($all, $level): string {
    $o = [];
    foreach ($all as $n => $acc) $o[] = "$n=" . $level($acc, $a);
    return implode(' ', $o);
};
$delete = static function (string $id, string $mode, string $by) use ($db): void {
    co_obj_write($db, static function () use ($db, $id, $mode, $by): void {
        co_obj_tombstone_chat($db, $id, $mode, $by);
        co_obj_q($db, 'DELETE FROM events WHERE chat_id = ?', [$id]);
        co_obj_q($db, 'DELETE FROM chats WHERE chat_id = ?', [$id]);
        co_obj_q($db, "DELETE FROM shares WHERE kind = 'chat' AND target_id = ?", [$id]);
    });
};

// 1. live objects: no plate without access and without a lawful path (the closed door needs one, F16b-2)
$ok('live gift for sam: sam and zed see nothing, alex (shared) full - ' . $levels($addr('CHAT-GIFTSAM')),
    $level($sam, $addr('CHAT-GIFTSAM')) === 0 && $level($zed, $addr('CHAT-GIFTSAM')) === 0 && $level($alex, $addr('CHAT-GIFTSAM')) === 4);
$ok('live MRI: only the owner - ' . $levels($addr('CHAT-MRI')),
    $level($sam, $addr('CHAT-MRI')) === 0 && $level($alex, $addr('CHAT-MRI')) === 0 && $level($owner, $addr('CHAT-MRI')) === 4);
$ok('a message of the MRI chat: the same', $level($sam, $addr('CHAT-MRI') . '/msg/1') === 0 && $level($owner, $addr('CHAT-MRI') . '/msg/1') === 4);
$ok('family room: everyone of the household full, zed nothing - ' . $levels($addr('CHAT-ROOM')),
    $level($sam, $addr('CHAT-ROOM')) === 4 && $level($alex, $addr('CHAT-ROOM')) === 4 && $level($zed, $addr('CHAT-ROOM')) === 0);
// 29.11 (SPEC §3.4a п. 9a.2a): the installation owner has no admin right on a member's chats, secret or not
$ok("alex's own 'Gift for Dad': nothing for the installation owner, full for alex",
    $level($owner, $addr('CHAT-ALEXGIFT')) === 0 && $level($alex, $addr('CHAT-ALEXGIFT')) === 4);
$ok("alex's project: no role for the installation owner", share_project_role($db, 'owner', true, 'P-alex') === null);
// review 29.11: tool library proposals made from a member's jobs do not reach the installation owner
require_once __DIR__ . '/../web/agent/tools-lib.php';
$ok('tool proposal only from the chat of alex: hidden from the owner', co_tools_evidence_for($db, 'owner', [['jobId' => 'J1', 'chatId' => 'CHAT-ALEXGIFT']]) === null);
$ok('mixed evidence: the whole proposal is hidden (its text may retell the chat of alex)', co_tools_evidence_for($db, 'owner',
    [['jobId' => 'J1', 'chatId' => 'CHAT-ALEXGIFT'], ['jobId' => 'J2', 'chatId' => 'CHAT-MRI']]) === null);
$ok('own evidence only: shown', co_tools_evidence_for($db, 'owner', [['jobId' => 'J2', 'chatId' => 'CHAT-MRI']]) === [['jobId' => 'J2', 'chatId' => 'CHAT-MRI']]);
$db->query("INSERT INTO tool_candidates (kind, tool, title, text, evidence, norm_sha, status, created_utc) VALUES
    ('skill', 'x', 'Fix', 'retells alex', '[{\"jobId\":\"J1\",\"chatId\":\"CHAT-ALEXGIFT\"}]', 'sha-t1', 'pending', UTC_TIMESTAMP(3))");
$tid = (int)$db->insert_id;
$ok('tool_decide by id: a hidden proposal is not found for the owner', co_tools_decide($db, $tid, 'accept', 'o@x', '', 'owner')['status'] === null);
$ok('the list of the owner does not have it', !array_filter(co_tools_candidates($db, 'owner')['candidates'], fn($c) => $c['id'] === $tid));
$ok('archive proposal without evidence stays', co_tools_evidence_for($db, 'owner', []) === []);

// 2. links: a link from the family room to the MRI chat stays invisible to the family
co_obj_link_put($db, $owner, ['from' => $addr('CHAT-ROOM'), 'to' => $addr('CHAT-MRI'), 'type' => 'related']);
co_obj_link_put($db, $owner, ['from' => $addr('CHAT-ROOM'), 'to' => $addr('CHAT-GIFTSAM'), 'type' => 'related']);
$links = static fn(array $acc, string $a): array => array_map(static fn($l) => $l['other']['fn'], co_obj_links($db, $acc, $a)['links']);
$ok('room links: the owner sees both', count($links($owner, $addr('CHAT-ROOM'))) === 2);
$ok('room links: sam sees neither (no MRI, no gift title)', $links($sam, $addr('CHAT-ROOM')) === []);
$ok('room links: alex sees only the gift he shares', $links($alex, $addr('CHAT-ROOM')) === ['Gift for Sam']);
$ok('change list: sam gets nothing of the owner (own env only)', co_obj_changes($db, $sam, null, 0)['items'] === []);
$ok('change list of another env is refused', (static function () use ($db, $sam): bool {
    try { co_obj_changes($db, $sam, 'owner', 0); return false; } catch (CoObjForbidden) { return true; }
})());

// 3. stones: the book (F16b-2; the plate before) goes only to those who could read the chat right before the deletion
$delete('CHAT-GIFTSAM', 'plate', 'person:owner');
$ok('stone of the gift for sam: owner and alex plate, sam and zed nothing - ' . $levels($addr('CHAT-GIFTSAM')),
    $level($owner, $addr('CHAT-GIFTSAM')) === 3 && $level($alex, $addr('CHAT-GIFTSAM')) === 3
    && $level($sam, $addr('CHAT-GIFTSAM')) === 0 && $level($zed, $addr('CHAT-GIFTSAM')) === 0);
$ok('room link to the stone: still hidden from sam', $links($sam, $addr('CHAT-ROOM')) === []);
$delete('CHAT-GIFTFAM', 'plate', 'person:owner');
$ok('stone of a gift chat that was in the family room: the whole household sees its plate - ' . $levels($addr('CHAT-GIFTFAM')),
    $level($alex, $addr('CHAT-GIFTFAM')) === 3 && $level($sam, $addr('CHAT-GIFTFAM')) === 3);
$delete('CHAT-MRI', 'erase', 'person:owner');
$ok('erased MRI: nothing for everyone, the owner too - ' . $levels($addr('CHAT-MRI')),
    $level($owner, $addr('CHAT-MRI')) === 0 && $level($sam, $addr('CHAT-MRI')) === 0);
$ok('change list of the owner: the erased stone has no name', !array_filter(co_obj_changes($db, $owner, null, 0)['items'],
    static fn($i) => ($i['object']['fn'] ?? '') === 'MRI results'));

// 4. "with later revocations" (SPEC §3.4a п. 9a.2): the partner's project share is revoked after a chat of it was deleted
$delete('CHAT-PAIR1', 'plate', 'person:owner');
$ok('stone of a pair chat: sam sees the plate while the project is shared', $level($sam, $addr('CHAT-PAIR1')) === 3);
$q("DELETE FROM shares WHERE kind = 'project' AND target_id = 'P-pair' AND env = 'sam'");
$ok('project unshared afterwards: sam loses the plate', $level($sam, $addr('CHAT-PAIR1')) === 0);
$ok('the owner keeps it', $level($owner, $addr('CHAT-PAIR1')) === 3);

// 5. "secret" of the folder set after the deletion hides the stone too
share_set($db, 'project', 'P-pair', 'sam', 'viewer', 'test');
// sam links a chat of their own to the pair chat while it lives; the link stays and shows the stone afterwards
$q("INSERT INTO projects (project_id, env, title, data, sha, synced_utc) VALUES ('P-sam', 'sam', 'Sam own', '{}', 'x', UTC_TIMESTAMP(3))");
$q("INSERT INTO chats (chat_id, project_id, title, created_utc, data, sha, synced_utc) VALUES ('CHAT-SAM', 'P-sam', 'Sam notes', '2026-11-20 10:00:00', '{}', 'x', UTC_TIMESTAMP(3))");
$samLink = co_obj_link_put($db, $sam, ['from' => co_obj_chat_addr('sam', 'CHAT-SAM'), 'to' => $addr('CHAT-PAIR2'), 'type' => 'related'])['link']['id'];
$delete('CHAT-PAIR2', 'plate', 'person:owner');
$ok('stone before the mark: sam sees the plate', $level($sam, $addr('CHAT-PAIR2')) === 3);
$feed = co_obj_changes($db, $sam, null, 0);
$ok('sam indexes the link to the stone with its plate', (bool)array_filter($feed['items'], static fn($i) => ($i['link']['id'] ?? '') === $samLink && empty($i['link']['deleted'])));
co_obj_set_secret($db, $owner, co_obj_project_addr('owner', 'P-pair'), true);
$ok('after the mark the feed tells sam the link is gone', (bool)array_filter(co_obj_changes($db, $sam, null, $feed['cursor'])['items'],
    static fn($i) => ($i['link']['id'] ?? '') === $samLink && !empty($i['link']['deleted'])));
$ok('project marked secret afterwards: sam sees nothing of its stones', $level($sam, $addr('CHAT-PAIR2')) === 0 && $level($sam, $addr('CHAT-PAIR1')) === 0);
$ok('the owner keeps the plate', $level($owner, $addr('CHAT-PAIR2')) === 3);
co_obj_set_secret($db, $owner, co_obj_project_addr('owner', 'P-pair'), false);
$ok('mark cleared: the plate is back for sam', $level($sam, $addr('CHAT-PAIR2')) === 3);

// 5a. a stone of the first format (readers only, no project): only its own environment keeps the plate
$q("UPDATE objects SET card_json = '{\"readers\":[\"owner\",\"sam\",\"alex\"]}' WHERE addr = ?", [$addr('CHAT-GIFTFAM')]);
$ok('old-format stone: the owner keeps the plate, former readers lose it - ' . $levels($addr('CHAT-GIFTFAM')),
    $level($owner, $addr('CHAT-GIFTFAM')) === 3 && $level($sam, $addr('CHAT-GIFTFAM')) === 0 && $level($alex, $addr('CHAT-GIFTFAM')) === 0);
$q("UPDATE objects SET card_json = JSON_OBJECT('readers', JSON_ARRAY('owner', 'sam', 'alex'), 'viaProject', JSON_ARRAY('sam', 'alex'), 'project', 'P-fam') WHERE addr = ?", [$addr('CHAT-GIFTFAM')]);

// 6. a child's own chat: "secret" closes it for the installation owner; the stone keeps the mark
co_obj_set_secret($db, $alex, $addr('CHAT-ALEXGIFT'), true);
$ok('alex marks "Gift for Dad" secret: the installation owner sees nothing', $level($owner, $addr('CHAT-ALEXGIFT')) === 0);
$delete('CHAT-ALEXGIFT', 'plate', 'person:alex');
$ok('its stone: alex plate, the installation owner nothing - ' . $levels($addr('CHAT-ALEXGIFT')),
    $level($alex, $addr('CHAT-ALEXGIFT')) === 3 && $level($owner, $addr('CHAT-ALEXGIFT')) === 0);

// 7. a member who left loses the plates
$q("UPDATE members SET retired_utc = UTC_TIMESTAMP(3) WHERE env = 'alex'");
$ok('alex retired: no plate of the family-room stone', $level($alex, $addr('CHAT-GIFTFAM')) === 0);

echo $fail ? "FAILED: $fail\n" : "ALL OK\n";
exit($fail ? 1 : 0);
