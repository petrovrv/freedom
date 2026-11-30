<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// Module whatsapp 0.6.2: co_wa_job_tainted() against a throwaway MariaDB (never production) - the chat of a job counts as tainted
// when a job of the chat has a read-guard event or an action of the chat was held as tainted (job events are cleaned after
// 14 days, the held action stays); wa_draft_create then refuses with tainted_chat.
// Driver: python tests/actions-test.py --test whatsapp-draft-test.php
declare(strict_types=1);
require __DIR__ . '/../web/agent/db-lib.php';
require __DIR__ . '/../modules/whatsapp/server/whatsapp-lib.php';
require __DIR__ . '/../modules/whatsapp/server/whatsapp-draft.php';

$db = co_db();
$fail = 0;
$ok = static function (string $name, bool $cond) use (&$fail): void {
    if (!$cond) $fail++;
    echo ($cond ? 'ok   ' : 'FAIL ') . $name . "\n";
};
$db->query("INSERT INTO projects (project_id, env, title, data, sha, synced_utc) VALUES ('P-own', 'owner', 'Mine', '{}', 'x', UTC_TIMESTAMP(3))");
$db->query("INSERT INTO chats (chat_id, project_id, title, created_utc, data, sha, synced_utc) VALUES
    ('CHAT-A', 'P-own', 'Clean', '2026-11-01 10:00:00', '{}', 'x', UTC_TIMESTAMP(3)),
    ('CHAT-B', 'P-own', 'Read-guard event', '2026-11-02 10:00:00', '{}', 'x', UTC_TIMESTAMP(3)),
    ('CHAT-C', 'P-own', 'Held action only', '2026-11-03 10:00:00', '{}', 'x', UTC_TIMESTAMP(3)),
    ('CHAT-D', 'P-own', 'Other guard word', '2026-11-04 10:00:00', '{}', 'x', UTC_TIMESTAMP(3))");
$db->query("INSERT INTO jobs (job_id, env, chat_id, state, request, sha, synced_utc) VALUES
    ('JOB-A', 'owner', 'CHAT-A', 'running', '{}', 'x', UTC_TIMESTAMP(3)), ('JOB-B1', 'owner', 'CHAT-B', 'completed', '{}', 'x', UTC_TIMESTAMP(3)),
    ('JOB-B2', 'owner', 'CHAT-B', 'running', '{}', 'x', UTC_TIMESTAMP(3)), ('JOB-C', 'owner', 'CHAT-C', 'running', '{}', 'x', UTC_TIMESTAMP(3)),
    ('JOB-D', 'owner', 'CHAT-D', 'running', '{}', 'x', UTC_TIMESTAMP(3))");
$ev = static function (string $job, array $e) use ($db): void {
    $st = $db->prepare('INSERT INTO job_events (job_id, first_seq, last_seq, data, created_utc) VALUES (?, 1, 1, ?, UTC_TIMESTAMP(3))');
    $json = json_encode(['events' => [$e]]);
    $st->bind_param('ss', $job, $json);
    $st->execute();
};
$ev('JOB-B1', ['source' => 'guard', 'type' => 'read_guard']);                  // an earlier job of the chat met the injection
$ev('JOB-D', ['source' => 'guard', 'type' => 'readXguard', 'note' => 'read guard']);   // '_' is no wildcard: not a match
$db->query("INSERT INTO action_requests (chat_id, job_id, env, code, kind, summary, tainted, state, created_utc, expires_utc)
    VALUES ('CHAT-C', 'JOB-C', 'owner', 'ABCD', 'send', 'x', 1, 'pending', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))");

$ctx = static fn(string $job): array => ['db' => $db, 'jobId' => $job];
$ok('clean chat: not tainted', co_wa_job_tainted($ctx('JOB-A')) === false);
$ok('a read-guard event of an earlier job of the chat: tainted (seen from a later job)', co_wa_job_tainted($ctx('JOB-B2')) === true);
$ok('a tainted held action without job events: tainted', co_wa_job_tainted($ctx('JOB-C')) === true);
$ok('"_" of read_guard is no wildcard', co_wa_job_tainted($ctx('JOB-D')) === false);
$ok('unknown job or no job: not tainted (nothing to read)', co_wa_job_tainted($ctx('JOB-X')) === false && co_wa_job_tainted(['db' => $db]) === false);

$stateDir = sys_get_temp_dir() . '/wa-draft-db-' . bin2hex(random_bytes(4));
$owner = ['db' => $db, 'stateDir' => $stateDir, 'myEnv' => 'owner', 'owner' => true, 'actor' => 'agent'];
$refused = false;
try { co_wa_draft_create($owner + ['jobId' => 'JOB-B2'], ['to' => 'Anna', 'text' => 'x', 'purpose' => 'can tell the address']); }
catch (InvalidArgumentException $e) { $refused = $e->getMessage() === 'tainted_chat'; }
$ok('wa_draft_create refuses in a tainted chat', $refused);
$ok('wa_draft_create works in a clean chat', co_wa_draft_create($owner + ['jobId' => 'JOB-A'], ['to' => 'Anna', 'text' => 'x'])['state'] === 'draft');
array_map('unlink', glob("$stateDir/*") ?: []);
@rmdir($stateDir);
echo $fail === 0 ? "all ok\n" : "$fail FAILED\n";
exit($fail === 0 ? 0 : 1);
