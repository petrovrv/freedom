<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// UI-2 against a throwaway MariaDB (never production), driver: tests/actions-test.py --test subtask-question-test.php.
// Durable delivery of a subtask's question to its (idle) calling parent, the person's "Waiting for you" list around it,
// and the decision of a confirmation card (expiry, repeat, stale card version, archive).
declare(strict_types=1);
require __DIR__ . '/../web/agent/db-lib.php';
require __DIR__ . '/../web/agent/actions-lib.php';
require __DIR__ . '/../web/agent/inbox-lib.php';
require __DIR__ . '/../web/agent/subtask-question-lib.php';

$db = co_db();
$fail = 0;
$ok = static function (string $name, bool $cond) use (&$fail): void {
    if (!$cond) $fail++;
    echo ($cond ? 'ok   ' : 'FAIL ') . $name . "\n";
};
$q = static function (string $sql, array $p = []) use ($db): array {
    $st = $db->prepare($sql);
    $st->execute($p);
    $r = $st->get_result();
    $rows = $r ? $r->fetch_all(MYSQLI_ASSOC) : [];
    $st->close();
    return $rows;
};
foreach (['action_requests', 'events', 'jobs', 'job_followups', 'chats', 'projects', 'shares', 'kv', 'meta'] as $t) $db->query("DELETE FROM $t");

$P = 'CHAT-20261227000000-PPPP';   // parent
$C = 'CHAT-20261227000000-CCCC';   // its subtask child
$G = 'CHAT-20261227000000-GGGG';   // grandchild (nested chain)
$q("INSERT INTO projects (project_id, env, title, data, sha, synced_utc) VALUES ('P1', 'owner', 'Proj', '{}', 'x', UTC_TIMESTAMP())");
$mkChat = static function (string $id, ?string $parent, string $extra = '') use ($q): void {
    $data = $parent === null ? '{}' : json_encode(['parent' => ['kind' => 'subtask', 'chatId' => $parent]]);
    $q("INSERT INTO chats (chat_id, project_id, title, data, sha, synced_utc) VALUES (?, 'P1', ?, ?, 'x', UTC_TIMESTAMP())", [$id, $id, $data]);
};
$mkChat($P, null); $mkChat($C, $P); $mkChat($G, $C);
$ev = static function (string $chat, string $id, int $seq, string $type, string $text, array $data = [], string $when = 'UTC_TIMESTAMP(3)') use ($q): void {
    $q("INSERT INTO events (event_id, chat_id, seq, type, text, data, sha, created_utc, synced_utc)
        VALUES (?, ?, ?, ?, ?, ?, 'x', $when, UTC_TIMESTAMP(3))", [$id, $chat, $seq, $type, $text, json_encode($data + ['status' => 'completed'])]);
};
$job = static function (string $id, string $chat, array $req, ?string $result = '{}', string $state = 'completed') use ($q): void {
    $q("INSERT INTO jobs (job_id, env, project_id, chat_id, state, request, result, sha, synced_utc)
        VALUES (?, 'owner', 'P1', ?, ?, ?, ?, 'x', UTC_TIMESTAMP(3))", [$id, $chat, $state, json_encode($req), $result]);
};
// parent: a finished turn with a provider session; child: a finished job that asked a question
$parentReq = ['agent' => 'claude', 'hostId' => 'home-main', 'environmentId' => 'owner', 'mode' => 'cowork', 'model' => 'sonnet'];
$job('JOB-P0', $P, $parentReq);
$ev($P, 'EP1', 1, 'assistant_message', 'Started the subtask.', ['sessionId' => 'sess-p', 'branchId' => 'BR-root'], 'UTC_TIMESTAMP(3) - INTERVAL 2 MINUTE');
$q("UPDATE events SET job_id = 'JOB-P0' WHERE event_id = 'EP1'");
$job('JOB-C0', $C, ['agent' => 'claude', 'hostId' => 'home-main', 'environmentId' => 'owner', 'slave' => ['parentChatId' => $P]]);
$ev($C, 'EC1', 1, 'assistant_message', 'Which method should I use?', [], 'UTC_TIMESTAMP(3) - INTERVAL 1 MINUTE');
$q("UPDATE events SET job_id = 'JOB-C0' WHERE event_id = 'EC1'");
$ids = static fn(): array => array_column(co_inbox_list($db, 'owner', 'owner@example.org')['items'], 'chatId');
$wakeJobs = static fn(): array => $q("SELECT job_id, request FROM jobs WHERE chat_id = ? AND job_id <> 'JOB-P0'", [$P]);

// 1. before delivery the raw child question stays visible: it must never vanish unseen
$ok('undelivered child question still waits for the person', in_array($C, $ids(), true));

// an old delivered follow-up of a finished job does not keep the parent "busy" for ever
$q("INSERT INTO job_followups (job_id, chat_id, text, state, created_utc) VALUES ('JOB-P0', ?, 'earlier note', 'delivered', UTC_TIMESTAMP(3))", [$P]);

// a parent that already waited for the child and ended after the answer is not woken
$q("UPDATE events SET created_utc = UTC_TIMESTAMP(3) - INTERVAL 10 SECOND WHERE event_id = 'EP1'");
$ok('parent ended after the answer (it waited for it): no wake', co_subtask_questions($db, true) === 0 && count($wakeJobs()) === 0);
$ok('...and the question stays visible to the person', in_array($C, $ids(), true));
$q("UPDATE events SET created_utc = UTC_TIMESTAMP(3) - INTERVAL 2 MINUTE WHERE event_id = 'EP1'");

// 2. delivery to an idle parent: one queued job, one event, a receipt keyed by the child's answer event
$ok('cron/claim scan delivers', co_subtask_questions($db, true) === 1);
$jobs = $wakeJobs();
$req = $jobs ? json_decode($jobs[0]['request'], true) : [];
$ok('one resume job for the parent', count($jobs) === 1 && ($req['conversation']['sessionId'] ?? '') === 'sess-p'
    && ($req['subtaskQuestion']['eventId'] ?? '') === 'EC1' && ($req['chatId'] ?? '') === $P);
$ok('no permission copied to the parent', !isset($req['grants']) && ($req['permissions'] ?? null) === null);
$ok('system event added to parent', (int)$q("SELECT COUNT(*) n FROM events WHERE chat_id = ? AND author = 'system:subtask-question'", [$P])[0]['n'] === 1);
$ok('receipt recorded', ($r = $q("SELECT data FROM kv WHERE scope = 'subtask-question' AND name = 'EC1'")) && !empty(json_decode($r[0]['data'], true)['jobId']));

// 3. deduplication: the scan again, even forced, delivers nothing more
$ok('repeat scan does not duplicate', co_subtask_questions($db, true) === 0 && count($wakeJobs()) === 1);
$ok('parallel/other caller does not duplicate', co_subtask_question_deliver($db, ['chat_id' => $C, 'event_id' => 'EC1', 'job_id' => 'JOB-C0',
    'parent' => $P, 'text' => 'Which method should I use?']) === false && count($wakeJobs()) === 1);

// 4. only after the guaranteed delivery the raw question leaves the person's list
$ok('delivered child question no longer in the person\'s list', !in_array($C, $ids(), true));

// 4b. the delivery job failing, being cancelled or sitting unclaimed for long brings the question back to the person
$rj = json_decode($q("SELECT data FROM kv WHERE scope = 'subtask-question' AND name = 'EC1'")[0]['data'], true)['jobId'];
$q("UPDATE jobs SET state = 'failed' WHERE job_id = ?", [$rj]);
$ok('failed delivery job: question is back', in_array($C, $ids(), true));
$q("UPDATE jobs SET state = 'inbox', result = NULL, queued_utc = UTC_TIMESTAMP(3) - INTERVAL 1 HOUR WHERE job_id = ?", [$rj]);
$ok('delivery job unclaimed for an hour: question is back', in_array($C, $ids(), true));
$q("UPDATE jobs SET queued_utc = UTC_TIMESTAMP(3) WHERE job_id = ?", [$rj]);
$ok('freshly queued delivery job: question hidden', !in_array($C, $ids(), true));
$q("UPDATE jobs SET state = 'cancelled' WHERE job_id = ?", [$rj]);
$ok('cancelled delivery job: question is back', in_array($C, $ids(), true));

// 5. a parent that is busy (job still running) gets nothing and the question stays visible
$db->query("DELETE FROM jobs WHERE chat_id = '$P' AND job_id <> 'JOB-P0'");
$db->query("DELETE FROM events WHERE chat_id = '$P' AND author = 'system:subtask-question'");
$db->query("DELETE FROM kv WHERE scope = 'subtask-question'");
$q("INSERT INTO jobs (job_id, env, project_id, chat_id, state, request, result, sha, synced_utc)
    VALUES ('JOB-P1', 'owner', 'P1', ?, 'claimed', '{}', NULL, 'x', UTC_TIMESTAMP(3))", [$P]);
$ok('busy parent: not delivered', co_subtask_questions($db, true) === 0 && count($wakeJobs()) === 1 /* JOB-P1 only */);
$ok('busy parent: question still waits for the person', in_array($C, $ids(), true));
$db->query("DELETE FROM jobs WHERE job_id = 'JOB-P1'");

// 6. an archived parent is never woken and the question stays visible
$q("UPDATE chats SET data = '{\"archived\":true}' WHERE chat_id = ?", [$P]);
$ok('archived parent: not delivered', co_subtask_questions($db, true) === 0 && count($wakeJobs()) === 0);
$ok('archived parent: question still visible (not hidden)', in_array($C, $ids(), true));
$q("UPDATE chats SET data = '{}' WHERE chat_id = ?", [$P]);

// 7. a child answered meanwhile is not delivered (stale question)
$ev($C, 'EC2', 2, 'user_message', 'Use method A', ['status' => 'completed']);
$ok('answered child: stale question not delivered', co_subtask_questions($db, true) === 0);
$db->query("DELETE FROM events WHERE event_id = 'EC2'");

// 8. nested chain: the grandchild's question goes to its immediate parent (the child), not the grandparent
$job('JOB-G0', $G, ['agent' => 'claude', 'slave' => ['parentChatId' => $C]]);
$ev($G, 'EG1', 1, 'assistant_message', 'Which file?', [], 'UTC_TIMESTAMP(3) - INTERVAL 1 MINUTE');
$q("UPDATE events SET job_id = 'JOB-G0' WHERE event_id = 'EG1'");
$db->query("DELETE FROM events WHERE event_id = 'EC1'");  // the child's own question is out of this case
$ev($C, 'EC3', 3, 'assistant_message', 'Delegated to a grandchild.', ['sessionId' => 'sess-c'], 'UTC_TIMESTAMP(3) - INTERVAL 90 SECOND');
$q("UPDATE events SET job_id = 'JOB-C0' WHERE event_id = 'EC3'");
co_subtask_questions($db, true);
$childJobs = $q("SELECT request FROM jobs WHERE chat_id = ? AND job_id <> 'JOB-C0'", [$C]);
$ok('nested: grandchild question wakes the child', count($childJobs) === 1
    && (json_decode($childJobs[0]['request'], true)['subtaskQuestion']['chatId'] ?? '') === $G);
$ok('nested: grandparent untouched', count($wakeJobs()) === 0);

// 9. the person's list: archived project / chat / trashed chat are excluded, action cards of a child keep their own scope
$q("INSERT INTO jobs (job_id, env, project_id, chat_id, state, result, sha, synced_utc) VALUES ('JOB-A', 'owner', 'P1', ?, 'completed', '{}', 'x', UTC_TIMESTAMP())", [$P]);
$held = ['type' => 'risky_action_held', 'scope' => $C, 'code' => '4821', 'kind' => 'push', 'summary' => 'git push: Push to GitHub', 'command' => 'git push', 'tainted' => false];
$q("INSERT INTO jobs (job_id, env, project_id, chat_id, state, sha, synced_utc) VALUES ('JOB-C9', 'owner', 'P1', ?, 'claimed', 'x', UTC_TIMESTAMP())", [$C]);
co_actions_from_batch($db, 'JOB-C9', ['events' => [['source' => 'guard', 'type' => 'read_guard', 'content' => json_encode($held)]]]);
$cards = static fn(): array => array_values(array_filter(co_actions_list($db, 'owner'), static fn($a) => true));
$ok('child chat card listed under the child chat (original scope)', count($cards()) === 1 && $cards()[0]['chatId'] === $C);
$q("UPDATE chats SET data = '{\"parent\":{\"kind\":\"subtask\",\"chatId\":\"$P\"},\"archived\":true}' WHERE chat_id = ?", [$C]);
$ok('card of an archived chat not listed', count($cards()) === 0);
$q("UPDATE chats SET data = '{\"parent\":{\"kind\":\"subtask\",\"chatId\":\"$P\"},\"trashedUtc\":\"2026-12-27T00:00:00Z\"}' WHERE chat_id = ?", [$C]);
$ok('card of a trashed chat not listed', count($cards()) === 0);
$q("UPDATE chats SET data = '{\"parent\":{\"kind\":\"subtask\",\"chatId\":\"$P\"}}' WHERE chat_id = ?", [$C]);
$q("UPDATE projects SET archived = 1 WHERE project_id = 'P1'");
$ok('card of an archived project not listed', count($cards()) === 0);
$q("UPDATE projects SET archived = 0 WHERE project_id = 'P1'");

// 10. action_decide: etag, repeat, expiry, archive
$card = $cards()[0]; $id = $card['action']['requestId']; $etag = $card['action']['etag'];
$r = co_action_decide($db, 'owner', 'owner@example.org', $id, 'approved', '');
$ok('missing card version refused', $r['ok'] === false && $r['error'] === 'changed');
$r = co_action_decide($db, 'owner', 'owner@example.org', $id, 'approved', 'deadbeef');
$ok('wrong card version refused', $r['ok'] === false && $r['status'] === 409);
$ok('refusal changed nothing', $q('SELECT state FROM action_requests WHERE id = ?', [$id])[0]['state'] === 'pending');
$q("UPDATE chats SET data = '{\"archived\":true}' WHERE chat_id = ?", [$C]);
$r = co_action_decide($db, 'owner', 'owner@example.org', $id, 'approved', $etag);
$ok('archived chat refused', $r['ok'] === false && $r['error'] === 'expired');
$q("UPDATE chats SET data = '{}' WHERE chat_id = ?", [$C]);
$r = co_action_decide($db, 'owner', 'owner@example.org', $id, 'approved', $etag);
$ok('current version decides', $r['ok'] === true && $r['changed'] === true && $r['code'] === '4821');
$r = co_action_decide($db, 'owner', 'owner@example.org', $id, 'denied', $etag);
$ok('opposite repeat decision refused', $r['ok'] === false && $r['error'] === 'already_decided');
$ok('first decision kept', $q('SELECT state FROM action_requests WHERE id = ?', [$id])[0]['state'] === 'approved');
$r = co_action_decide($db, 'owner', 'owner@example.org', $id, 'approved', $etag);
$ok('same decision repeated is a no-op, not a new decision', $r['ok'] === true && $r['changed'] === false);
// the same hold replayed by the same job does not revive it or move the deadline
$before = $q('SELECT state, expires_utc FROM action_requests WHERE id = ?', [$id])[0];
co_actions_from_batch($db, 'JOB-C9', ['events' => [['source' => 'guard', 'type' => 'read_guard', 'content' => json_encode($held)]]]);
$after = $q('SELECT state, expires_utc FROM action_requests WHERE id = ?', [$id])[0];
$ok('replayed hold does not reopen or extend', $after === $before);
// the same job holding again after the decision (the guard keeps one code per chat) is a new hold: its own time tells it
co_actions_from_batch($db, 'JOB-C9', ['events' => [['source' => 'guard', 'type' => 'read_guard',
    'content' => json_encode(['utc' => gmdate('Y-m-d\TH:i:s\Z', time() + 5)] + $held)]]]);
$ok('same job holding again after the decision reopens it', $q('SELECT state FROM action_requests WHERE id = ?', [$id])[0]['state'] === 'pending');
// a new hold (new job) reopens it with a new card version: the old window cannot decide it
$q("INSERT INTO jobs (job_id, env, project_id, chat_id, state, sha, synced_utc) VALUES ('JOB-C10', 'owner', 'P1', ?, 'claimed', 'x', UTC_TIMESTAMP())", [$C]);
co_actions_from_batch($db, 'JOB-C10', ['events' => [['source' => 'guard', 'type' => 'read_guard',
    'content' => json_encode(['summary' => 'git push: force'] + $held)]]]);
$new = $cards();
$ok('reopened card has a new version', count($new) === 1 && $new[0]['action']['etag'] !== $etag);
$r = co_action_decide($db, 'owner', 'owner@example.org', $id, 'approved', $etag);
$ok('old window cannot decide the updated request', $r['ok'] === false && $r['error'] === 'changed');
// expiry by time
$db->query('UPDATE action_requests SET expires_utc = UTC_TIMESTAMP(3) - INTERVAL 1 MINUTE');
$r = co_action_decide($db, 'owner', 'owner@example.org', $id, 'approved', $new[0]['action']['etag']);
$ok('expired by time refused', $r['ok'] === false && $r['error'] === 'expired');
$ok('foreign environment refused', co_action_decide($db, 'sam', 'sam@example.org', $id, 'approved', '')['status'] === 403);

// 11. a card older than the 50 listed is still decided by id (the list limit is not the check)
$db->query('DELETE FROM action_requests');
$q("INSERT INTO action_requests (chat_id, job_id, env, code, kind, summary, actions, state, created_utc, expires_utc)
    VALUES (?, 'JOB-C9', 'owner', '9001', 'push', 'old card', '[]', 'pending', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3) + INTERVAL 1 DAY)", [$C]);
$old = (int)$db->insert_id;
for ($i = 0; $i < 55; $i++) {
    $cid = sprintf('CHAT-20261227111111-K%03d', $i);
    $mkChat($cid, null);
    $q("INSERT INTO action_requests (chat_id, job_id, env, code, kind, summary, actions, state, created_utc, expires_utc)
        VALUES (?, 'JOB-X', 'owner', ?, 'push', 'card', '[]', 'pending', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3) + INTERVAL 1 DAY)", [$cid, (string)(2000 + $i)]);
}
$ok('50 newest cards listed, the old one is beyond the limit', count(co_actions_list($db, 'owner')) === 50 && !array_filter(co_actions_list($db, 'owner'), static fn($a) => $a['action']['requestId'] === $old));
$r = co_action_decide($db, 'owner', 'owner@example.org', $old, 'denied', co_action_etag($q('SELECT * FROM action_requests WHERE id = ?', [$old])[0]));
$ok('old card beyond the list limit can still be decided', $r['ok'] === true && $r['changed'] === true);

// 12. scan limit: many answers that ask nothing never crowd out a question
$PX = 'CHAT-20261227222222-PX00';
$mkChat($PX, null);
$job('JOB-PX0', $PX, $parentReq);
$ev($PX, 'EPX1', 1, 'assistant_message', 'Delegated.', ['sessionId' => 'sess-px'], 'UTC_TIMESTAMP(3) - INTERVAL 3 HOUR');
$q("UPDATE events SET job_id = 'JOB-PX0' WHERE event_id = 'EPX1'");
for ($i = 0; $i < 104; $i++) {
    $cid = sprintf('CHAT-20261227222222-Q%03d', $i);
    $mkChat($cid, $PX);
    $job("JOB-Q$i", $cid, ['agent' => 'claude', 'slave' => ['parentChatId' => $PX]]);
    $isQ = $i === 103;
    $ev($cid, "EQ$i", 1, 'assistant_message', $isQ ? 'Which one do you want?' : "Done $i.", [], 'UTC_TIMESTAMP(3) - INTERVAL ' . (120 - $i) . ' MINUTE');
    $q('UPDATE events SET job_id = ? WHERE event_id = ?', ["JOB-Q$i", "EQ$i"]);
}
$delivered = 0;
for ($pass = 0; $pass < 3 && !$delivered; $pass++) $delivered += co_subtask_questions($db, true);
$ok('the one question among 103 plain answers is delivered', $delivered === 1
    && (int)$q("SELECT COUNT(*) n FROM jobs WHERE chat_id = ? AND job_id <> 'JOB-PX0'", [$PX])[0]['n'] === 1);
$ok('plain answers got no delivery', (int)$q("SELECT COUNT(*) n FROM events WHERE chat_id = ? AND author = 'system:subtask-question'", [$PX])[0]['n'] === 1);

// 13. parallel children: the second question, asked while the parent was busy with the first one's wake, is delivered too
$PY = 'CHAT-20261227333333-PY00';
$mkChat($PY, null);
$job('JOB-PY0', $PY, $parentReq);
$ev($PY, 'EPY1', 1, 'assistant_message', 'Started two subtasks.', ['sessionId' => 'sess-py'], 'UTC_TIMESTAMP(3) - INTERVAL 10 MINUTE');
$q("UPDATE events SET job_id = 'JOB-PY0' WHERE event_id = 'EPY1'");
foreach ([['Y1', 5], ['Y2', 4]] as [$k, $min]) {
    $cid = "CHAT-20261227333333-$k" . '00';
    $mkChat($cid, $PY);
    $job("JOB-$k", $cid, ['agent' => 'claude', 'slave' => ['parentChatId' => $PY]]);
    $ev($cid, "E$k", 1, 'assistant_message', "Question $k?", [], "UTC_TIMESTAMP(3) - INTERVAL $min MINUTE");
    $q('UPDATE events SET job_id = ? WHERE event_id = ?', ["JOB-$k", "E$k"]);
}
$wakes = static fn(): array => $q("SELECT job_id FROM jobs WHERE chat_id = ? AND job_id <> 'JOB-PY0' ORDER BY queued_utc", [$PY]);
$q("UPDATE kv SET data = '{}' WHERE scope = 'subtask-question' AND name IN ('EY1','EY2')");  // fresh
co_subtask_questions($db, true);
$ok('first question wakes the parent, the second waits for it', count($wakes()) === 1);
$wj = $wakes()[0]['job_id'];
$q("UPDATE jobs SET state = 'completed', result = '{}' WHERE job_id = ?", [$wj]);
$ev($PY, 'EPY2', 3, 'assistant_message', 'Read the first answer.', ['sessionId' => 'sess-py2'], 'UTC_TIMESTAMP(3)');
$q("UPDATE events SET job_id = ? WHERE event_id = 'EPY2'", [$wj]);
co_subtask_questions($db, true);
$ok('after that wake the second question is delivered too (the wake turn did not read it)', count($wakes()) === 2);

echo $fail ? "$fail failed\n" : "all OK\n";
exit($fail ? 1 : 0);
