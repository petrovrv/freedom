<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// chat-autoarchive.php (2026-12-13): chats of the owner's environment without new messages for N days (60 by default) go to
// the archive by themselves, the same way as the Archive button of CO Web (data.archived = true in the database and in chat.json),
// without asking. Restore in CO Web brings a chat back. Left alone: chats with a running job, a chat that a project schedule
// uses, family, module, draft, trashed and shared chats (or of a shared project), chats of archived/family projects, and a chat
// whose subchat is still in use (a folder stays while something inside lives).
// Called from watch-cron.php every 5 minutes; works at night 03-05 Brussels, up to CO_AUTOARCHIVE_BATCH chats per call, until
// nothing is left for the day. Settings in meta: chat_autoarchive = off (switch off), chat_autoarchive_days = N.
// Manual run: php chat-autoarchive.php report | apply [N]
declare(strict_types=1);

require_once __DIR__ . '/boot.php';
require_once CO_AGENT_WEB . '/db-lib.php';
require_once CO_AGENT_WEB . '/drive-lib.php';
require_once CO_AGENT_WEB . '/files-lib.php';
require_once CO_AGENT_WEB . '/members-lib.php';

const CO_AUTOARCHIVE_DAYS = 60;
const CO_AUTOARCHIVE_BATCH = 40;

function co_autoarchive_meta(mysqli $db, string $k): ?string
{
    $st = $db->prepare('SELECT v FROM meta WHERE k = ?');
    $st->execute([$k]);
    $v = $st->get_result()->fetch_row()[0] ?? null;
    $st->close();
    return $v === null ? null : (string)$v;
}

function co_autoarchive_mark(mysqli $db, string $k, string $v): void
{
    $st = $db->prepare('REPLACE INTO meta (k, v) VALUES (?, ?)');
    $st->execute([$k, $v]);
    $st->close();
}

/** The place parent of a chat as CO Web (chatTree.ts placeParent): data.folder when set, else data.parent.chatId. */
function co_autoarchive_parent(array $d): ?string
{
    if (is_string($d['folder'] ?? null)) return $d['folder'] !== '' ? $d['folder'] : null;
    $p = $d['parent']['chatId'] ?? null;
    return is_string($p) && $p !== '' ? $p : null;
}

/**
 * Chats of $env to archive now: [{chatId, projectId, title, last}], oldest activity first. Activity = the newest event of the
 * chat, else its creation. A chat qualifies only when it and every live (not archived, not trashed) subchat qualify.
 */
function co_autoarchive_candidates(mysqli $db, string $env, int $days): array
{
    $st = $db->prepare(
        "SELECT c.chat_id, c.project_id, c.title, c.data, c.folder_id,
                GREATEST(COALESCE((SELECT MAX(e.created_utc) FROM events e WHERE e.chat_id = c.chat_id), '1970-01-01'),
                         COALESCE(c.created_utc, '1970-01-01')) AS last
           FROM chats c JOIN projects p ON p.project_id = c.project_id
          WHERE p.env = ? AND p.archived = 0");
    $st->execute([$env]);
    $rows = $st->get_result()->fetch_all(MYSQLI_ASSOC);
    $st->close();
    if (!$rows) return [];

    $projFamily = [];
    $st = $db->prepare('SELECT project_id, data FROM projects WHERE env = ? AND archived = 0');
    $st->execute([$env]);
    foreach ($st->get_result()->fetch_all(MYSQLI_NUM) as $p) {
        $d = json_decode((string)$p[1], true);
        $projFamily[(string)$p[0]] = is_array($d) && (!empty($d['family']) || !empty($d['archived']));
    }
    $st->close();

    $busy = [];
    foreach ($db->query("SELECT DISTINCT chat_id FROM jobs WHERE chat_id IS NOT NULL AND result IS NULL AND state IN ('inbox', 'claimed')")
                 ->fetch_all(MYSQLI_NUM) as $j) $busy[(string)$j[0]] = true;
    $sharedChat = $sharedProject = [];
    foreach ($db->query("SELECT kind, target_id FROM shares")->fetch_all(MYSQLI_NUM) as $s) {
        if ($s[0] === 'chat') $sharedChat[(string)$s[1]] = true;
        elseif ($s[0] === 'project') $sharedProject[(string)$s[1]] = true;
    }
    // chats a project schedule runs in (kv project:<id>/schedules, a copy of schedules.json), switched off ones too
    $scheduled = [];
    foreach ($db->query("SELECT data FROM kv WHERE scope LIKE 'project:%' AND name = 'schedules'")->fetch_all(MYSQLI_NUM) as $k) {
        $d = json_decode((string)$k[0], true);
        if (is_array($d) && isset($d['scope']) && is_array($d['data'] ?? null)) $d = $d['data'];
        foreach (is_array($d['schedules'] ?? null) ? $d['schedules'] : [] as $s) {
            if (is_array($s) && is_string($s['chatId'] ?? null)) $scheduled[$s['chatId']] = true;
        }
    }

    $cutoff = gmdate('Y-m-d H:i:s', time() - $days * 86400);
    $chats = $kids = [];
    foreach ($rows as $r) {
        $d = json_decode((string)$r['data'], true);
        if (!is_array($d)) continue;
        $id = (string)$r['chat_id'];
        if (!empty($d['archived']) || !empty($d['trashedUtc']) || !empty($d['deletedUtc'])) continue; // not live: ignored in the tree
        $old = (string)$r['last'] < $cutoff;
        $keep = !$old || isset($busy[$id]) || isset($scheduled[$id]) || isset($sharedChat[$id]) || isset($sharedProject[(string)$r['project_id']])
            || !empty($projFamily[(string)$r['project_id']]) || !empty($d['family']) || !empty($d['moduleChat']) || !empty($d['draft'])
            || !empty($d['inbox']);
        $chats[$id] = ['row' => $r, 'data' => $d, 'keep' => $keep];
        $parent = co_autoarchive_parent($d);
        if ($parent !== null && $parent !== $id) $kids[$parent][] = $id;
    }
    // a chat with a kept subchat (at any depth) is kept too
    $memo = [];
    $kept = static function (string $id, array $path = []) use (&$kept, &$memo, $chats, $kids): bool {
        if (isset($memo[$id])) return $memo[$id];
        if (isset($path[$id])) return false; // a loop of parent links: judged by the chats themselves
        $path[$id] = true;
        $k = $chats[$id]['keep'];
        foreach ($kids[$id] ?? [] as $c) if (isset($chats[$c]) && $kept($c, $path)) { $k = true; break; }
        return $memo[$id] = $k;
    };
    $out = [];
    foreach ($chats as $id => $c) {
        if ($kept((string)$id)) continue;
        $out[] = ['chatId' => (string)$id, 'projectId' => (string)$c['row']['project_id'], 'title' => (string)($c['row']['title'] ?? ''),
            'last' => (string)$c['row']['last'], 'folderId' => (string)($c['row']['folder_id'] ?? ''), 'data' => $c['data']];
    }
    usort($out, static fn($a, $b) => strcmp($a['last'], $b['last']));
    return $out;
}

/**
 * Archives one chat as CO Web's Archive button (workbench.ts updateChatMeta): the database first (newer updatedUtc wins over a
 * delayed Drive copy, drive-sync keepNewerChats), then chat.json on Drive (best effort; a failure is reported, the database
 * copy stays). Returns null on success or the reason.
 */
function co_autoarchive_one(mysqli $db, array $c, string $env, int $days): ?string
{
    // Every writer of chats and events (co_db_put) holds the objects lock: under it the chat is judged again from the database
    // as it is now (a new message, a job, a live subchat since the batch was listed keep it), and the write follows in the same
    // hold (GET_LOCK is re-entrant per session, co_db_put takes and releases it once more).
    require_once CO_AGENT_WEB . '/objstore-lib.php';
    co_obj_lock($db);
    try {
        $still = false;
        foreach (co_autoarchive_candidates($db, $env, $days) as $x) if ($x['chatId'] === $c['chatId']) { $still = true; $c = $x; break; }
        if (!$still) return 'skip: active again';
        $doc = array_merge($c['data'], ['archived' => true, 'autoArchivedUtc' => gmdate('Y-m-d\TH:i:s.v\Z'), 'updatedUtc' => gmdate('Y-m-d\TH:i:s.v\Z')]);
        $doc['chatId'] = $c['chatId'];
        $doc['projectId'] = $doc['projectId'] ?? $c['projectId'];
        $r = co_db_put(['chats' => [$doc]], true, true);
    } finally {
        co_obj_unlock($db);
    }
    if ($r['rejected'] || $r['skipped']) return 'database: ' . json_encode($r['rejected'] ?: 'stale');
    if ($c['folderId'] === '') return null;
    try {
        $meta = co_files_drive_find($c['folderId'], '/chats/' . $c['chatId'] . '/chat.json', $c['chatId']);
        $file = $meta['id'] ?? null;
        $json = json_encode(array_diff_key($doc, ['folderId' => 1, 'legacy' => 1, 'shareRole' => 1]),
            JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        if (is_string($file)) co_drive_update_text($file, $json, 'application/json');
        else co_drive_create_text($c['folderId'], 'chat.json', $json, 'application/json');
    } catch (Throwable $e) {
        return 'drive (database archived): ' . $e->getMessage();
    }
    return null;
}

/** One batch for the owner's environment; $apply false only lists. */
function co_autoarchive_run(bool $apply, int $limit = CO_AUTOARCHIVE_BATCH, ?int $days = null): array
{
    $db = co_db();
    $env = co_owner_env();
    if ($env === '') return ['ok' => false, 'error' => 'no owner environment'];
    $days ??= max(14, (int)(co_autoarchive_meta($db, 'chat_autoarchive_days') ?? CO_AUTOARCHIVE_DAYS));
    $all = co_autoarchive_candidates($db, $env, $days);
    // chats whose database write failed today are not tried again until tomorrow, so they cannot hold up the rest of the queue
    $day = gmdate('Y-m-d');
    $bad = json_decode((string)co_autoarchive_meta($db, 'chat_autoarchive_failed'), true);
    $bad = is_array($bad) && ($bad['day'] ?? null) === $day && is_array($bad['ids'] ?? null) ? $bad['ids'] : [];
    $todo = array_values(array_filter($all, static fn($c) => !in_array($c['chatId'], $bad, true)));
    $done = $failed = [];
    if ($apply) {
        foreach (array_slice($todo, 0, $limit) as $c) {
            try {
                $why = co_autoarchive_one(co_db(), $c, $env, $days);
            } catch (Throwable $e) {
                $why = 'database: ' . $e->getMessage();
            }
            if ($why === null || str_starts_with($why, 'drive ')) $done[] = $c['chatId'] . ' ' . $c['title'];
            if ($why !== null && !str_starts_with($why, 'skip:')) $failed[] = $c['chatId'] . ': ' . $why;
            if ($why !== null && str_starts_with($why, 'database:')) $bad[] = $c['chatId'];
        }
        if ($bad) co_autoarchive_mark($db, 'chat_autoarchive_failed', json_encode(['day' => $day, 'ids' => array_values(array_unique($bad))]));
    }
    return ['ok' => true, 'env' => $env, 'days' => $days, 'candidates' => count($all), 'todo' => count($todo), 'archived' => $done, 'failed' => $failed,
        'list' => $apply ? [] : array_map(static fn($c) => substr($c['last'], 0, 10) . ' ' . $c['projectId'] . ' ' . $c['chatId'] . ' ' . $c['title'], $all)];
}

/** The cron step: nights 03-05 Brussels, batches until nothing is left today. Returns a log line or null. */
function co_autoarchive_cron(): ?string
{
    $db = co_db();
    if (co_autoarchive_meta($db, 'chat_autoarchive') === 'off') return null;
    $now = new DateTimeImmutable('now', new DateTimeZone('Europe/Brussels'));
    $h = (int)$now->format('G');
    if ($h < 3 || $h >= 6) return null;
    $day = $now->format('Y-m-d');
    if (co_autoarchive_meta($db, 'chat_autoarchive_day') === $day) return null;
    $r = co_autoarchive_run(true);
    // done for today when this batch reached every chat left (failed ones are tried again tomorrow)
    if (!$r['ok'] || $r['todo'] <= CO_AUTOARCHIVE_BATCH) co_autoarchive_mark($db, 'chat_autoarchive_day', $day);
    if (!empty($r['archived']) || !empty($r['failed'])) {
        co_autoarchive_mark($db, 'chat_autoarchive_last', json_encode(['utc' => gmdate('c')] + $r, JSON_UNESCAPED_UNICODE));
        return 'chat-autoarchive: ' . count($r['archived']) . ' archived, ' . count($r['failed']) . ' failed' . ($r['failed'] ? ' (' . implode('; ', $r['failed']) . ')' : '');
    }
    return null;
}

if (PHP_SAPI === 'cli' && realpath($_SERVER['SCRIPT_FILENAME'] ?? '') === __FILE__) {
    $cmd = $argv[1] ?? 'report';
    if (!in_array($cmd, ['report', 'apply'], true)) {
        fwrite(STDERR, "usage: php chat-autoarchive.php report | apply [N]\n");
        exit(2);
    }
    echo json_encode(co_autoarchive_run($cmd === 'apply', max(1, (int)($argv[2] ?? CO_AUTOARCHIVE_BATCH))),
        JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), "\n";
}
