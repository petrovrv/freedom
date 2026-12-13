<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// Automatic archive of inactive chats (cron/chat-autoarchive.php) against a throwaway MariaDB (never production).
// Driver: python tests/actions-test.py --test chat-autoarchive-test.php
declare(strict_types=1);
define('CO_AGENT_WEB', realpath(__DIR__ . '/../web/agent'));
require __DIR__ . '/../cron/chat-autoarchive.php';

$db = co_db();
$fail = 0;
$ok = static function (string $name, bool $cond) use (&$fail): void {
    if (!$cond) $fail++;
    echo ($cond ? 'ok   ' : 'FAIL ') . $name . "\n";
};
$q = static function (string $sql, array $p = []) use ($db): void {
    $st = $db->prepare($sql);
    $st->execute($p);
    $st->close();
};
foreach (['events', 'chats', 'projects', 'shares', 'kv', 'jobs'] as $t) $db->query("DELETE FROM $t");
$old = gmdate('Y-m-d H:i:s', time() - 90 * 86400);
$new = gmdate('Y-m-d H:i:s', time() - 5 * 86400);
$q("INSERT INTO projects (project_id, env, title, data, sha, synced_utc) VALUES
    ('P1', 'owner', 'Main', '{}', 'x', UTC_TIMESTAMP()), ('P2', 'owner', 'Fam', '{\"family\":true}', 'x', UTC_TIMESTAMP()),
    ('P3', 'owner', 'Shared', '{}', 'x', UTC_TIMESTAMP()), ('P4', 'sam', 'Sam', '{}', 'x', UTC_TIMESTAMP())");
$chat = static function (string $id, string $p, array $data, string $created) use ($q): void {
    $d = json_encode(['chatId' => $id, 'projectId' => $p, 'title' => $id, 'updatedUtc' => '2026-01-01T00:00:00.000Z'] + $data);
    $q('INSERT INTO chats (chat_id, project_id, title, created_utc, updated_utc, data, sha, synced_utc) VALUES (?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())',
        [$id, $p, $id, $created, '2026-01-01 00:00:00', $d, hash('sha256', $d)]);
};
$event = static function (string $chatId, string $utc) use ($q): void {
    static $n = 0;
    $n++;
    $q("INSERT INTO events (event_id, chat_id, seq, type, created_utc, text, data, sha, synced_utc) VALUES (?, ?, ?, 'user_message', ?, 'x', '{}', 'x', UTC_TIMESTAMP())",
        ["E$n", $chatId, $n, $utc]);
};
$chat('C-OLD', 'P1', [], $old);           $event('C-OLD', $old);          // archived
$chat('C-NEW', 'P1', [], $old);           $event('C-NEW', $new);          // recent message: kept
$chat('C-FRESH', 'P1', [], $new);                                          // created recently, no messages: kept
$chat('C-EMPTY', 'P1', [], $old);                                          // old, no messages: archived
$chat('C-JOB', 'P1', [], $old);           $event('C-JOB', $old);          // running job: kept
$q("INSERT INTO jobs (job_id, chat_id, state, sha, synced_utc) VALUES ('J1', 'C-JOB', 'claimed', 'x', UTC_TIMESTAMP())");
$chat('C-SCHED', 'P1', [], $old);                                          // a schedule runs here: kept
$q("INSERT INTO kv (scope, name, data, sha, updated_utc) VALUES ('project:P1', 'schedules', ?, 'x', UTC_TIMESTAMP())",
    [json_encode(['scope' => 'project:P1', 'name' => 'schedules', 'data' => ['schedules' => [['id' => 's1', 'cron' => '0 8 * * *', 'chatId' => 'C-SCHED', 'enabled' => false]]]])]);
$chat('C-FAMPROJ', 'P2', [], $old);                                        // family project: kept
$chat('C-FAM', 'P1', ['family' => true], $old);                            // family chat: kept
$chat('C-MOD', 'P1', ['moduleChat' => 'x'], $old);                         // module chat: kept
$chat('C-DONE', 'P1', ['archived' => true], $old);                         // already archived: not listed
$chat('C-TRASH', 'P1', ['trashedUtc' => '2026-01-01T00:00:00Z'], $old);    // trashed: not listed
$chat('C-SHPROJ', 'P3', [], $old);                                         // shared project: kept
$q("INSERT INTO shares (kind, target_id, env, role, created_utc, added_by) VALUES ('project', 'P3', 'sam', 'editor', UTC_TIMESTAMP(), 'o@example.org')");
$chat('C-SAM', 'P4', [], $old);                                            // another environment: not touched
$chat('F-LIVE', 'P1', [], $old);          $chat('F-LIVE-KID', 'P1', ['folder' => 'F-LIVE'], $old); $event('F-LIVE-KID', $new); // folder with a live subchat: kept
$chat('F-DEAD', 'P1', [], $old);          $chat('F-DEAD-KID', 'P1', ['parent' => ['chatId' => 'F-DEAD']], $old);           // whole tree archived
$chat('F-ARCH', 'P1', [], $old);          $chat('F-ARCH-KID', 'P1', ['folder' => 'F-ARCH', 'archived' => true], $new);       // archived kid does not keep it

$r = co_autoarchive_run(false);
$ids = array_map(static fn($l) => explode(' ', $l)[2], $r['list']);
sort($ids);
$ok('report lists exactly the inactive chats', $ids === ['C-EMPTY', 'C-OLD', 'F-ARCH', 'F-DEAD', 'F-DEAD-KID']);
$ok('report changes nothing', !$r['archived'] && !isset(json_decode((string)$db->query("SELECT data FROM chats WHERE chat_id = 'C-OLD'")->fetch_row()[0], true)['archived']));

$r = co_autoarchive_run(true, 3);
$ok('batch limit', count($r['archived']) === 3 && !$r['failed']);
$r = co_autoarchive_run(true);
$ok('the rest in the next batch', count($r['archived']) === 2 && $r['candidates'] === 2);
$arch = [];
foreach ($db->query('SELECT chat_id, data, updated_utc FROM chats')->fetch_all(MYSQLI_NUM) as $row) {
    $d = json_decode((string)$row[1], true);
    if (!empty($d['archived'])) $arch[] = $row[0];
    if ($row[0] === 'C-OLD') {
        $ok('archived as CO Web does', $d['archived'] === true && is_string($d['autoArchivedUtc'] ?? null) && $d['title'] === 'C-OLD'
            && substr((string)$row[2], 0, 10) === gmdate('Y-m-d'));
    }
}
sort($arch);
$ok('exactly these are archived', $arch === ['C-DONE', 'C-EMPTY', 'C-OLD', 'F-ARCH', 'F-ARCH-KID', 'F-DEAD', 'F-DEAD-KID']);
$ok('nothing left', co_autoarchive_run(false)['candidates'] === 0);

// a delayed Drive copy (older updatedUtc, archived missing) does not bring the chat back
$d = json_decode((string)$db->query("SELECT data FROM chats WHERE chat_id = 'C-OLD'")->fetch_row()[0], true);
unset($d['archived']);
$d['updatedUtc'] = '2026-02-01T00:00:00.000Z';
co_db_put(['chats' => [$d]], false, true);
$ok('stale import keeps the archive', json_decode((string)$db->query("SELECT data FROM chats WHERE chat_id = 'C-OLD'")->fetch_row()[0], true)['archived'] === true);

// a chat listed as old that got a message before the write is left alone
$chat('C-LATE', 'P1', [], $old);
$late = co_autoarchive_run(false)['list'];
$ok('late chat listed', count($late) === 1);
$event('C-LATE', $new);
$c = ['chatId' => 'C-LATE', 'projectId' => 'P1', 'title' => 'C-LATE', 'last' => $old, 'folderId' => '', 'data' => []];
$ok('write re-checks activity', co_autoarchive_one($db, $c, 'owner', 60) === 'skip: active again'
    && !isset(json_decode((string)$db->query("SELECT data FROM chats WHERE chat_id = 'C-LATE'")->fetch_row()[0], true)['archived']));
$ok('objects lock released', (int)$db->query("SELECT IS_USED_LOCK(CONCAT(DATABASE(), '.co_obj_seq')) IS NULL")->fetch_row()[0] === 1);
// a chat that failed today is skipped until tomorrow
$chat('C-BAD', 'P1', [], $old);
$q("REPLACE INTO meta (k, v) VALUES ('chat_autoarchive_failed', ?)", [json_encode(['day' => gmdate('Y-m-d'), 'ids' => ['C-BAD']])]);
$r = co_autoarchive_run(true);
$ok('failed today: skipped', $r['candidates'] === 1 && $r['todo'] === 0 && !$r['archived']);

// switched off
$q("REPLACE INTO meta (k, v) VALUES ('chat_autoarchive', 'off')");
$ok('off: cron does nothing', co_autoarchive_cron() === null);

echo $fail ? "$fail FAILED\n" : "all ok\n";
exit($fail ? 1 : 0);
