<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// catalog-lib.php (schema 31, Freedom F16c.2, SPEC §3.4b): the cataloguer of business cards - a background watcher that reads the
// owner's private chats and keeps a REGISTER OF MENTIONS: which documents, pages, people, organisations, places and notions came
// up in which messages. The code finds the explicit (aiwb://, URLs, paths, file names; catalog-extract-lib.php), Haiku proposes the
// rest, the validator checks every proposal against the source text. This file: the manifest and the two queues (history, new),
// the cursors, the one-transaction record of a block, retries, the budget, the visibility of what is read back, the operations of
// the person (catalog_status / list / set / retry / forget) and of an agent job (catalog_job_list), the tick the cron runs.
//  - rights: a candidate has none of its own; a reader sees it only through evidence of a live, not hidden, current-revision
//    message of a private chat of their own environment (co_catalog_visible, п. 1.1). Chats are checked at every tick and every read.
//  - the register of one environment is never given to another; the environment comes from the session or the job row.
//  - the model runs as the site's tool-free Claude CLI on the owner's subscription: only the owner's environment (п. 5.2).
//  - ids of evidence are made of deterministic parts only, so a replay, other block borders and a nondeterministic model never duplicate.
declare(strict_types=1);
require_once __DIR__ . '/share-lib.php';
require_once __DIR__ . '/catalog-extract-lib.php';
require_once __DIR__ . '/objlinks-lib.php';
require_once __DIR__ . '/watchers-lib.php';
require_once __DIR__ . '/members-lib.php';
require_once __DIR__ . '/catalog-maintenance-lib.php';

const CO_CATALOG_PROC = 'catalog.v1';
const CO_CATALOG_FRAG = 4000;            // a long event is cut on a fixed grid of this many characters (п. 2.3)
const CO_CATALOG_OVERLAP = 200;          // the model also sees this much of the next fragment, so that a name on the border is not lost
const CO_CATALOG_BLOCK_CHARS = 12000;
const CO_CATALOG_BLOCK_EVENTS = 40;
const CO_CATALOG_DAY_HISTORY_CHARS = 4200;   // history by day takes light blocks; the heavy ones wait for the night (п. 2.2)
const CO_CATALOG_EVENT_MAX = 400000;     // characters of one event that are looked at
const CO_CATALOG_LINKS_MAX = 20;         // п. 1.4: links of the cataloguer per chat
const CO_CATALOG_TRIES_MAX = 5;
const CO_CATALOG_RETRY_BASE_SEC = 300;
const CO_CATALOG_LIMITS_STALE_SEC = 3600;
const CO_CATALOG_PILOT_MAX = 50;         // F16c.3: chats of the pilot
const CO_CATALOG_TICK_CALLS_NIGHT = 8;   // calls per tick at night (when the setting callsTick is lower); by day callsTick alone
const CO_CATALOG_HIST_BLOCKS_NIGHT = 6;  // blocks of HISTORY per tick: the new queue is not counted, it goes first and takes what it needs
const CO_CATALOG_HIST_BLOCKS_DAY = 2;
const CO_CATALOG_SAMPLE_MAX = 30;        // pairs of the pilot report for the manual check
const CO_CATALOG_DEFAULTS = ['enabled' => false, 'pilot' => [], 'model' => 'haiku', 'ceiling' => 70, 'budgetHost' => 'home-main', 'nightFrom' => 0, 'nightTo' => 7,
    'timezone' => 'Europe/Brussels', 'limits' => ['callsTick' => 3, 'callsDay' => 300, 'charsCall' => 12000, 'tickSec' => 240]];

/** Seconds an event must be old before it is read (п. 2.1: a minute; a test lowers it). */
function co_catalog_min_age(): int
{
    return max(0, (int)($GLOBALS['co_catalog_min_age'] ?? 60));
}

/** Limits of history blocks per tick and calls per tick at night (constants; a test lowers them through $GLOBALS). */
function co_catalog_hist_blocks_night(): int
{
    return max(0, (int)($GLOBALS['co_catalog_hist_night'] ?? CO_CATALOG_HIST_BLOCKS_NIGHT));
}

function co_catalog_hist_blocks_day(): int
{
    return max(0, (int)($GLOBALS['co_catalog_hist_day'] ?? CO_CATALOG_HIST_BLOCKS_DAY));
}

function co_catalog_tick_calls_night(): int
{
    return max(1, (int)($GLOBALS['co_catalog_calls_night'] ?? CO_CATALOG_TICK_CALLS_NIGHT));
}

function co_catalog_proc(): string
{
    return (string)($GLOBALS['co_catalog_proc'] ?? CO_CATALOG_PROC);
}

function co_catalog_q(mysqli $db, string $sql, array $args = []): array
{
    return co_obj_q($db, $sql, $args);
}

// ---------------------------------------------------------------------------------------------------------------------
// Settings and state (kv env/<env> 'catalog' - the person's; 'catalog-state' - the machine's)
// ---------------------------------------------------------------------------------------------------------------------

function co_catalog_model_ok(mixed $m): bool
{
    return is_string($m) && preg_match('/^(haiku|claude-haiku-[a-z0-9.\-]{1,40})$/', $m) === 1;
}

function co_catalog_settings(mysqli $db, string $env): array
{
    $raw = co_catalog_q($db, "SELECT data FROM kv WHERE scope = ? AND name = 'catalog'", ['env/' . $env])[0]['data'] ?? null;
    $d = $raw !== null ? json_decode((string)$raw, true) : null;
    $d = is_array($d) ? $d : [];
    $s = array_replace(CO_CATALOG_DEFAULTS, array_intersect_key($d, CO_CATALOG_DEFAULTS));
    $s['limits'] = array_replace(CO_CATALOG_DEFAULTS['limits'], is_array($d['limits'] ?? null) ? $d['limits'] : []);
    $s['enabled'] = $s['enabled'] === true;
    $s['pilot'] = is_array($s['pilot']) ? array_values(array_filter($s['pilot'], 'is_string')) : [];
    return $s;
}

function co_catalog_kv_put(mysqli $db, string $env, string $name, array $data): void
{
    $j = co_db_json($data);
    co_catalog_q($db, 'INSERT INTO kv (scope, name, data, sha, updated_utc) VALUES (?, ?, ?, ?, UTC_TIMESTAMP(3))
        ON DUPLICATE KEY UPDATE data = VALUES(data), sha = VALUES(sha), updated_utc = VALUES(updated_utc)', ['env/' . $env, $name, $j, hash('sha256', $j)]);
}

function co_catalog_state_read(mysqli $db, string $env): array
{
    $raw = co_catalog_q($db, "SELECT data FROM kv WHERE scope = ? AND name = 'catalog-state'", ['env/' . $env])[0]['data'] ?? null;
    $d = $raw !== null ? json_decode((string)$raw, true) : null;
    return is_array($d) ? $d : [];
}

function co_catalog_state_put(mysqli $db, string $env, array $patch): array
{
    $s = $patch + co_catalog_state_read($db, $env);
    co_catalog_kv_put($db, $env, 'catalog-state', $s);
    return $s;
}

function co_catalog_stat(mysqli $db, string $env, string $reason, int $n = 1): void
{
    if ($n > 0) {
        co_catalog_q($db, 'INSERT INTO catalog_stats (env, day, reason, n) VALUES (?, UTC_DATE(), ?, ?) ON DUPLICATE KEY UPDATE n = n + VALUES(n)', [$env, mb_substr($reason, 0, 32), $n]);
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The area: private chats of the environment (п. 1.6)
// ---------------------------------------------------------------------------------------------------------------------

/** null = the cataloguer may read this chat now; else the reason: gone | trash | secret | family | shared | level. */
function co_catalog_gate(mysqli $db, string $env, string $chatId): ?string
{
    $row = co_catalog_q($db, 'SELECT p.env FROM chats c JOIN projects p ON p.project_id = c.project_id WHERE c.chat_id = ?', [$chatId])[0] ?? null;
    if ($row === null || (string)$row['env'] !== $env) return 'gone';
    $r = co_obj_resolve($db, co_obj_chat_addr($env, $chatId));
    if ($r === null || !$r['live'] || $r['kind'] !== 'chat') return 'gone';
    if (co_obj_is_stone($db, $r) || (string)share_chat_trashed($db, $chatId) !== '') return 'trash';
    if (co_obj_secret_marked($db, $r)) return 'secret';
    require_once __DIR__ . '/dossier-lib.php';
    require_once __DIR__ . '/family-lib.php';
    if (co_family_chat($db, $chatId) !== null) return 'family';
    if (co_dossier_shared($db, (string)$r['projectId'], $chatId)) return 'shared';
    if (!co_obj_secretary_private($db, $r)) return 'shared';
    if (co_obj_level($db, ['myEnv' => $env, 'admin' => false], $r, false) < CO_OBJ_FULL) return 'level';
    return null;
}

/** A project end of a link: live, not secret, not shared, full for the environment. */
function co_catalog_project_ok(mysqli $db, string $env, array $r): bool
{
    if (!$r['live'] || $r['kind'] !== 'project' || co_obj_secret_marked($db, $r)) return false;
    if (co_catalog_q($db, "SELECT 1 FROM shares WHERE kind = 'project' AND target_id = ? LIMIT 1", [(string)$r['projectId']])) return false;
    return co_obj_level($db, ['myEnv' => $env, 'admin' => false], $r, false) >= CO_OBJ_FULL;
}

/** The manifest (п. 2.2): new chats come in, the area of known chats is checked again (a bounded round per tick). */
function co_catalog_manifest_sync(mysqli $db, string $env, int $recheck = 100): void
{
    $state = co_catalog_state_read($db, $env);
    $at = (string)($state['manifestAt'] ?? '');
    if ($at === '') {
        $at = gmdate('Y-m-d H:i:s');
        co_catalog_state_put($db, $env, ['manifestAt' => $at]);
    }
    $missing = co_catalog_q($db, 'SELECT c.chat_id, c.created_utc FROM chats c JOIN projects p ON p.project_id = c.project_id
        LEFT JOIN catalog_manifest m ON m.env = p.env AND m.chat_id = c.chat_id WHERE p.env = ? AND m.chat_id IS NULL ORDER BY c.chat_id LIMIT 500', [$env]);
    foreach ($missing as $c) {
        $chatId = (string)$c['chat_id'];
        $gate = co_catalog_gate($db, $env, $chatId);
        if ($gate === 'gone') continue;
        // a chat created after the manifest: all its events are "new"; the older ones: the edge of history is the newest event now
        $isNew = (string)$c['created_utc'] !== '' && (string)$c['created_utc'] > $at;
        $edge = $isNew ? null : (co_catalog_q($db, 'SELECT synced_utc, event_id FROM events WHERE chat_id = ? ORDER BY synced_utc DESC, event_id DESC LIMIT 1', [$chatId])[0] ?? null);
        $upto = $edge['synced_utc'] ?? '1970-01-01 00:00:00.000';
        $uptoEv = $edge['event_id'] ?? '';
        co_catalog_q($db, 'INSERT IGNORE INTO catalog_manifest (env, chat_id, upto_synced, upto_event, state, reason, created_utc, updated_utc)
            VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))', [$env, $chatId, $upto, $uptoEv, $gate === null ? 'active' : 'excluded', $gate]);
        co_catalog_q($db, "INSERT IGNORE INTO catalog_cursor (env, chat_id, queue, seq, event_id, `off`, mark_synced, mark_event, updated_utc) VALUES
            (?, ?, 'history', NULL, NULL, 0, NULL, NULL, UTC_TIMESTAMP(3)), (?, ?, 'new', NULL, NULL, 0, ?, ?, UTC_TIMESTAMP(3))", [$env, $chatId, $env, $chatId, $upto, $uptoEv]);
    }
    foreach (co_catalog_q($db, 'SELECT chat_id, state, reason FROM catalog_manifest WHERE env = ? ORDER BY updated_utc LIMIT ' . max(1, $recheck), [$env]) as $m) {
        $gate = co_catalog_gate($db, $env, (string)$m['chat_id']);
        if ($gate === 'gone') {
            co_catalog_forget_chat($db, (string)$m['chat_id']);
            continue;
        }
        co_catalog_q($db, 'UPDATE catalog_manifest SET state = ?, reason = ?, updated_utc = UTC_TIMESTAMP(3) WHERE env = ? AND chat_id = ?',
            [$gate === null ? 'active' : 'excluded', $gate, $env, $m['chat_id']]);
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// Pilot (F16c.3): while the list is not empty both queues read only these chats; the counters of the pilot report are kept per chat
// ---------------------------------------------------------------------------------------------------------------------

/** "AND <col> IN (?, ...)" for the pilot list; '' when the pilot is empty (all allowed chats). */
function co_catalog_pilot_sql(array $set, string $col, array &$args): string
{
    $p = $set['pilot'] ?? [];
    if (!$p) return '';
    array_push($args, ...$p);
    return ' AND ' . $col . ' IN (' . implode(',', array_fill(0, count($p), '?')) . ')';
}

/** A chat id from an id or an address aiwb://<env>/co/chat/<id>; null when it is neither. */
function co_catalog_chat_id_of(mixed $v): ?string
{
    if (!is_string($v)) return null;
    if (preg_match('~^aiwb://[^/]+/co/chat/([A-Za-z0-9_-]{1,60})$~', $v, $m)) return $m[1];
    return preg_match('/^[A-Za-z0-9_-]{1,60}$/', $v) ? $v : null;
}

/** Counters of one chat of the pilot (numbers and codes only): stats by reason, calls, ms, tokens, error codes. */
function co_catalog_pilot_add(mysqli $db, string $env, string $chatId, array $stats = [], ?array $call = null): void
{
    if (!in_array($chatId, co_catalog_settings($db, $env)['pilot'], true)) return;
    $raw = co_catalog_q($db, "SELECT data FROM kv WHERE scope = ? AND name = 'catalog-pilot'", ['env/' . $env])[0]['data'] ?? null;
    $d = $raw !== null ? json_decode((string)$raw, true) : null;
    $d = is_array($d) ? $d : [];
    $c = is_array($d[$chatId] ?? null) ? $d[$chatId] : [];
    $c += ['s' => [], 'calls' => 0, 'ok' => 0, 'ms' => 0, 'tokIn' => 0, 'tokOut' => 0, 'err' => []];
    foreach ($stats as $k => $n) if ($n > 0) $c['s'][(string)$k] = (int)($c['s'][(string)$k] ?? 0) + (int)$n;
    if ($call !== null) {
        $c['calls']++;
        $c['ok'] += (int)$call['ok'];
        $c['ms'] += (int)$call['ms'];
        $u = co_catalog_usage_clean($call['usage'] ?? null);
        $c['tokIn'] += (int)($u['input_tokens'] ?? 0) + (int)($u['cache_creation_input_tokens'] ?? 0) + (int)($u['cache_read_input_tokens'] ?? 0);
        $c['tokOut'] += (int)($u['output_tokens'] ?? 0);
        if ($call['code'] !== null) $c['err'][(string)$call['code']] = (int)($c['err'][(string)$call['code']] ?? 0) + 1;
    }
    $d[$chatId] = $c;
    co_catalog_kv_put($db, $env, 'catalog-pilot', $d);
}

// ---------------------------------------------------------------------------------------------------------------------
// Budget (п. 5.3): the PHP twin of tools/aiwb-budget - by the end of budget day k the used share of the week stays <= k/7
// ---------------------------------------------------------------------------------------------------------------------

/** @return array{ok: bool, reason: string, used?: float, ceiling?: float} */
function co_catalog_budget(mysqli $db, array $set, ?int $now = null): array
{
    $now ??= time();
    $host = preg_match('/^[A-Za-z0-9._-]{1,60}$/', (string)$set['budgetHost']) ? (string)$set['budgetHost'] : 'home-main';
    $raw = co_catalog_q($db, "SELECT data FROM kv WHERE scope = ? AND name = 'limits'", ['host:' . $host])[0]['data'] ?? null;
    $d = $raw !== null ? json_decode((string)$raw, true) : null;
    // the row as Bridge stores it is an envelope {scope, name, data: {agents ...}}; the bare object is read as well
    if (is_array($d) && !isset($d['agents']) && is_array($d['data'] ?? null)) $d = $d['data'];
    $a = is_array($d) ? ($d['agents']['claude'] ?? null) : null;
    if (!is_array($a)) return ['ok' => false, 'reason' => 'no_data'];
    $observed = is_string($a['observedUtc'] ?? null) ? strtotime($a['observedUtc']) : false;
    $week = null;
    $expired = false;
    $lastReset = 0;
    $session = null;
    foreach (is_array($a['windows'] ?? null) ? $a['windows'] : [] as $w) {
        $reset = is_string($w['resetsAtUtc'] ?? null) ? strtotime($w['resetsAtUtc']) : false;
        if ($reset === false) continue;
        $isWeek = ($w['id'] ?? '') === 'week' || (int)($w['windowMinutes'] ?? 0) === 10080;
        if ($reset <= $now) {
            if ($isWeek) {
                $expired = true;
                $lastReset = max($lastReset, $reset);
            }
            continue;
        }
        if ($isWeek) $week = ['used' => (float)($w['usedPercent'] ?? 0), 'reset' => $reset];
        elseif ((int)($w['windowMinutes'] ?? 0) > 0) $session = ['used' => (float)($w['usedPercent'] ?? 0)];
    }
    // only in the first day after the reset and while the snapshot is not older than a week: later "nothing is known" and the pause is stale
    if ($week === null && $expired && $observed !== false && $now < $lastReset + 86400 && $now - $observed <= 8 * 86400) {
        // limits.json is refreshed only while agents run, at night nobody does: a week window that has reset since is a fresh week, used 0
        // (the rule of aiwb-budget); the first day of the week, one probe call per tick refreshes the real numbers
        return ['ok' => true, 'reason' => '', 'assumed' => true, 'used' => 0.0, 'ceiling' => min(100.0 / 7, (float)$set['ceiling'])];
    }
    if ($observed === false || $now - $observed > CO_CATALOG_LIMITS_STALE_SEC) return ['ok' => false, 'reason' => 'stale'];
    if ($week === null) return ['ok' => false, 'reason' => 'no_data'];
    $start = $week['reset'] - 7 * 86400;
    $dayK = min(7, intdiv($now - $start, 86400) + 1);
    $ceiling = min(100.0 * $dayK / 7, (float)$set['ceiling']);
    $out = ['used' => $week['used'], 'ceiling' => $ceiling];
    $status = $a['status'] ?? null;
    if ($status !== null && !in_array($status, ['allowed', 'allowed_warning'], true)) return ['ok' => false, 'reason' => 'status'] + $out;
    if ($session !== null && $session['used'] >= 70.0) return ['ok' => false, 'reason' => 'session'] + $out;
    if ($week['used'] >= $ceiling) return ['ok' => false, 'reason' => 'over'] + $out;
    return ['ok' => true, 'reason' => ''] + $out;
}

function co_catalog_is_night(mysqli $db, string $env, array $set, int $now): bool
{
    $tz = (string)$set['timezone'];
    $p = co_catalog_q($db, "SELECT data FROM kv WHERE scope = ? AND name = 'profile'", ['env/' . $env])[0]['data'] ?? null;
    $pd = $p !== null ? json_decode((string)$p, true) : null;
    if (is_array($pd) && is_string($pd['timezone'] ?? null)) $tz = $pd['timezone'];
    try {
        $h = (int)(new DateTimeImmutable('@' . $now))->setTimezone(new DateTimeZone($tz))->format('G');
    } catch (Throwable) {
        $h = (int)gmdate('G', $now);
    }
    $from = (int)$set['nightFrom'];
    $to = (int)$set['nightTo'];
    return $from > $to ? ($h >= $from || $h < $to) : ($h >= $from && $h < $to);
}

// ---------------------------------------------------------------------------------------------------------------------
// Reading events and forming blocks (п. 2.1-2.3)
// ---------------------------------------------------------------------------------------------------------------------

/** Message events of a chat after a position, in the order of the queue; ready = not younger than a minute. */
function co_catalog_events(mysqli $db, string $chatId, string $queue, array $m, array $cur): array
{
    $sel = "SELECT e.event_id, e.seq, e.type, e.created_utc, e.synced_utc, e.text, JSON_EXTRACT(e.data, '\$.deleted') AS del,
        (e.type = 'assistant_message' AND e.job_id IS NOT NULL AND EXISTS (SELECT 1 FROM jobs j WHERE j.job_id = e.job_id AND j.result IS NULL
            AND COALESCE(j.state, '') NOT IN ('cancelled', 'rejected', 'expired', 'failed', 'error', 'done', 'completed')
            AND COALESCE(j.started_utc, j.synced_utc) >= UTC_TIMESTAMP(3) - INTERVAL 6 HOUR)) AS unclosed,
        (e.synced_utc >= UTC_TIMESTAMP(3) - INTERVAL " . co_catalog_min_age() . " SECOND) AS young
        FROM events e WHERE e.chat_id = ? AND e.type IN ('user_message', 'assistant_message')";
    $args = [$chatId];
    if ($queue === 'history') {
        $sel .= ' AND (e.synced_utc, e.event_id) <= (?, ?)';
        array_push($args, $m['upto_synced'], $m['upto_event']);
        if ($cur['seq'] !== null) {
            $sel .= ' AND (e.seq, e.event_id) >= (?, ?)';
            array_push($args, (int)$cur['seq'], (string)$cur['event_id']);
        }
        $sel .= ' ORDER BY e.seq, e.event_id';
    } else {
        $sel .= ' AND (e.synced_utc, e.event_id) > (?, ?) ORDER BY e.synced_utc, e.event_id';
        array_push($args, (string)($cur['mark_synced'] ?? '1970-01-01 00:00:00.000'), (string)($cur['mark_event'] ?? ''));
    }
    return co_catalog_q($db, $sel . ' LIMIT 200', $args);
}

/** [[from, to], ...] of recorded fragments of an event, merged and sorted. */
function co_catalog_ranges_add(array $r, int $from, int $to): array
{
    $r[] = [$from, $to];
    usort($r, static fn(array $a, array $b): int => $a[0] <=> $b[0]);
    $out = [];
    foreach ($r as [$f, $t]) {
        if ($out && $f <= $out[count($out) - 1][1]) $out[count($out) - 1][1] = max($out[count($out) - 1][1], $t);
        else $out[] = [(int)$f, (int)$t];
    }
    return $out;
}

/** The end of the unbroken coverage from offset 0. */
function co_catalog_ranges_prefix(array $r): int
{
    return $r && (int)$r[0][0] === 0 ? (int)$r[0][1] : 0;
}

function co_catalog_ranges_covers(array $r, int $from, int $to): bool
{
    foreach ($r as [$f, $t]) if ($f <= $from && $t >= $to) return true;
    return false;
}

function co_catalog_ranges_decode(mixed $json): array
{
    $d = json_decode((string)$json, true);
    $out = [];
    foreach (is_array($d) ? $d : [] as $x) if (is_array($x) && count($x) === 2) $out = co_catalog_ranges_add($out, (int)$x[0], (int)$x[1]);
    return $out;
}

/** One piece of work (a fragment of an event) as the model and the validator get it. */
function co_catalog_make_piece(array $e, string $text0, string $rev, int $len, int $off, int $to): array
{
    return ['event_id' => (string)$e['event_id'], 'seq' => (int)$e['seq'], 'role' => $e['type'] === 'user_message' ? 'user' : 'assistant',
        'at' => co_db_iso((string)$e['created_utc']) ?? '', 'rev' => $rev, 'len' => $len, 'off_from' => $off, 'off_to' => $to,
        'win' => mb_substr($text0, max(0, $off - 1), ($to - $off) + CO_CATALOG_OVERLAP + ($off > 0 ? 1 : 0)), 'win_from' => max(0, $off - 1), 'synced' => (string)$e['synced_utc']];
}

/**
 * One block of a chat from one queue: pieces (the events or fragments of them), where the cursor goes after it, whether anything
 * needs the model. Marks old evidence of an edited event stale (п. 2.5). A block that failed is not rebuilt from borders any more:
 * it keeps the list of its events (catalog_blocks.members) and co_catalog_members_pieces reads exactly those.
 * @return array{pieces: list<array>, cursor: array, work: bool}
 */
function co_catalog_scan(mysqli $db, string $env, array $m, string $queue, array $cur, int $maxChars, int $maxEvents): array
{
    $proc = co_catalog_proc();
    $events = co_catalog_events($db, (string)$m['chat_id'], $queue, $m, $cur);
    // what a failed block covers waits for its retry: the queue does not read it again (п. 2.6: the cursor goes on)
    $cover = co_catalog_failed_cover($db, $env, (string)$m['chat_id'], $proc);
    $pieces = [];
    $chars = 0;
    $nEv = 0;
    $after = null;      // cursor after the last event taken fully (or skipped)
    foreach ($events as $e) {
        $eid = (string)$e['event_id'];
        if ((int)$e['young'] === 1 || (int)$e['unclosed'] === 1) break;   // the stream of an answer or a fresh message: later (п. 2.1)
        $pos = ['seq' => (int)$e['seq'], 'event_id' => $eid, 'off' => 0, 'synced' => (string)$e['synced_utc']];
        $text0 = co_catalog_nfc((string)($e['text'] ?? ''));
        if ($e['del'] !== null || trim($text0) === '') {
            if ($e['del'] === null) co_catalog_emptied($db, $env, (string)$m['chat_id'], $eid, (int)$e['seq'], $proc);
            $after = $pos;
            continue;
        }
        $len = mb_strlen($text0);
        $rev = co_catalog_rev($text0);
        $done = co_catalog_q($db, 'SELECT rev, off_done, ranges FROM catalog_done WHERE env = ? AND event_id = ? AND proc = ?', [$env, $eid, $proc])[0] ?? null;
        $ranges = $done !== null && (string)$done['rev'] === $rev ? co_catalog_ranges_decode($done['ranges']) : [];
        if ($done !== null && (string)$done['rev'] !== $rev) {
            // an edited message: what was found in the old text is not given out (п. 2.5), and a failed block no longer waits for it
            co_catalog_q($db, 'UPDATE catalog_evidence SET stale = 1 WHERE env = ? AND event_id = ? AND rev <> ?', [$env, $eid, $rev]);
            co_catalog_blocks_drop_event($db, $env, (string)$m['chat_id'], $eid);
            unset($cover[$eid]);
        }
        // an event written after the block failed over it has another text (or came back from hiding): it leaves that block, the others stay in it
        if (isset($cover[$eid]) && (string)$e['synced_utc'] > (string)($GLOBALS['co_catalog_cover_at'][$eid] ?? '')) {
            co_catalog_blocks_drop_event($db, $env, (string)$m['chat_id'], $eid);
            unset($cover[$eid]);
        }
        $start = $done !== null && (string)$done['rev'] === $rev ? (int)$done['off_done'] : 0;
        if ($queue === 'history' && ($cur['seq'] ?? null) !== null && (string)($cur['event_id'] ?? '') === $eid) $start = max($start, (int)$cur['off']);
        if (isset($cover[$eid])) $start = max($start, $cover[$eid] >= PHP_INT_MAX ? $len : $cover[$eid]);
        $end = min($len, CO_CATALOG_EVENT_MAX);
        if ($start >= $end) {
            $after = $pos;
            continue;
        }
        $added = false;
        $full = true;
        for ($off = intdiv($start, CO_CATALOG_FRAG) * CO_CATALOG_FRAG; $off < $end; $off += CO_CATALOG_FRAG) {
            $to = min($end, $off + CO_CATALOG_FRAG);
            $size = $to - $off;
            if (co_catalog_ranges_covers($ranges, max($off, $start), $to)) continue;   // recorded already (after a failed fragment before it)
            if ($pieces && ($chars + $size > $maxChars || (!$added && $nEv >= $maxEvents))) {
                $full = false;
                break;
            }
            $pieces[] = co_catalog_make_piece($e, $text0, $rev, $len, $off, $to);
            $chars += $size;
            $added = true;
            $after = ['seq' => (int)$e['seq'], 'event_id' => $eid, 'off' => $to, 'synced' => (string)$e['synced_utc'], 'partial' => $to < $end];
        }
        if (!$added && $full) {   // everything from the start on is recorded: the event is passed
            $after = $pos;
            continue;
        }
        if ($added) $nEv++;
        if (!$full) {
            // stopped inside or before this event: a partly taken event keeps the cursor at the cut, an untouched one stays for the next block
            break;
        }
        if ($chars >= $maxChars || $nEv >= $maxEvents) break;
    }
    return ['pieces' => $pieces, 'cursor' => $after, 'work' => $pieces !== []];
}

/**
 * The members of a block: [{e: event_id, f: off_from, t: off_to, r: rev}] in the order of the pieces - what a retry reads, by event id,
 * whatever the events' positions (seq, synced_utc) have become since.
 */
function co_catalog_members_of(array $pieces): array
{
    $by = [];
    foreach ($pieces as $p) {
        $id = (string)$p['event_id'];
        if (!isset($by[$id])) $by[$id] = ['e' => $id, 'f' => (int)$p['off_from'], 't' => (int)$p['off_to'], 'r' => (string)$p['rev']];
        else $by[$id] = ['f' => min($by[$id]['f'], (int)$p['off_from']), 't' => max($by[$id]['t'], (int)$p['off_to'])] + $by[$id];
    }
    return array_values($by);
}

function co_catalog_members_decode(mixed $json): array
{
    $d = json_decode((string)$json, true);
    return is_array($d) ? array_values(array_filter($d, static fn($x): bool => is_array($x) && is_string($x['e'] ?? null))) : [];
}

/**
 * The pieces of a failed block for its retry: exactly its members, found by event id. A deleted or hidden event is skipped; an event whose
 * text changed since (another revision) is left out too - its write moved it past the watermark, so the queue of new reads it (its old
 * evidence is marked stale); the rest are read in their fragments.
 */
function co_catalog_members_pieces(mysqli $db, string $env, string $chatId, array $members): array
{
    $pieces = [];
    foreach ($members as $mb) {
        $e = co_catalog_q($db, "SELECT event_id, seq, type, created_utc, synced_utc, text, JSON_EXTRACT(data, '\$.deleted') AS del FROM events WHERE event_id = ? AND chat_id = ?", [$mb['e'], $chatId])[0] ?? null;
        if ($e === null || $e['del'] !== null) continue;
        $text0 = co_catalog_nfc((string)($e['text'] ?? ''));
        if (trim($text0) === '') continue;
        $rev = co_catalog_rev($text0);
        if ($rev !== (string)($mb['r'] ?? '')) {
            co_catalog_q($db, 'UPDATE catalog_evidence SET stale = 1 WHERE env = ? AND event_id = ? AND rev <> ?', [$env, $mb['e'], $rev]);
            continue;
        }
        $len = mb_strlen($text0);
        $end = min($len, CO_CATALOG_EVENT_MAX, (int)$mb['t'] > 0 ? (int)$mb['t'] : $len);
        for ($off = intdiv((int)$mb['f'], CO_CATALOG_FRAG) * CO_CATALOG_FRAG; $off < $end; $off += CO_CATALOG_FRAG) {
            $pieces[] = co_catalog_make_piece($e, $text0, $rev, $len, $off, min($end, $off + CO_CATALOG_FRAG));
        }
    }
    return $pieces;
}

/** An event leaves the failed blocks that list it (it was edited or came back from hiding); a block left without members is deleted. */
function co_catalog_blocks_drop_event(mysqli $db, string $env, string $chatId, string $eventId): void
{
    foreach (co_catalog_q($db, 'SELECT block_key, members FROM catalog_blocks WHERE env = ? AND chat_id = ?', [$env, $chatId]) as $b) {
        $all = co_catalog_members_decode($b['members']);
        $left = array_values(array_filter($all, static fn(array $x): bool => $x['e'] !== $eventId));
        if (count($left) === count($all)) continue;
        if (!$left) co_catalog_q($db, 'DELETE FROM catalog_blocks WHERE block_key = ?', [$b['block_key']]);
        else co_catalog_q($db, 'UPDATE catalog_blocks SET members = ? WHERE block_key = ?', [co_db_json($left), $b['block_key']]);
    }
}

/**
 * Where failed blocks (retry or failed) leave off in an event: [event_id => offset up to which the queue does not read it again;
 * PHP_INT_MAX = the whole event], by the members of the blocks. The block is read again only by its retry (п. 2.6).
 */
function co_catalog_failed_cover(mysqli $db, string $env, string $chatId, string $proc): array
{
    $out = [];
    $at = [];
    foreach (co_catalog_q($db, 'SELECT members, at FROM catalog_blocks WHERE env = ? AND chat_id = ? AND proc = ?', [$env, $chatId, $proc]) as $b) {
        foreach (co_catalog_members_decode($b['members']) as $mb) {
            $out[$mb['e']] = max($out[$mb['e']] ?? 0, (int)($mb['t'] ?? 0) > 0 ? (int)$mb['t'] : PHP_INT_MAX);
            $at[$mb['e']] = max($at[$mb['e']] ?? '', (string)$b['at']);
        }
    }
    // the time of the newest failure of a block over each event comes with it: an event written after that has a new text (see co_catalog_scan)
    $GLOBALS['co_catalog_cover_at'] = $at;
    return $out;
}

/** Pending counts for the log and the status: [new, history] events not yet recorded. */
function co_catalog_pending(mysqli $db, string $env): array
{
    $new = co_catalog_q($db, "SELECT COUNT(*) AS n, MIN(e.synced_utc) AS oldest FROM catalog_manifest m JOIN catalog_cursor c ON c.env = m.env AND c.chat_id = m.chat_id AND c.queue = 'new'
        JOIN events e ON e.chat_id = m.chat_id AND e.type IN ('user_message', 'assistant_message') AND e.text <> ''
        WHERE m.env = ? AND m.state = 'active' AND (e.synced_utc, e.event_id) > (c.mark_synced, c.mark_event) AND JSON_EXTRACT(e.data, '\$.deleted') IS NULL", [$env])[0];
    $hist = co_catalog_q($db, "SELECT COUNT(*) AS n FROM catalog_manifest m JOIN events e ON e.chat_id = m.chat_id AND e.type IN ('user_message', 'assistant_message') AND e.text <> ''
        LEFT JOIN catalog_done d ON d.env = m.env AND d.event_id = e.event_id AND d.proc = ? AND d.off_done >= d.len
        WHERE m.env = ? AND m.state = 'active' AND (e.synced_utc, e.event_id) <= (m.upto_synced, m.upto_event) AND d.event_id IS NULL AND JSON_EXTRACT(e.data, '\$.deleted') IS NULL", [co_catalog_proc(), $env])[0];
    return ['new' => (int)$new['n'], 'newOldest' => $new['oldest'], 'history' => (int)$hist['n']];
}

// ---------------------------------------------------------------------------------------------------------------------
// The model port and one block (п. 3.2, 5.1, 5.3)
// ---------------------------------------------------------------------------------------------------------------------

/** The CLI call; a test sets $GLOBALS['co_catalog_model_port'] = fn(string $prompt, string $model): array (the JSON of the CLI). */
function co_catalog_model_call(string $prompt, string $model): array
{
    $t = microtime(true);
    $port = $GLOBALS['co_catalog_model_port'] ?? null;
    $j = is_callable($port) ? $port($prompt, $model) : co_agent_claude_json($prompt, $model, 200, false);   // no thinking: the validator checks every quote anyway
    if (!is_array($j) || !isset($j['result'])) throw new RuntimeException('model answer has no result');
    return ['text' => (string)$j['result'], 'usage' => is_array($j['usage'] ?? null) ? $j['usage'] : null, 'ms' => (int)round((microtime(true) - $t) * 1000)];
}

function co_catalog_error_code(Throwable $e): string
{
    $m = strtolower($e->getMessage());
    if (str_contains($m, 'not json') || str_contains($m, 'no result')) return 'bad_json';
    if (str_contains($m, 'timeout') || str_contains($m, 'rc=124') || str_contains($m, 'timed out')) return 'timeout';
    return 'model_error';
}

function co_catalog_block_key(string $env, string $chatId, string $queue, array $pieces, string $proc): string
{
    $first = $pieces[0];
    $last = end($pieces);
    return hash('sha256', implode('|', [$env, $chatId, $queue, $first['event_id'], $last['event_id'], $first['off_from'], $last['off_to'], $proc]));
}

/**
 * Runs one block: code, model, validator, one transaction. Returns {ok, code?, calls: 0|1, drafts, rejected}.
 * $blk: {queue, manifest, scan, retry (block row | null)}. The model is not called when the chat left the area.
 */
function co_catalog_run_block(mysqli $db, string $env, array $set, array $blk): array
{
    $m = $blk['manifest'];
    $chatId = (string)$m['chat_id'];
    $scan = $blk['scan'];
    $pieces = $scan['pieces'];
    $gate = co_catalog_gate($db, $env, $chatId);
    if ($gate !== null) {
        co_catalog_q($db, "UPDATE catalog_manifest SET state = 'excluded', reason = ?, updated_utc = UTC_TIMESTAMP(3) WHERE env = ? AND chat_id = ?", [$gate === 'gone' ? 'trash' : $gate, $env, $chatId]);
        return ['ok' => true, 'skipped' => $gate, 'calls' => 0];
    }
    $proc = co_catalog_proc();
    $drafts = [];
    $links = [];
    $stats = [];
    foreach ($pieces as $p) {
        $x = co_catalog_extract((string)$p['win'], (int)$p['win_from'], (int)$p['off_to'] - (int)$p['win_from'], $env, (int)$p['off_from'] - (int)$p['win_from']);
        foreach ($x['cands'] as $c) {
            $drafts[] = ['kind' => $c['kind'], 'name' => $c['name'], 'key' => $c['key'], 'note' => $c['note'], 'uncertain' => false, 'source' => 'code',
                'evidence' => [['event' => $p['event_id'], 'pos' => $c['pos'], 'rev' => $p['rev'], 'quote' => $c['quote']]]];
        }
        foreach ($x['links'] as $l) $links[] = ['addr' => $l['addr'], 'event_id' => $p['event_id'], 'seq' => $p['seq']];
        foreach ($x['stats'] as $k => $n) $stats[$k] = ($stats[$k] ?? 0) + $n;
    }
    $prompt = co_catalog_prompt($pieces);
    $pending = $blk['pending'] ?? ['new' => 0, 'history' => 0];
    $call = ['ok' => 0, 'ms' => 0, 'usage' => null, 'out' => 0, 'code' => null];
    try {
        $r = co_catalog_model_call($prompt, (string)$set['model']);
        $call = ['ok' => 1, 'ms' => $r['ms'], 'usage' => $r['usage'], 'out' => mb_strlen($r['text']), 'code' => null];
        $answer = co_agent_json_from($r['text']);
        $v = co_catalog_validate($answer, $pieces);
        foreach ($v['stats'] as $k => $n) $stats[$k] = ($stats[$k] ?? 0) + $n;
        foreach ($v['drafts'] as $d) $drafts[] = $d;
        $cl = $answer['candidates'] ?? null;
        // a JSON object instead of the list decodes to an associative array: a malformed answer, the block fails and is retried
        if (!is_array($cl) || ($cl !== [] && array_keys($cl) !== range(0, count($cl) - 1))) throw new RuntimeException('model answer is not JSON');
    } catch (Throwable $e) {
        $code = co_catalog_error_code($e);
        $call['ok'] = 0;
        $call['code'] = $code;
        co_catalog_log_call($db, $env, $set, mb_strlen($prompt), $call, $pending);
        co_catalog_pilot_add($db, $env, $chatId, [], $call);
        return co_catalog_fail_block($db, $env, $blk, $code);
    }
    co_catalog_log_call($db, $env, $set, mb_strlen($prompt), $call, $pending);
    co_catalog_pilot_add($db, $env, $chatId, [], $call);
    try {
        $res = co_obj_write($db, static fn(): array => co_catalog_commit($db, $env, $blk, $drafts, $links, $stats, $proc));
    } catch (Throwable $e) {
        return co_catalog_fail_block($db, $env, $blk, 'commit_error');
    }
    return ['ok' => true, 'calls' => 1, 'drafts' => count($drafts)] + $res;
}

/** The usage block of the CLI goes to the journal as numbers only (names of 40 lowercase letters at most, three levels): no string of the answer can get in. */
function co_catalog_usage_clean(mixed $u, int $depth = 0): array
{
    $out = [];
    if (!is_array($u) || $depth > 2) return $out;
    foreach ($u as $k => $v) {
        if (!is_string($k) || !preg_match('/^[a-z_]{1,40}$/', $k)) continue;
        if (is_int($v) || is_float($v)) $out[$k] = $v;
        elseif (is_array($v)) $out[$k] = co_catalog_usage_clean($v, $depth + 1);
    }
    return $out;
}

/** The journal of calls: a failure to write it never costs the block its record or its retry. */
function co_catalog_log_call(mysqli $db, string $env, array $set, int $charsIn, array $call, array $pending): void
{
    try {
        co_catalog_q($db, 'INSERT INTO catalog_calls (env, at, model, ms, ok, chars_in, chars_out, usage_json, queue_new, queue_history, error_code) VALUES (?, UTC_TIMESTAMP(3), ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [$env, mb_substr((string)$set['model'], 0, 40), $call['ms'], $call['ok'], $charsIn, $call['out'], $call['usage'] === null ? null : co_db_json(co_catalog_usage_clean($call['usage'])), $pending['new'], $pending['history'], $call['code']]);
    } catch (Throwable $e) {
        fwrite(STDERR, 'catalog call journal: ' . get_class($e) . "\n");
    }
}

/** A block that failed: a retry with a delay of 5 min x 2^n; after five failures it is "failed" (п. 2.6). The cursor goes on. */
function co_catalog_fail_block(mysqli $db, string $env, array $blk, string $code): array
{
    $pieces = $blk['scan']['pieces'];
    $chatId = (string)$blk['manifest']['chat_id'];
    $proc = co_catalog_proc();
    $key = $blk['retry']['block_key'] ?? co_catalog_block_key($env, $chatId, $blk['queue'], $pieces, $proc);
    $old = co_catalog_q($db, 'SELECT tries FROM catalog_blocks WHERE block_key = ?', [$key])[0] ?? null;
    $tries = ($old !== null ? (int)$old['tries'] : 0) + 1;
    $state = $tries >= CO_CATALOG_TRIES_MAX ? 'failed' : 'retry';
    $next = gmdate('Y-m-d H:i:s', time() + CO_CATALOG_RETRY_BASE_SEC * (2 ** ($tries - 1)));
    $first = $pieces[0];
    $last = end($pieces);
    co_catalog_q($db, 'INSERT INTO catalog_blocks (block_key, env, chat_id, queue, first_event, last_event, off_from, off_to, members, proc, state, tries, next_at, error_code, at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE members = VALUES(members), state = VALUES(state), tries = VALUES(tries), next_at = VALUES(next_at), error_code = VALUES(error_code), at = VALUES(at)',
        [$key, $env, $chatId, $blk['queue'], $first['event_id'], $last['event_id'], $first['off_from'], $last['off_to'], co_db_json(co_catalog_members_of($pieces)), $proc, $state, $tries, $next, $code]);
    $st = co_catalog_state_read($db, $env);   // calls that failed in a row (a success resets it in co_catalog_commit)
    co_catalog_state_put($db, $env, ['failStreak' => (int)($st['failStreak'] ?? 0) + 1]);
    if ($blk['retry'] === null) co_catalog_move_cursor($db, $env, $chatId, $blk['queue'], $blk['scan']['cursor']);   // the queue goes on past a failed block
    return ['ok' => false, 'code' => $code, 'calls' => 1, 'state' => $state];
}

function co_catalog_move_cursor(mysqli $db, string $env, string $chatId, string $queue, ?array $after): void
{
    if ($after === null) return;
    if ($queue === 'history') {
        co_catalog_q($db, "UPDATE catalog_cursor SET seq = ?, event_id = ?, `off` = ?, updated_utc = UTC_TIMESTAMP(3) WHERE env = ? AND chat_id = ? AND queue = 'history'",
            [$after['seq'], $after['event_id'], (int)$after['off'], $env, $chatId]);
        return;
    }
    // new: the watermark moves to the last event taken FULLY; a partly taken one stays after it (its fragments come from catalog_done)
    $mark = $after['synced'];
    $ev = $after['event_id'];
    if (!empty($after['partial'])) {
        $prev = co_catalog_q($db, "SELECT synced_utc, event_id FROM events WHERE chat_id = ? AND (synced_utc, event_id) < (?, ?) ORDER BY synced_utc DESC, event_id DESC LIMIT 1", [$chatId, $mark, $ev])[0] ?? null;
        if ($prev === null) return;
        [$mark, $ev] = [$prev['synced_utc'], $prev['event_id']];
    }
    co_catalog_q($db, "UPDATE catalog_cursor SET mark_synced = ?, mark_event = ?, updated_utc = UTC_TIMESTAMP(3) WHERE env = ? AND chat_id = ? AND queue = 'new'
        AND (mark_synced IS NULL OR (mark_synced, mark_event) < (?, ?))", [$mark, $ev, $env, $chatId, $mark, $ev]);
}

/** п. 2.4: everything one block found, in one transaction (the caller holds co_obj_write). */
function co_catalog_commit(mysqli $db, string $env, array $blk, array $drafts, array $links, array $stats, string $proc): array
{
    $chatId = (string)$blk['manifest']['chat_id'];
    $pieces = $blk['scan']['pieces'];
    $cids = [];   // candidates this commit touched or emptied: only they are checked for being orphans
    // the text may have changed while the model worked: what was found in an old text is not written; the event stays in the queue of new
    // (its synced_utc is newer than the watermark), the others of the block are recorded
    $changed = [];
    foreach ($pieces as $p) {
        if (isset($changed[$p['event_id']])) continue;
        $row = co_catalog_q($db, 'SELECT text, chat_id FROM events WHERE event_id = ? FOR UPDATE', [$p['event_id']])[0] ?? null;
        if ($row === null || (string)$row['chat_id'] !== $chatId || co_catalog_rev(co_catalog_nfc((string)$row['text'])) !== (string)$p['rev']) $changed[$p['event_id']] = true;
    }
    if ($changed) {
        $pieces = array_values(array_filter($pieces, static fn(array $p): bool => !isset($changed[$p['event_id']])));
        $filtered = [];
        foreach ($drafts as $d) {
            $d['evidence'] = array_values(array_filter($d['evidence'], static fn(array $e): bool => !isset($changed[$e['event']])));
            if ($d['evidence']) $filtered[] = $d;
        }
        $drafts = $filtered;
        $links = array_values(array_filter($links, static fn(array $l): bool => !isset($changed[$l['event_id']])));
        $stats['rev_changed'] = ($stats['rev_changed'] ?? 0) + count($changed);
    }
    // the last net before anything is written (code and model alike): a field that still looks like a secret after all the masking drops the draft
    $clean = [];
    foreach ($drafts as $d) {
        $fields = [(string)$d['name'], (string)$d['key'], (string)($d['note'] ?? '')];
        foreach ($d['evidence'] as $e) $fields[] = (string)$e['quote'];
        foreach ($fields as $f) {
            if ($f !== '' && co_catalog_secret($f) !== null) {
                $stats['secret_final'] = ($stats['secret_final'] ?? 0) + 1;
                continue 2;
            }
        }
        $clean[] = $d;
    }
    $drafts = $clean;
    foreach ($pieces as $p) {
        $eid = $p['event_id'];
        // an edited message: the evidence of its old revision is void
        $oldEv = co_catalog_q($db, 'SELECT DISTINCT candidate_id FROM catalog_evidence WHERE env = ? AND event_id = ? AND rev <> ?', [$env, $eid, $p['rev']]);
        foreach ($oldEv as $c) $cids[(int)$c['candidate_id']] = true;
        co_catalog_q($db, 'DELETE FROM catalog_evidence WHERE env = ? AND event_id = ? AND rev <> ?', [$env, $eid, $p['rev']]);
        $done = co_catalog_q($db, 'SELECT rev, ranges FROM catalog_done WHERE env = ? AND event_id = ? AND proc = ? FOR UPDATE', [$env, $eid, $proc])[0] ?? null;
        if ($oldEv || ($done !== null && (string)$done['rev'] !== (string)$p['rev'])) co_catalog_links_retract($db, $env, $chatId, (int)$p['seq']);   // an edit: the links of the old text are retracted
        // the recorded fragments are kept as ranges: a fragment that succeeded after a failed one counts, and the failed one, when it is retried,
        // closes the gap - off_done is the unbroken prefix of the ranges (п. 2.3, 2.6)
        $ranges = $done !== null && (string)$done['rev'] === $p['rev'] ? co_catalog_ranges_decode($done['ranges']) : [];
        $ranges = co_catalog_ranges_add($ranges, (int)$p['off_from'], (int)$p['off_to']);
        co_catalog_q($db, 'INSERT INTO catalog_done (env, event_id, rev, proc, off_done, ranges, len, at) VALUES (?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3))
            ON DUPLICATE KEY UPDATE rev = VALUES(rev), off_done = VALUES(off_done), ranges = VALUES(ranges), len = VALUES(len), at = VALUES(at)',
            [$env, $eid, $p['rev'], $proc, co_catalog_ranges_prefix($ranges), co_db_json($ranges), $p['len']]);
    }
    $chatTainted = co_obj_chat_tainted($db, $chatId);   // п. 3.6: the marks of read-guard are of the chat; a web page is always tainted
    $added = 0;
    foreach ($drafts as $d) {
        $cid = null;
        foreach ($d['evidence'] as $e) {
            $evId = hash('sha256', implode('|', [$env, $e['event'], $e['rev'], $e['pos'], $d['kind'], $d['key']]));
            $old = co_catalog_q($db, 'SELECT env, event_id, rev FROM catalog_evidence WHERE ev_id = ?', [$evId])[0] ?? null;
            if ($old !== null && ((string)$old['env'] !== $env || (string)$old['event_id'] !== (string)$e['event'] || (string)$old['rev'] !== (string)$e['rev'])) {
                $stats['ev_conflict'] = ($stats['ev_conflict'] ?? 0) + 1;   // the same id from another env, event or revision (п. 2.4): noted by code, not written
                continue;
            }
            if ($cid === null) {
                co_catalog_q($db, 'INSERT INTO catalog_candidates (env, kind, norm_key, name, created_utc, updated_utc) VALUES (?, ?, ?, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))
                    ON DUPLICATE KEY UPDATE updated_utc = VALUES(updated_utc)', [$env, $d['kind'], $d['key'], $d['name']]);
                $cid = (int)co_catalog_q($db, 'SELECT id FROM catalog_candidates WHERE env = ? AND kind = ? AND norm_key = ?', [$env, $d['kind'], $d['key']])[0]['id'];
                $cids[$cid] = true;
            }
            $tainted = $d['kind'] === 'web' || $chatTainted ? 1 : 0;
            co_catalog_q($db, 'INSERT INTO catalog_evidence (ev_id, candidate_id, env, chat_id, event_id, rev, pos, name, quote, note, source, proc, tainted, stale, uncertain, at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, UTC_TIMESTAMP(3))
                ON DUPLICATE KEY UPDATE name = VALUES(name), note = VALUES(note), uncertain = VALUES(uncertain), source = VALUES(source), proc = VALUES(proc), tainted = VALUES(tainted), stale = 0, at = VALUES(at)',
                [$evId, $cid, $env, $chatId, $e['event'], $e['rev'], $e['pos'], mb_substr((string)$d['name'], 0, CO_CATALOG_NAME_MAX), mb_substr((string)$e['quote'], 0, CO_CATALOG_QUOTE_MAX),
                    $d['note'] === null ? null : mb_substr((string)$d['note'], 0, CO_CATALOG_NOTE_MAX), $d['source'], $proc, $tainted, $d['uncertain'] ? 1 : 0]);
            if ($old === null) $added++;
        }
    }
    // a new procedure takes the place of the old one on the events of this block (п. 2.4); ambiguity of people is computed on reading (п. 3.4)
    $evIds = array_values(array_unique(array_column($pieces, 'event_id')));
    if ($evIds) {
        $in = implode(',', array_fill(0, count($evIds), '?'));
        foreach (co_catalog_q($db, "SELECT DISTINCT candidate_id FROM catalog_evidence WHERE env = ? AND proc <> ? AND event_id IN ($in)", array_merge([$env, $proc], $evIds)) as $c) $cids[(int)$c['candidate_id']] = true;
        co_catalog_q($db, "DELETE FROM catalog_evidence WHERE env = ? AND proc <> ? AND event_id IN ($in)", array_merge([$env, $proc], $evIds));
    }
    $linked = 0;
    foreach ($links as $l) $linked += co_catalog_link($db, $env, $chatId, (int)$l['seq'], (string)$l['addr']) ? 1 : 0;
    if ($linked === 0 && $links) $stats['link_skipped'] = ($stats['link_skipped'] ?? 0) + count($links);
    if (($GLOBALS['co_catalog_seq_skips'] ?? 0) > 0) $stats['seq'] = ($stats['seq'] ?? 0) + $GLOBALS['co_catalog_seq_skips'];
    $GLOBALS['co_catalog_seq_skips'] = 0;
    co_catalog_orphans($db, $env, array_keys($cids));
    foreach ($stats as $k => $n) co_catalog_stat($db, $env, (string)$k, (int)$n);
    co_catalog_pilot_add($db, $env, $chatId, $stats);
    if ($blk['retry'] !== null) {
        co_catalog_q($db, 'DELETE FROM catalog_blocks WHERE block_key = ?', [$blk['retry']['block_key']]);
    } else {
        co_catalog_move_cursor($db, $env, $chatId, $blk['queue'], $blk['scan']['cursor']);
    }
    $st = co_catalog_state_read($db, $env);
    if ((int)($st['failStreak'] ?? 0) > 0) co_catalog_state_put($db, $env, ['failStreak' => 0]);
    return ['added' => $added, 'linked' => $linked];
}

/**
 * п. 1.4: a link message -> chat / project / message of the same environment from an explicit aiwb://…/co/… in the text. Both ends live and
 * visible in full, the chat of both inside the area; no other row between the two (either direction, any state, any rule - a rejected one
 * blocks); at most CO_CATALOG_LINKS_MAX per chat; only for a message whose seq is unambiguous (co_catalog_seq_ok). Proposed, weight 0.5,
 * type mentions, by catalog. Held under co_obj_write.
 */
function co_catalog_link(mysqli $db, string $env, string $chatId, int $seq, string $addr): bool
{
    if (!co_catalog_seq_ok($db, $chatId, $seq)) {
        $GLOBALS['co_catalog_seq_skips'] = ($GLOBALS['co_catalog_seq_skips'] ?? 0) + 1;
        return false;
    }
    $from = co_obj_resolve($db, co_obj_msg_addr($env, $chatId, $seq));
    $to = co_obj_resolve($db, $addr);
    if ($from === null || !$from['live'] || $to === null || !$to['live'] || (string)$to['env'] !== $env || $to['addr'] === $from['addr']) return false;
    if ($to['kind'] === 'project') {
        if (!co_catalog_project_ok($db, $env, $to)) return false;
    } elseif (in_array($to['kind'], ['chat', 'message'], true)) {
        if ($to['kind'] === 'chat' && (string)$to['chatId'] === $chatId) return false;
        if (co_catalog_gate($db, $env, (string)$to['chatId']) !== null) return false;
        if (co_obj_level($db, ['myEnv' => $env, 'admin' => false], $to, false) < CO_OBJ_FULL) return false;
    } else {
        return false;
    }
    if (co_catalog_gate($db, $env, $chatId) !== null) return false;
    co_decay_mention_pair($db,$env,$from['addr'],$addr,$from['addr'],null,'catalog.explicit.v1');
    $rows = co_catalog_q($db, 'SELECT id, from_hash, by_who, rule, state, deleted, decay_deleted FROM links WHERE (from_hash = ? AND to_hash = ?) OR (from_hash = ? AND to_hash = ?)', [$from['hash'], $to['hash'], $to['hash'], $from['hash']]);
    $revive = null;
    foreach ($rows as $r) {
        // the pair rule: any row blocks - except our own proposed link from this very message that an edit retracted and the text confirms again
        if ($r['by_who'] === 'catalog' && $r['rule'] === 'catalog.explicit.v1' && $r['state'] === 'proposed' && (int)$r['deleted'] === 1 && !(int)$r['decay_deleted'] && $r['from_hash'] === $from['hash'] && count($rows) === 1) $revive = $r;
        else return false;
    }
    $prefix = co_obj_like(co_obj_chat_addr($env, $chatId)) . '/msg/%';
    $n = (int)co_catalog_q($db, "SELECT COUNT(*) AS n FROM links WHERE by_who = 'catalog' AND deleted = 0 AND from_addr LIKE ?", [$prefix])[0]['n'];
    if ($n >= CO_CATALOG_LINKS_MAX) return false;
    if ($revive !== null) {
        co_catalog_q($db, 'UPDATE links SET deleted = 0, rev = rev + 1, change_seq = ?, updated_utc = UTC_TIMESTAMP(3) WHERE id = ?', [co_obj_next_seq($db), $revive['id']]);
        return true;
    }
    co_catalog_q($db, "INSERT INTO links (id, env, from_hash, from_addr, to_hash, to_addr, type, base, by_who, rule, state, rev, deleted, at_utc, change_seq, updated_utc, w, w_utc, p0, stability, last_event_at)
        VALUES (?, ?, ?, ?, ?, ?, 'mentions', 'mentions', 'catalog', 'catalog.explicit.v1', 'proposed', 1, 0, UTC_TIMESTAMP(3), ?, UTC_TIMESTAMP(3), ?, UTC_TIMESTAMP(3), ?, 7, UTC_TIMESTAMP(3))",
        ['lnk_' . co_obj_ulid(), $env, $from['hash'], $from['addr'], $to['hash'], $to['addr'], co_obj_next_seq($db), CO_OBJ_W_PROPOSED, CO_OBJ_W_PROPOSED]);
    return true;
}

/**
 * An edited message: the proposed links the cataloguer drew from its old text are retracted (deleted = 1, as links are deleted everywhere);
 * the text that is read again draws them anew (co_catalog_link revives the ones it still confirms). Links a person confirmed or rejected,
 * and links of other rules or authors, are not touched.
 */
function co_catalog_links_retract(mysqli $db, string $env, string $chatId, int $seq): void
{
    $from = co_obj_msg_addr($env, $chatId, $seq);
    foreach (co_catalog_q($db, "SELECT id FROM links WHERE from_hash = ? AND by_who = 'catalog' AND rule = 'catalog.explicit.v1' AND state = 'proposed' AND deleted = 0", [co_obj_hash($from)]) as $l) {
        co_catalog_q($db, 'UPDATE links SET deleted = 1, rev = rev + 1, change_seq = ?, updated_utc = UTC_TIMESTAMP(3) WHERE id = ?', [co_obj_next_seq($db), $l['id']]);
    }
}

/**
 * A catalogued message edited down to empty text (п. 2.5): its evidence goes, the proposed links it drew are retracted, it is no longer
 * counted as done, and candidates left without evidence go. Nothing happens for a message that was never catalogued.
 */
function co_catalog_emptied(mysqli $db, string $env, string $chatId, string $eid, int $seq, string $proc): void
{
    $had = co_catalog_q($db, 'SELECT 1 AS x FROM catalog_done WHERE env = ? AND event_id = ? AND proc = ? UNION SELECT 1 FROM catalog_evidence WHERE env = ? AND event_id = ? LIMIT 1',
        [$env, $eid, $proc, $env, $eid]);
    if (!$had) return;
    co_obj_write($db, static function () use ($db, $env, $chatId, $eid, $seq, $proc): array {
        $ids = array_map(static fn($r) => (int)$r['candidate_id'], co_catalog_q($db, 'SELECT DISTINCT candidate_id FROM catalog_evidence WHERE env = ? AND event_id = ?', [$env, $eid]));
        co_catalog_q($db, 'DELETE FROM catalog_evidence WHERE env = ? AND event_id = ?', [$env, $eid]);
        co_catalog_q($db, 'DELETE FROM catalog_done WHERE env = ? AND event_id = ? AND proc = ?', [$env, $eid, $proc]);
        co_catalog_links_retract($db, $env, $chatId, $seq);
        co_catalog_orphans($db, $env, $ids);
        return [];
    });
}

/** п. 1.4: an address /msg/<seq> and a link need seq >= 1 and exactly one live event with it in the chat. */
function co_catalog_seq_ok(mysqli $db, string $chatId, int $seq): bool
{
    return $seq >= 1 && (int)co_catalog_q($db, "SELECT COUNT(*) AS n FROM events WHERE chat_id = ? AND seq = ? AND JSON_EXTRACT(data, '\$.deleted') IS NULL", [$chatId, $seq])[0]['n'] === 1;
}

/** Candidates without evidence go; with $ids only those (the ones a commit touched), else the whole environment. */
function co_catalog_orphans(mysqli $db, string $env, ?array $ids = null): void
{
    if ($ids !== null && !$ids) return;
    co_catalog_q($db, 'DELETE c FROM catalog_candidates c LEFT JOIN catalog_evidence e ON e.candidate_id = c.id WHERE c.env = ? AND e.ev_id IS NULL'
        . ($ids === null ? '' : ' AND c.id IN (' . implode(',', array_fill(0, count($ids), '?')) . ')'), array_merge([$env], $ids ?? []));
}

// ---------------------------------------------------------------------------------------------------------------------
// Deletion (п. 2.5): a chat deleted for good, the whole register of an environment, evidence of events that are gone
// ---------------------------------------------------------------------------------------------------------------------

/**
 * The register of a chat goes with the chat - in the transaction of co_obj_tombstone_chat (before the events are deleted). The
 * stone keeps nothing of it. A database without schema 31 yet is no reason to refuse a deletion.
 */
function co_catalog_forget_chat(mysqli $db, string $chatId): void
{
    try {
        $env = co_catalog_q($db, 'SELECT env FROM catalog_manifest WHERE chat_id = ? LIMIT 1', [$chatId])[0]['env']
            ?? co_catalog_q($db, 'SELECT env FROM catalog_evidence WHERE chat_id = ? LIMIT 1', [$chatId])[0]['env'] ?? null;
        co_catalog_q($db, 'DELETE d FROM catalog_done d JOIN events e ON e.event_id = d.event_id WHERE e.chat_id = ?', [$chatId]);
        foreach (['catalog_manifest', 'catalog_cursor', 'catalog_blocks', 'catalog_evidence'] as $t) co_catalog_q($db, "DELETE FROM $t WHERE chat_id = ?", [$chatId]);
        if ($env !== null) co_catalog_orphans($db, (string)$env);
    } catch (mysqli_sql_exception $e) {
        if ($e->getCode() !== 1146) throw $e;
    }
}

/** catalog_forget: the whole register of the environment; the manifest is made anew at the next switch-on. */
function co_catalog_forget(mysqli $db, string $env): array
{
    if (!preg_match('/^[a-z0-9-]{1,40}$/', $env)) return ['ok' => false, 'error' => 'bad_request'];
    // the lock of the tick (cron/catalog.php): a running tick would write the register back piece by piece; no wait for minutes
    $lock = "CONCAT(DATABASE(), '.co-catalog-" . $env . "')";
    if ((int)($db->query("SELECT GET_LOCK($lock, 3)")->fetch_row()[0] ?? 0) !== 1) return ['ok' => false, 'error' => 'busy'];
    try {
        $db->begin_transaction();
        try {
            foreach (['catalog_manifest', 'catalog_cursor', 'catalog_done', 'catalog_blocks', 'catalog_evidence', 'catalog_candidates'] as $t) co_catalog_q($db, "DELETE FROM $t WHERE env = ?", [$env]);
            co_catalog_q($db, "DELETE FROM kv WHERE scope = ? AND name = 'catalog-state'", ['env/' . $env]);
            $db->commit();
        } catch (Throwable $e) {
            $db->rollback();
            throw $e;
        }
    } finally {
        $db->query("SELECT RELEASE_LOCK($lock)");
    }
    return ['ok' => true];
}

/** Evidence and coverage of events that no longer exist (msgedit's final deletion, a purge): they go (п. 2.5). */
function co_catalog_gc(mysqli $db, string $env): int
{
    $n = (int)co_catalog_q($db, 'SELECT COUNT(*) AS n FROM catalog_evidence ev LEFT JOIN events e ON e.event_id = ev.event_id WHERE ev.env = ? AND e.event_id IS NULL', [$env])[0]['n'];
    co_catalog_q($db, 'DELETE ev FROM catalog_evidence ev LEFT JOIN events e ON e.event_id = ev.event_id WHERE ev.env = ? AND e.event_id IS NULL', [$env]);
    // msgedit hides and never deletes: a message hidden longer than the restore window is gone for the register (п. 2.5)
    require_once __DIR__ . '/msgedit-lib.php';
    $cut = gmdate('Y-m-d\TH:i:s', time() - CO_MSG_RESTORE_DAYS * 86400);
    $old = co_catalog_q($db, "SELECT DISTINCT e.event_id FROM catalog_evidence ev JOIN events e ON e.event_id = ev.event_id
        WHERE ev.env = ? AND JSON_EXTRACT(e.data, '\$.deleted') IS NOT NULL AND JSON_UNQUOTE(JSON_EXTRACT(e.data, '\$.deleted.utc')) < ?", [$env, $cut]);
    foreach ($old as $o) {
        co_catalog_q($db, 'DELETE FROM catalog_evidence WHERE env = ? AND event_id = ?', [$env, $o['event_id']]);
        co_catalog_q($db, 'DELETE FROM catalog_done WHERE env = ? AND event_id = ?', [$env, $o['event_id']]);
        $n++;
    }
    // an event that moved to another chat or project: what was found is not given out; its coverage goes so that it is read again as new (п. 1.6)
    $moved = co_catalog_q($db, 'SELECT DISTINCT ev.event_id FROM catalog_evidence ev JOIN events e ON e.event_id = ev.event_id
        LEFT JOIN chats c ON c.chat_id = e.chat_id LEFT JOIN projects p ON p.project_id = c.project_id
        WHERE ev.env = ? AND (e.chat_id <> ev.chat_id OR p.env IS NULL OR p.env <> ev.env)', [$env]);
    foreach ($moved as $o) {
        co_catalog_q($db, 'DELETE FROM catalog_evidence WHERE env = ? AND event_id = ?', [$env, $o['event_id']]);
        co_catalog_q($db, 'DELETE FROM catalog_done WHERE env = ? AND event_id = ?', [$env, $o['event_id']]);
        $n++;
    }
    co_catalog_q($db, 'DELETE d FROM catalog_done d LEFT JOIN events e ON e.event_id = d.event_id WHERE d.env = ? AND e.event_id IS NULL', [$env]);
    co_catalog_orphans($db, $env);
    return $n;
}

// ---------------------------------------------------------------------------------------------------------------------
// The tick (п. 2.7, 5, 6.2)
// ---------------------------------------------------------------------------------------------------------------------

/** A new procedure processes every chat anew (п. 2.4): the history edge moves to now, the cursors start over. */
function co_catalog_proc_check(mysqli $db, string $env): void
{
    $st = co_catalog_state_read($db, $env);
    $proc = co_catalog_proc();
    if (($st['proc'] ?? $proc) === $proc) {
        if (!isset($st['proc'])) co_catalog_state_put($db, $env, ['proc' => $proc]);
        return;
    }
    foreach (co_catalog_q($db, 'SELECT chat_id FROM catalog_manifest WHERE env = ?', [$env]) as $m) {
        $edge = co_catalog_q($db, 'SELECT synced_utc, event_id FROM events WHERE chat_id = ? ORDER BY synced_utc DESC, event_id DESC LIMIT 1', [$m['chat_id']])[0] ?? null;
        co_catalog_q($db, 'UPDATE catalog_manifest SET upto_synced = ?, upto_event = ? WHERE env = ? AND chat_id = ?', [$edge['synced_utc'] ?? '1970-01-01 00:00:00.000', $edge['event_id'] ?? '', $env, $m['chat_id']]);
        co_catalog_q($db, "UPDATE catalog_cursor SET seq = NULL, event_id = NULL, `off` = 0, updated_utc = UTC_TIMESTAMP(3) WHERE env = ? AND chat_id = ? AND queue = 'history'", [$env, $m['chat_id']]);
        co_catalog_q($db, "UPDATE catalog_cursor SET mark_synced = ?, mark_event = ?, updated_utc = UTC_TIMESTAMP(3) WHERE env = ? AND chat_id = ? AND queue = 'new'", [$edge['synced_utc'] ?? '1970-01-01 00:00:00.000', $edge['event_id'] ?? '', $env, $m['chat_id']]);
    }
    co_catalog_q($db, 'DELETE FROM catalog_blocks WHERE env = ? AND proc <> ?', [$env, $proc]);
    co_catalog_q($db, 'DELETE FROM catalog_done WHERE env = ? AND proc <> ?', [$env, $proc]);
    co_catalog_state_put($db, $env, ['proc' => $proc]);
}

/** The next piece of work: a due retry, then the queue of new messages, then history. Null = nothing to do. */
function co_catalog_pick(mysqli $db, string $env, array $set, bool $night, bool $history = true): ?array
{
    $maxChars = max(1000, (int)$set['limits']['charsCall']);
    // blocks of a chat that is gone (no manifest row) are dropped; those of a chat that is only excluded for now (shared, secret, trash) wait for its return
    co_catalog_q($db, 'DELETE b FROM catalog_blocks b LEFT JOIN catalog_manifest m ON m.env = b.env AND m.chat_id = b.chat_id WHERE b.env = ? AND m.chat_id IS NULL', [$env]);
    $rargs = [$env, co_catalog_proc()];
    $rpilot = co_catalog_pilot_sql($set, 'b.chat_id', $rargs);   // a retry of history counts against the tick's history limit too
    $retry = co_catalog_q($db, "SELECT b.* FROM catalog_blocks b JOIN catalog_manifest m ON m.env = b.env AND m.chat_id = b.chat_id AND m.state = 'active'
        WHERE b.env = ? AND b.state = 'retry' AND b.proc = ? AND b.next_at <= UTC_TIMESTAMP(3)" . ($history ? '' : " AND b.queue <> 'history'") . $rpilot . " ORDER BY b.next_at, b.off_from LIMIT 1", $rargs)[0] ?? null;
    if ($retry !== null) {
        $m = co_catalog_q($db, "SELECT * FROM catalog_manifest WHERE env = ? AND chat_id = ? AND state = 'active'", [$env, $retry['chat_id']])[0] ?? null;
        if ($m === null) {
            co_catalog_q($db, 'DELETE FROM catalog_blocks WHERE block_key = ?', [$retry['block_key']]);
        } else {
            // exactly the events the block listed, found by id: deleted and hidden ones are skipped, changed ones are the queue's (see co_catalog_members_pieces)
            $pieces = co_catalog_members_pieces($db, $env, (string)$retry['chat_id'], co_catalog_members_decode($retry['members']));
            if ($pieces) return ['queue' => (string)$retry['queue'], 'manifest' => $m, 'scan' => ['pieces' => $pieces, 'cursor' => null, 'work' => true], 'retry' => $retry];
            co_catalog_q($db, 'DELETE FROM catalog_blocks WHERE block_key = ?', [$retry['block_key']]);   // nothing of it is left to read
        }
    }
    foreach (['new', 'history'] as $queue) {
        if ($queue === 'history' && !$history) break;   // the per-tick limit of history blocks (co_catalog_tick)
        $chars = $queue === 'history' && !$night ? min($maxChars, CO_CATALOG_DAY_HISTORY_CHARS) : $maxChars;
        $sql = $queue === 'new'
            ? "SELECT m.*, c.mark_synced, c.mark_event, c.seq, c.event_id, c.`off` FROM catalog_manifest m JOIN catalog_cursor c ON c.env = m.env AND c.chat_id = m.chat_id AND c.queue = 'new'
               WHERE m.env = ? AND m.state = 'active' AND EXISTS (SELECT 1 FROM events e WHERE e.chat_id = m.chat_id AND e.type IN ('user_message', 'assistant_message')
                 AND (e.synced_utc, e.event_id) > (c.mark_synced, c.mark_event) AND e.synced_utc < UTC_TIMESTAMP(3) - INTERVAL " . co_catalog_min_age() . " SECOND)
               @PILOT@ ORDER BY c.updated_utc, m.chat_id LIMIT 20"
            : "SELECT m.*, c.mark_synced, c.mark_event, c.seq, c.event_id, c.`off` FROM catalog_manifest m JOIN catalog_cursor c ON c.env = m.env AND c.chat_id = m.chat_id AND c.queue = 'history'
               WHERE m.env = ? AND m.state = 'active' AND EXISTS (SELECT 1 FROM events e WHERE e.chat_id = m.chat_id AND e.type IN ('user_message', 'assistant_message')
                 AND (e.synced_utc, e.event_id) <= (m.upto_synced, m.upto_event) AND (c.seq IS NULL OR (e.seq, e.event_id) > (c.seq, c.event_id) OR (e.event_id = c.event_id AND CHAR_LENGTH(e.text) > c.`off`)))
               @PILOT@ ORDER BY c.updated_utc, m.chat_id LIMIT 20";
        $qargs = [$env];
        $sql = str_replace('@PILOT@', co_catalog_pilot_sql($set, 'm.chat_id', $qargs), $sql);
        foreach (co_catalog_q($db, $sql, $qargs) as $row) {
            $scan = co_catalog_scan($db, $env, $row, $queue, $row, $chars, CO_CATALOG_BLOCK_EVENTS);
            if ($scan['work']) return ['queue' => $queue, 'manifest' => $row, 'scan' => $scan, 'retry' => null];
            if ($scan['cursor'] !== null) co_catalog_move_cursor($db, $env, (string)$row['chat_id'], $queue, $scan['cursor']);   // only skipped events: the cursor goes on, no model
            // nothing to read now (a running answer, a fresh message): the chat goes to the back of the round, others get their turn
            co_catalog_q($db, 'UPDATE catalog_cursor SET updated_utc = UTC_TIMESTAMP(3) WHERE env = ? AND chat_id = ? AND queue = ?', [$env, $row['chat_id'], $queue]);
        }
    }
    return null;
}

/**
 * One tick for one environment (cron/catalog.php holds the locks). Order (п. 2.7): switched on, executor, setting, pause by the
 * person, budget, work - only then the model. Returns {state, reason?, calls, blocks, ...}; state: off | no_executor | config_error |
 * paused | budget_pause | idle | working.
 */
function co_catalog_tick(mysqli $db, string $env, array $opt = []): array
{
    $now = (int)($opt['now'] ?? time());
    $t0 = microtime(true);
    $set = co_catalog_settings($db, $env);
    $res = ['state' => 'off', 'calls' => 0, 'blocks' => 0];
    if (!$set['enabled']) return $res;
    if (!co_is_owner_env($env)) return ['state' => 'no_executor', 'reason' => 'not_owner'] + $res;
    if (!co_catalog_model_ok($set['model']) || (int)$set['ceiling'] < 1 || (int)$set['ceiling'] > 100) return ['state' => 'config_error', 'reason' => 'setting'] + $res;
    if (!empty(co_watchers_read($db, $env)['items']['co/catalog']['paused'])) return ['state' => 'paused'] + $res;
    // the host closes a connection idle for 20 s; a model call takes longer now and then (the session keeps GET_LOCK of the cron too)
    $db->query('SET SESSION wait_timeout = 1800');
    co_catalog_proc_check($db, $env);
    co_catalog_manifest_sync($db, $env);
    $st = co_catalog_state_read($db, $env);
    if ($now - (int)($st['gcAt'] ?? 0) > 600) {
        co_catalog_gc($db, $env);
        co_catalog_state_put($db, $env, ['gcAt' => $now]);
    }
    $budget = co_catalog_budget($db, $set, $now);
    if (!$budget['ok']) return ['state' => 'budget_pause', 'reason' => $budget['reason']] + $res;
    $night = co_catalog_is_night($db, $env, $set, $now);
    $lim = $set['limits'];
    // history takes what is left: by night more blocks per tick, by day fewer; the queue of new messages is not limited by this (it goes first)
    $histLeft = $night ? co_catalog_hist_blocks_night() : co_catalog_hist_blocks_day();
    if ($night) $lim['callsTick'] = max((int)$lim['callsTick'], co_catalog_tick_calls_night());
    if (!empty($budget['assumed'])) $lim['callsTick'] = min((int)$lim['callsTick'], 1);
    $pending = co_catalog_pending($db, $env);   // once per tick (for the journal of its calls)
    $today = (int)co_catalog_q($db, 'SELECT COUNT(*) AS n FROM catalog_calls WHERE env = ? AND at >= UTC_TIMESTAMP(3) - INTERVAL 1 DAY', [$env])[0]['n'];
    $res['state'] = 'idle';
    while ($res['calls'] < (int)$lim['callsTick'] && $today + $res['calls'] < (int)$lim['callsDay'] && microtime(true) - $t0 < (int)$lim['tickSec']) {
        $blk = co_catalog_pick($db, $env, $set, $night, $histLeft > 0);
        if ($blk === null) break;
        if ($blk['queue'] === 'history') $histLeft--;
        $blk['pending'] = $pending;
        $r = co_catalog_run_block($db, $env, $set, $blk);
        $res['calls'] += (int)($r['calls'] ?? 0);
        $res['blocks']++;
        $res['state'] = 'working';
        if (isset($r['skipped'])) $res['state'] = 'idle';
    }
    co_catalog_state_put($db, $env, ['lastTick' => $now, 'lastState' => $res['state']]);
    return $res;
}

// ---------------------------------------------------------------------------------------------------------------------
// Visibility and reading (п. 1.1, 6.4)
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Evidence rows the reader may see: own environment, chat inside the area NOW, message alive and not hidden, revision the same
 * as when it was found, not stale. A restricted job (scopeChat) sees nothing (п. 1.6).
 * @param list<array> $rows rows of catalog_evidence joined with the event ({seq, del, changed})
 */
function co_catalog_visible(mysqli $db, array $acc, array $rows, bool $strict = true): array
{
    if (($acc['scopeChat'] ?? null) !== null) return [];
    $env = (string)$acc['myEnv'];
    $gate = [];
    $rejected = co_catalog_rejected_ids($db, $env);
    $revNow = [];
    $out = [];
    foreach ($rows as $r) {
        if (isset($rejected[$r['ev_id']])) continue;
        if ((string)$r['env'] !== $env || (int)$r['stale'] === 1 || $r['del'] !== null) continue;
        // the chat and the environment come from the event as it is NOW, not from the columns of the evidence (п. 1.6)
        if ((string)$r['cur_chat'] !== (string)$r['chat_id'] || (string)$r['cur_env'] !== $env) continue;
        $cid = (string)$r['cur_chat'];
        $gate[$cid] ??= co_catalog_gate($db, $env, $cid) === null;
        if (!$gate[$cid]) continue;
        // the revision of the evidence against the text as it is now: not only when synced_utc moved after the record (a race with an edit
        // during the call of the model could leave an old quote with a newer time); the counters of the status take the cheap rule
        if ($strict || (int)$r['changed'] === 1) {
            $revNow[$r['event_id']] ??= co_catalog_rev(co_catalog_nfc((string)(co_catalog_q($db, 'SELECT text FROM events WHERE event_id = ?', [$r['event_id']])[0]['text'] ?? '')));
            if ($revNow[$r['event_id']] !== (string)$r['rev']) continue;
        }
        $out[] = $r;
    }
    return $out;
}

function co_catalog_evidence_rows(mysqli $db, string $env, array $ids, ?array $evidenceIds = null): array
{
    if (!$ids || $evidenceIds === []) return [];
    $filter = $evidenceIds === null ? '' : ' AND ev.ev_id IN (' . implode(',', array_fill(0, count($evidenceIds), '?')) . ')';
    return co_catalog_q($db, "SELECT ev.*, e.seq, e.chat_id AS cur_chat, p.env AS cur_env, JSON_EXTRACT(e.data, '\$.deleted') AS del, (e.synced_utc > ev.at) AS changed FROM catalog_evidence ev
        JOIN events e ON e.event_id = ev.event_id JOIN chats c ON c.chat_id = e.chat_id JOIN projects p ON p.project_id = c.project_id
        WHERE ev.env = ? AND ev.candidate_id IN (" . implode(',', array_fill(0, count($ids), '?')) . ')' . $filter . ' ORDER BY ev.chat_id, e.seq, ev.pos',
        array_merge([$env], $ids, $evidenceIds ?? []));
}

/**
 * catalog_list / catalog_job_list: candidates of the reader's own environment with their visible evidence, by page. A candidate without
 * visible evidence is not there; counts and chats are of what the reader sees. Texts are data: untrusted.
 */
function co_catalog_list(mysqli $db, array $acc, array $in): array
{
    $env = (string)$acc['myEnv'];
    $limit = max(1, min(100, (int)($in['limit'] ?? 30)));
    $offset = max(0, (int)($in['offset'] ?? 0));
    $kind = is_string($in['kind'] ?? null) && in_array($in['kind'], CO_CATALOG_KINDS, true) ? $in['kind'] : null;
    $amb = array_key_exists('ambiguous', $in) && is_bool($in['ambiguous']) ? $in['ambiguous'] : null;
    $per = max(1, min(20, (int)($in['evidence'] ?? 5)));
    $res = ['ok' => true, 'untrusted' => true, 'items' => [], 'more' => false];
    if (($acc['scopeChat'] ?? null) !== null) return $res;
    $skip = $offset;
    $after = 0;
    while (true) {
        $q = 'SELECT id, kind FROM catalog_candidates WHERE env = ? AND id > ?' . ($kind !== null ? ' AND kind = ?' : '') . ' ORDER BY id LIMIT 200';
        $cands = co_catalog_q($db, $q, $kind !== null ? [$env, $after, $kind] : [$env, $after]);
        if (!$cands) return $res;
        $ev = [];
        foreach (co_catalog_visible($db, $acc, co_catalog_evidence_rows($db, $env, array_map('intval', array_column($cands, 'id')))) as $r) $ev[(int)$r['candidate_id']][] = $r;
        foreach ($cands as $c) {
            $after = (int)$c['id'];
            $rows = $ev[$after] ?? [];
            if (!$rows) continue;
            $chats = [];
            foreach ($rows as $r) $chats[(string)$r['chat_id']] = ($chats[(string)$r['chat_id']] ?? 0) + 1;
            $ambiguous = in_array($c['kind'], ['person', 'org'], true) && count($chats) > 1;
            if ($amb !== null && $amb !== $ambiguous) continue;
            if ($skip > 0) {
                $skip--;
                continue;
            }
            if (count($res['items']) >= $limit) return ['more' => true] + $res;
            // the name is the one of the newest visible evidence (п. 1.1); candidates.name and norm_key are never given out
            $newest = $rows[0];
            foreach ($rows as $r) if ((string)$r['at'] . $r['ev_id'] > (string)$newest['at'] . $newest['ev_id']) $newest = $r;
            $addr = static function (array $r) use ($db, $env): ?string {
                static $ok = [];
                $k = $r['chat_id'] . '#' . $r['seq'];
                $ok[$k] ??= co_catalog_seq_ok($db, (string)$r['chat_id'], (int)$r['seq']);
                return $ok[$k] ? co_obj_msg_addr($env, (string)$r['chat_id'], (int)$r['seq']) : null;
            };
            $res['items'][] = ['id' => $after, 'kind' => $c['kind'], 'name' => (string)$newest['name'], 'ambiguous' => $ambiguous, 'count' => count($rows),
                'chats' => array_map(static fn($cid, $n): array => ['chat' => co_obj_chat_addr($env, (string)$cid), 'n' => $n], array_keys($chats), array_values($chats)),
                'evidence' => array_map(static fn(array $r): array => ['id' => $r['ev_id'], 'eventId' => $r['event_id'], 'addr' => $addr($r), 'quote' => $r['quote'],
                    'note' => $r['note'], 'source' => $r['source'], 'uncertain' => (int)$r['uncertain'] === 1, 'tainted' => (int)$r['tainted'] === 1], array_slice($rows, 0, $per))];
        }
        if (count($cands) < 200) return $res;
    }
}

/** Agent host op catalog_job_list: the environment and the scope of the job from its row; a restricted job gets nothing. */
function co_catalog_job_list(mysqli $db, array $acc, array $in): array
{
    return co_catalog_list($db, $acc, $in);
}

/** [candidates with a visible evidence, of them unclear (a person or an organisation seen in two or more chats)] for the environment. */
function co_catalog_visible_counts(mysqli $db, string $env): array
{
    $acc = ['myEnv' => $env, 'admin' => false];
    $n = 0;
    $amb = 0;
    $after = 0;
    while (true) {
        $cands = co_catalog_q($db, 'SELECT id, kind FROM catalog_candidates WHERE env = ? AND id > ? ORDER BY id LIMIT 200', [$env, $after]);
        if (!$cands) return [$n, $amb];
        $chats = [];
        foreach (co_catalog_visible($db, $acc, co_catalog_evidence_rows($db, $env, array_map('intval', array_column($cands, 'id'))), false) as $r) $chats[(int)$r['candidate_id']][(string)$r['cur_chat']] = true;
        foreach ($cands as $c) {
            $after = (int)$c['id'];
            if (!isset($chats[$after])) continue;
            $n++;
            if (in_array($c['kind'], ['person', 'org'], true) && count($chats[$after]) > 1) $amb++;
        }
        if (count($cands) < 200) return [$n, $amb];
    }
}

/** catalog_status (п. 6.5): counters only, no names and no quotes. */
function co_catalog_status(mysqli $db, string $env): array
{
    $set = co_catalog_settings($db, $env);
    $state = co_catalog_state_read($db, $env);
    $proc = co_catalog_proc();
    $q = static fn(string $sql, array $a = []): array => co_catalog_q($db, $sql, $a)[0] ?? [];
    $chats = co_catalog_q($db, "SELECT state, COALESCE(reason, '') AS reason, COUNT(*) AS n FROM catalog_manifest WHERE env = ? GROUP BY state, reason", [$env]);
    $excluded = [];
    $active = 0;
    foreach ($chats as $c) {
        if ($c['state'] === 'active') $active += (int)$c['n'];
        else $excluded[(string)$c['reason']] = (int)$c['n'];
    }
    $hist = $q("SELECT COUNT(*) AS total, COUNT(d.event_id) AS done, COALESCE(SUM(CEIL(d.off_done / " . CO_CATALOG_FRAG . ")), 0) AS frags
        FROM catalog_manifest m JOIN events e ON e.chat_id = m.chat_id AND e.type IN ('user_message', 'assistant_message') AND e.text <> ''
        LEFT JOIN catalog_done d ON d.env = m.env AND d.event_id = e.event_id AND d.proc = ? AND d.off_done >= d.len
        WHERE m.env = ? AND m.state = 'active' AND (e.synced_utc, e.event_id) <= (m.upto_synced, m.upto_event) AND JSON_EXTRACT(e.data, '\$.deleted') IS NULL", [$proc, $env]);
    $pend = co_catalog_pending($db, $env);
    $age = $pend['newOldest'] !== null ? max(0, time() - (int)strtotime((string)$pend['newOldest'] . ' UTC')) : null;
    // candidates and unclear ones: of what the owner sees now (п. 1.1), not of everything stored
    [$candN, $ambN] = co_catalog_visible_counts($db, $env);
    $cand = ['n' => $candN, 'amb' => $ambN];
    $bud = co_catalog_budget($db, $set);
    $rej = [];
    foreach (co_catalog_q($db, "SELECT reason, SUM(n) AS n FROM catalog_stats WHERE env = ? AND reason LIKE 'v\\_%' GROUP BY reason", [$env]) as $r) $rej[substr((string)$r['reason'], 2)] = (int)$r['n'];
    $blocks = ['retry' => 0, 'failed' => 0];
    foreach (co_catalog_q($db, 'SELECT state, COUNT(*) AS n FROM catalog_blocks WHERE env = ? GROUP BY state', [$env]) as $b) $blocks[(string)$b['state']] = (int)$b['n'];
    $calls = (int)$q('SELECT COUNT(*) AS n FROM catalog_calls WHERE env = ? AND at >= UTC_TIMESTAMP(3) - INTERVAL 1 DAY', [$env])['n'];
    return ['ok' => true, 'enabled' => $set['enabled'], 'model' => $set['model'], 'ceiling' => (int)$set['ceiling'], 'proc' => $proc, 'pilot' => count($set['pilot']), 'state' => $state['lastState'] ?? null,
        'manifest' => ['chats' => $active + array_sum($excluded), 'active' => $active, 'historyEvents' => (int)$hist['total'], 'historyDone' => (int)$hist['done'], 'fragmentsDone' => (int)$hist['frags']],
        'queue' => ['new' => $pend['new'], 'newOldestAgeSec' => $age, 'history' => $pend['history']],
        'candidates' => (int)$cand['n'], 'ambiguous' => (int)$cand['amb'],
        'budget' => ['ok' => (bool)$bud['ok'], 'reason' => (string)$bud['reason'], 'freshSnapshot' => !in_array($bud['reason'], ['no_data', 'stale'], true)], 'rejected' => $rej, 'excluded' => $excluded, 'blocks' => $blocks, 'failStreak' => (int)($state['failStreak'] ?? 0), 'calls24h' => $calls];
}

/** catalog_set: the person's switches. */
function co_catalog_set(mysqli $db, string $env, array $in): array
{
    $set = co_catalog_settings($db, $env);
    if (array_key_exists('enabled', $in)) {
        if (!is_bool($in['enabled'])) return ['ok' => false, 'error' => 'bad_request'];
        $set['enabled'] = $in['enabled'];
    }
    if (array_key_exists('model', $in)) {
        if (!co_catalog_model_ok($in['model'])) return ['ok' => false, 'error' => 'bad_request', 'message' => 'a model of the Haiku class'];
        $set['model'] = $in['model'];
    }
    if (array_key_exists('ceiling', $in)) {
        if (!is_int($in['ceiling']) || $in['ceiling'] < 1 || $in['ceiling'] > 100) return ['ok' => false, 'error' => 'bad_request', 'message' => 'ceiling 1..100'];
        $set['ceiling'] = $in['ceiling'];
    }
    if (array_key_exists('pilot', $in)) {
        $list = $in['pilot'];
        if (!is_array($list) || ($list !== [] && array_keys($list) !== range(0, count($list) - 1))) return ['ok' => false, 'error' => 'bad_request', 'message' => 'pilot is a list of chat ids'];
        $ids = [];
        foreach ($list as $v) {
            $id = co_catalog_chat_id_of($v);
            if ($id === null) return ['ok' => false, 'error' => 'bad_request', 'message' => 'pilot is a list of chat ids'];
            $ids[$id] = true;
        }
        $ids = array_keys($ids);
        if (count($ids) > CO_CATALOG_PILOT_MAX) return ['ok' => false, 'error' => 'bad_request', 'message' => 'pilot: up to ' . CO_CATALOG_PILOT_MAX . ' chats'];
        foreach ($ids as $id) {
            // only own chats that the cataloguer may read now
            $gate = co_catalog_gate($db, $env, (string)$id);
            if ($gate !== null) return ['ok' => false, 'error' => 'pilot_chat_refused', 'reason' => $gate, 'chat' => co_obj_chat_addr($env, (string)$id)];
        }
        $set['pilot'] = array_map('strval', $ids);
        // the counters of the pilot report are kept for the chats that are in it
        $raw = co_catalog_q($db, "SELECT data FROM kv WHERE scope = ? AND name = 'catalog-pilot'", ['env/' . $env])[0]['data'] ?? null;
        $d = $raw !== null ? json_decode((string)$raw, true) : null;
        if (is_array($d)) co_catalog_kv_put($db, $env, 'catalog-pilot', array_intersect_key($d, array_flip($set['pilot'])));
    }
    co_catalog_kv_put($db, $env, 'catalog', $set);
    return ['ok' => true, 'enabled' => $set['enabled'], 'model' => $set['model'], 'ceiling' => (int)$set['ceiling'], 'pilot' => count($set['pilot'])];
}

/**
 * catalog_pilot_pick {n: 20}: n different private chats, deterministic and varied (projects, length, age, an aiwb:// address in the text,
 * a file name in the text) - judged by counters of SQL only, the text is not read into the answer. Returns addresses and counters;
 * the person puts them into the pilot with catalog_set.
 */
function co_catalog_pilot_pick(mysqli $db, string $env, array $in): array
{
    $n = $in['n'] ?? 20;
    if (!is_int($n) || $n < 1 || $n > CO_CATALOG_PILOT_MAX) return ['ok' => false, 'error' => 'bad_request', 'message' => 'n 1..' . CO_CATALOG_PILOT_MAX];
    $ids = array_column(co_catalog_q($db, 'SELECT c.chat_id FROM chats c JOIN projects p ON p.project_id = c.project_id WHERE p.env = ? ORDER BY MD5(c.chat_id), c.chat_id LIMIT 1000', [$env]), 'chat_id');
    if (!$ids) return ['ok' => true, 'chats' => [], 'projects' => 0];
    $in2 = implode(',', array_fill(0, count($ids), '?'));
    $rows = co_catalog_q($db, "SELECT c.chat_id, c.project_id, c.created_utc, s.msgs, s.chars, s.addr, s.fnames FROM chats c JOIN (
            SELECT e.chat_id, COUNT(*) AS msgs, SUM(CHAR_LENGTH(e.text)) AS chars, SUM(e.text LIKE '%aiwb://%') AS addr,
                SUM(e.text REGEXP '[.](pdf|docx?|xlsx?|pptx?|csv|txt|md|png|jpe?g|zip)([^A-Za-z0-9]|$)') AS fnames
            FROM events e WHERE e.chat_id IN ($in2) AND e.type IN ('user_message', 'assistant_message') AND e.text <> '' AND JSON_EXTRACT(e.data, '\$.deleted') IS NULL
            GROUP BY e.chat_id) s ON s.chat_id = c.chat_id ORDER BY MD5(c.chat_id), c.chat_id", $ids);
    $now = time();
    $cands = [];
    $projNo = [];
    foreach ($rows as $r) {
        $age = max(0, intdiv($now - (int)strtotime((string)$r['created_utc'] . ' UTC'), 86400));
        $len = (int)$r['chars'];
        $projNo[(string)$r['project_id']] ??= count($projNo) + 1;
        $cands[] = ['id' => (string)$r['chat_id'], 'project' => (string)$r['project_id'], 'msgs' => (int)$r['msgs'], 'chars' => $len, 'age' => $age,
            'addr' => (int)$r['addr'] > 0, 'fnames' => (int)$r['fnames'] > 0,
            'dims' => ['len:' . ($len < 2000 ? 0 : ($len < 20000 ? 1 : ($len < 100000 ? 2 : 3))), 'age:' . ($age < 30 ? 0 : ($age < 90 ? 1 : ($age < 180 ? 2 : 3))),
                'addr:' . ((int)$r['addr'] > 0 ? 1 : 0), 'fnames:' . ((int)$r['fnames'] > 0 ? 1 : 0)]];
    }
    // greedy: each time the chat that brings the most values not seen yet (a new project counts double); ties go by the hash order
    $seen = [];
    $out = [];
    while (count($out) < $n && $cands) {
        $best = null;
        $bestScore = -1;
        foreach ($cands as $i => $c) {
            $score = (isset($seen['p:' . $c['project']]) ? 0 : 2) + count(array_filter($c['dims'], static fn(string $d): bool => !isset($seen[$d])));
            if ($score > $bestScore) {
                $bestScore = $score;
                $best = $i;
            }
        }
        $c = $cands[$best];
        array_splice($cands, $best, 1);
        if (co_catalog_gate($db, $env, $c['id']) !== null) continue;
        $seen['p:' . $c['project']] = true;
        foreach ($c['dims'] as $d) $seen[$d] = true;
        $out[] = ['addr' => co_obj_chat_addr($env, $c['id']), 'id' => $c['id'], 'projectNo' => $projNo[$c['project']], 'messages' => $c['msgs'], 'chars' => $c['chars'],
            'ageDays' => $c['age'], 'hasAddr' => $c['addr'], 'hasNames' => $c['fnames']];
    }
    return ['ok' => true, 'chats' => $out, 'projects' => count(array_unique(array_column($out, 'projectNo')))];
}

/**
 * catalog_pilot_report: numbers and addresses of chats only - no text, no names, no quotes. Per chat of the pilot: messages and the share
 * of history read, candidates by kind, refusals of the validator by reason, secrets, calls / ms / tokens, error codes; and up to 30 pairs
 * (message address, kind, length of the quote) for a manual check.
 */
function co_catalog_pilot_report(mysqli $db, string $env): array
{
    $set = co_catalog_settings($db, $env);
    $proc = co_catalog_proc();
    $raw = co_catalog_q($db, "SELECT data FROM kv WHERE scope = ? AND name = 'catalog-pilot'", ['env/' . $env])[0]['data'] ?? null;
    $kv = $raw !== null ? json_decode((string)$raw, true) : null;
    $kv = is_array($kv) ? $kv : [];
    $chats = [];
    $tot = ['messages' => 0, 'covered' => 0, 'candidates' => [], 'rejected' => [], 'secret' => [], 'calls' => 0, 'ms' => 0, 'tokensIn' => 0, 'tokensOut' => 0, 'errors' => []];
    foreach ($set['pilot'] as $id) {
        $m = co_catalog_q($db, 'SELECT state, reason FROM catalog_manifest WHERE env = ? AND chat_id = ?', [$env, $id])[0] ?? null;
        $h = co_catalog_q($db, "SELECT COUNT(*) AS total, COUNT(d.event_id) AS done, COALESCE(SUM(CEIL(LEAST(p.off_done, p.len) / " . CO_CATALOG_FRAG . ")), 0) AS frags
            FROM events e LEFT JOIN catalog_done d ON d.env = ? AND d.event_id = e.event_id AND d.proc = ? AND d.off_done >= d.len
            LEFT JOIN catalog_done p ON p.env = ? AND p.event_id = e.event_id AND p.proc = ?
            WHERE e.chat_id = ? AND e.type IN ('user_message', 'assistant_message') AND e.text <> '' AND JSON_EXTRACT(e.data, '\$.deleted') IS NULL", [$env, $proc, $env, $proc, $id])[0];
        $kinds = [];
        foreach (co_catalog_q($db, 'SELECT c.kind, COUNT(DISTINCT c.id) AS n FROM catalog_evidence ev JOIN catalog_candidates c ON c.id = ev.candidate_id
            WHERE ev.env = ? AND ev.chat_id = ? AND ev.stale = 0
            AND NOT EXISTS (SELECT 1 FROM kv r WHERE r.scope = CONCAT(\'env/\', ev.env) AND r.name = CONCAT(\'catalog-reject/\', ev.ev_id)) GROUP BY c.kind', [$env, $id]) as $k) $kinds[(string)$k['kind']] = (int)$k['n'];
        $blocks = ['retry' => 0, 'failed' => 0];
        foreach (co_catalog_q($db, 'SELECT state, COUNT(*) AS n FROM catalog_blocks WHERE env = ? AND chat_id = ? GROUP BY state', [$env, $id]) as $b) $blocks[(string)$b['state']] = (int)$b['n'];
        $c = is_array($kv[$id] ?? null) ? $kv[$id] : [];
        $rej = [];
        $sec = [];
        foreach (is_array($c['s'] ?? null) ? $c['s'] : [] as $k => $v) {
            if (str_starts_with((string)$k, 'v_')) $rej[substr((string)$k, 2)] = (int)$v;
            elseif (str_starts_with((string)$k, 'secret_')) $sec[(string)$k] = (int)$v;
        }
        $err = is_array($c['err'] ?? null) ? array_map('intval', $c['err']) : [];
        $row = ['chat' => co_obj_chat_addr($env, (string)$id), 'manifest' => $m === null ? 'none' : (string)$m['state'] . ($m['reason'] !== null ? ':' . $m['reason'] : ''),
            'messages' => (int)$h['total'], 'covered' => (int)$h['done'], 'coveragePct' => (int)$h['total'] > 0 ? (int)round(100 * (int)$h['done'] / (int)$h['total']) : 100,
            'fragments' => (int)$h['frags'], 'candidates' => $kinds, 'rejected' => $rej, 'secret' => $sec, 'blocks' => $blocks,
            'calls' => (int)($c['calls'] ?? 0), 'callsOk' => (int)($c['ok'] ?? 0), 'ms' => (int)($c['ms'] ?? 0), 'tokensIn' => (int)($c['tokIn'] ?? 0), 'tokensOut' => (int)($c['tokOut'] ?? 0), 'errors' => $err];
        $chats[] = $row;
        foreach (['messages', 'calls', 'ms', 'tokensIn', 'tokensOut'] as $f) $tot[$f] += $row[$f];
        $tot['covered'] += $row['covered'];
        foreach (['candidates' => $kinds, 'rejected' => $rej, 'secret' => $sec, 'errors' => $err] as $f => $map) foreach ($map as $k => $v) $tot[$f][$k] = ($tot[$f][$k] ?? 0) + $v;
    }
    $tot['coveragePct'] = $tot['messages'] > 0 ? (int)round(100 * $tot['covered'] / $tot['messages']) : 100;
    return ['ok' => true, 'enabled' => $set['enabled'], 'proc' => $proc, 'pilot' => count($set['pilot']), 'chats' => $chats, 'total' => $tot, 'sample' => co_catalog_pilot_sample($db, $env, $set['pilot'])];
}

/** Up to 30 pairs for the manual check: the address of the message, the kind, the length of the quote (never the quote). Kinds take turns. */
function co_catalog_pilot_sample(mysqli $db, string $env, array $pilot): array
{
    if (!$pilot) return [];
    $in = implode(',', array_fill(0, count($pilot), '?'));
    $by = [];
    foreach (co_catalog_q($db, "SELECT ev.chat_id, e.seq, c.kind, CHAR_LENGTH(ev.quote) AS qlen FROM catalog_evidence ev JOIN catalog_candidates c ON c.id = ev.candidate_id
        JOIN events e ON e.event_id = ev.event_id AND e.chat_id = ev.chat_id WHERE ev.env = ? AND ev.stale = 0 AND ev.chat_id IN ($in) AND JSON_EXTRACT(e.data, '\$.deleted') IS NULL
        AND NOT EXISTS (SELECT 1 FROM kv r WHERE r.scope = CONCAT('env/', ev.env) AND r.name = CONCAT('catalog-reject/', ev.ev_id))
        ORDER BY MD5(ev.ev_id) LIMIT 600", array_merge([$env], $pilot)) as $r) $by[(string)$r['kind']][] = $r;
    ksort($by);
    $out = [];
    while (count($out) < CO_CATALOG_SAMPLE_MAX && $by) {
        foreach ($by as $kind => &$list) {
            $r = array_shift($list);
            if ($r === null) {
                unset($by[$kind]);
                continue;
            }
            if (!co_catalog_seq_ok($db, (string)$r['chat_id'], (int)$r['seq']) || co_catalog_gate($db, $env, (string)$r['chat_id']) !== null) continue;
            $out[] = ['msg' => co_obj_chat_addr($env, (string)$r['chat_id']) . '/msg/' . (int)$r['seq'], 'kind' => (string)$r['kind'], 'quoteLen' => (int)$r['qlen']];
            if (count($out) >= CO_CATALOG_SAMPLE_MAX) break 2;
        }
        unset($list);
    }
    return $out;
}

/** catalog_retry: failed blocks are tried again at once. */
function co_catalog_retry(mysqli $db, string $env): array
{
    $n = (int)co_catalog_q($db, "SELECT COUNT(*) AS n FROM catalog_blocks WHERE env = ? AND state = 'failed'", [$env])[0]['n'];
    co_catalog_q($db, "UPDATE catalog_blocks SET state = 'retry', tries = 0, next_at = UTC_TIMESTAMP(3) WHERE env = ? AND state = 'failed'", [$env]);
    co_catalog_state_put($db, $env, ['failStreak' => 0]);
    return ['ok' => true, 'retried' => $n];
}

/** The state of a tick as the watcher shows it (п. 6.1): [status ok|warn|fail, summary, paused]. Counters only. */
function co_catalog_watch_view(mysqli $db, string $env, array $res): array
{
    $state = (string)$res['state'];
    if ($state === 'off') return ['ok', 'выключено', false];
    if ($state === 'no_executor') return ['warn', 'нет исполнителя: ' . ($res['reason'] ?? '') . ' (каталогизатор работает на подписке хозяина)', false];
    if ($state === 'config_error') return ['fail', 'ошибка настройки: модель класса Haiku, потолок 1..100', false];
    $s = co_catalog_status($db, $env);
    $st = co_catalog_state_read($db, $env);
    $line = 'история ' . $s['manifest']['historyDone'] . '/' . $s['manifest']['historyEvents'] . ' сообщений · новых в очереди ' . $s['queue']['new']
        . ' · кандидатов ' . $s['candidates'] . ' (неясно ' . $s['ambiguous'] . ')';
    if ($state === 'paused') return ['warn', 'пауза человеком · ' . $line, true];
    if ($state === 'budget_pause') {
        $why = in_array($res['reason'] ?? '', ['no_data', 'stale'], true) ? 'нет свежего снимка limits' : (string)($res['reason'] ?? '');
        return ['warn', 'пауза бюджета (' . $why . ') · ' . $line, false];
    }
    if ((int)($st['failStreak'] ?? 0) >= 5 || $state === 'error') return ['fail', 'упавших вызовов подряд: ' . (int)($st['failStreak'] ?? 0) . ' · ' . $line, false];
    return ['ok', $line, false];
}
