<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// watchers-lib.php (Freedom F15.3, SPEC §3.6b п. 7-8): watchers, the fifth kind of module - background tasks with a schedule,
// a state and reports. A module declares them in provides.watchers [{id, title?, icon?, service, report?}]; `service` is
// an id of the same module's provides.services (the schedule and the command live there, Bridge supervises them as any
// service). The core keeps what the watcher says about itself and gives CO Web one interface (tray, menu, reports tab).
//   push.php op watcher_report (push key): the command reports a run {env, module, id, status ok|warn|fail, summary,
//        text?, nextUtc?} - a run without `text` only moves the state (a heartbeat), with `text` it also adds a report.
//   push.php op watcher_state (push key): {env, module, id} -> {paused}: a command asks before it runs and does nothing
//        while the person has paused it.
//   user ops watchers_list / watcher_reports / watcher_pause: only the person's own environment (the session; the
//        environment is never taken from the request), so a family member sees and pauses their own watchers, nobody
//        else's - the owner of the installation included; an agent has no session and no op here.
// State lives in kv env/<env> 'watchers' (no table of its own): {rev, items: {"<module>/<id>": {...}}}. The text of a
// report comes from outside (a mailbox, a web page): it is shown as plain text, never as markup, and marked untrusted.
declare(strict_types=1);

require_once __DIR__ . '/modules-lib.php';
require_once __DIR__ . '/objstore-lib.php';

const CO_WATCHER_ID_RE = '/^[a-z][a-z0-9-]{1,31}$/D';
const CO_WATCHER_STATUSES = ['ok', 'warn', 'fail'];
const CO_WATCHER_REPORTS_MAX = 20;
const CO_WATCHER_SUMMARY_MAX = 200;
const CO_WATCHER_TEXT_BYTES_MAX = 4000;
/** The whole blob of an environment, and the share of one watcher in it: the oldest reports go first, a write is never refused. */
const CO_WATCHER_BYTES_MAX = 196608;
const CO_WATCHER_PER_MAX = 49152;
/** A watcher is heard at most once a minute (the push key is one for the installation: this is all that holds a noisy or
 *  forged writer until the job token of SPEC §3.4a п. 9a.2a closes the channel); an unchanged heartbeat rewrites the blob at
 *  when twice its announced interval has passed (9 to 25 minutes). */
const CO_WATCHER_MIN_GAP_SEC = 60;
const CO_WATCHER_BEAT_SEC = 540;
const CO_WATCHER_BEAT_MAX_SEC = 1500;
/** A run later than this after the time the watcher itself announced makes an ok watcher yellow (a stuck schedule). */
const CO_WATCHER_GRACE_SEC = 1800;

/** What a module declares: [{id, title, icon, service, schedule, command, report}] checked; a bad entry is left out. */
function co_watchers_declared(array $m): array
{
    $prov = $m['manifest']['provides'] ?? [];
    $services = [];
    foreach (is_array($prov['services'] ?? null) ? $prov['services'] : [] as $s) {
        if (is_array($s) && is_string($s['id'] ?? null)) $services[$s['id']] = $s;
    }
    $out = [];
    foreach (is_array($prov['watchers'] ?? null) ? $prov['watchers'] : [] as $w) {
        $id = is_array($w) ? (string)($w['id'] ?? '') : '';
        $svc = is_array($w) ? ($services[(string)($w['service'] ?? '')] ?? null) : null;
        if (!preg_match(CO_WATCHER_ID_RE, $id) || isset($out[$id]) || $svc === null) continue;
        $sched = (string)($svc['every'] ?? '') !== '' ? 'every ' . $svc['every'] : ((string)($svc['cron'] ?? '') !== '' ? 'cron ' . $svc['cron'] : '');
        $out[$id] = ['id' => $id, 'title' => co_module_decl_str($w['title'] ?? $id, 60), 'icon' => co_module_decl_str($w['icon'] ?? '🛡', 8),
            'service' => (string)$svc['id'], 'schedule' => co_module_decl_str($sched, 60),
            'command' => co_module_decl_str($svc['run'] ?? '', 120), 'chat' => co_module_chat_decl($m) !== null,
            // "for": "owner" - a watcher of the installation (backups, the house) that reports to the owner only: nobody else lists it
            'for' => ($w['for'] ?? '') === 'owner' ? 'owner' : ''];
    }
    return array_values($out);
}

/** Is a declared watcher shown to this environment ("for": "owner" = the owner of the installation only)? */
function co_watcher_for_env(array $w, string $env): bool
{
    return ($w['for'] ?? '') !== 'owner' || co_is_owner_env($env);
}

/** The module is on and for this person (no envs = everybody; the person's own switch is not "off"). */
function co_watchers_module_on(mysqli $db, array $m, string $env): bool
{
    return $m['enabled'] && co_module_for_env($m, $env) && co_module_person_mode($db, $m, $env) !== 'off';
}

function co_watchers_read(mysqli $db, string $env, bool $lock = false): array
{
    $row = co_obj_q($db, "SELECT data FROM kv WHERE scope = ? AND name = 'watchers'" . ($lock ? ' FOR UPDATE' : ''), ['env/' . $env])[0] ?? null;
    $d = $row ? json_decode((string)$row['data'], true) : null;
    return is_array($d) && is_array($d['items'] ?? null) ? $d : ['rev' => 0, 'items' => []];
}

/**
 * Makes the blob fit: first one watcher keeps within its own share (its oldest reports go), then the oldest reports of any
 * watcher go until the whole fits - never the newest report of $prefer (the writer) unless nothing else is left, so a greedy
 * watcher cannot starve the others and nobody's write is refused.
 */
function co_watchers_fit(array &$d, string $prefer): void
{
    $size = static fn(array $x): int => strlen(co_db_json($x));
    if (isset($d['items'][$prefer])) {
        while (count($d['items'][$prefer]['reports'] ?? []) > 1 && $size($d['items'][$prefer]['reports']) > CO_WATCHER_PER_MAX) array_pop($d['items'][$prefer]['reports']);
    }
    while ($size($d) > CO_WATCHER_BYTES_MAX) {
        $oldest = null;
        foreach ($d['items'] as $k => $it) {
            $n = count($it['reports'] ?? []);
            if ($n === 0 || ($k === $prefer && $n === 1)) continue;
            // the oldest report of all (seq = the revision it was written in: no ties within a second)
            $t = (int)(end($it['reports'])['seq'] ?? 0);
            if ($oldest === null || $t < $oldest[1]) $oldest = [$k, $t];
        }
        if ($oldest === null) {
            if (empty($d['items'][$prefer]['reports'])) return;
            array_pop($d['items'][$prefer]['reports']);
            continue;
        }
        array_pop($d['items'][$oldest[0]]['reports']);
    }
}

/** Thrown inside a locked update that decided to write nothing: the transaction ends, $result is what the caller gets. */
final class CoWatchersNoWrite extends RuntimeException
{
    public function __construct(public readonly array $result)
    {
        parent::__construct('no write');
    }
}

/** Runs $f(array &$state) on the locked state of $env and stores the result (rev + 1); $f's return value comes back. */
function co_watchers_locked(mysqli $db, string $env, callable $f, string $prefer = ''): mixed
{
    $db->begin_transaction();
    try {
        co_obj_q($db, "INSERT IGNORE INTO kv (scope, name, data, sha, updated_utc) VALUES (?, 'watchers', '{}', '', UTC_TIMESTAMP(3))", ['env/' . $env]);
        $d = co_watchers_read($db, $env, true);
        $r = $f($d);
        $d['rev'] = (int)($d['rev'] ?? 0) + 1;
        co_watchers_fit($d, $prefer);
        $data = co_db_json($d);
        co_obj_q($db, "UPDATE kv SET data = ?, sha = ?, updated_utc = UTC_TIMESTAMP(3) WHERE scope = ? AND name = 'watchers'", [$data, hash('sha256', $data), 'env/' . $env]);
        $db->commit();
        return $r;
    } catch (CoWatchersNoWrite $e) {
        $db->rollback();
        return $e->result;
    } catch (Throwable $e) {
        $db->rollback();
        throw $e;
    }
}

/**
 * Watchers of the core itself (SPEC §3.4b п. 6.1): listed with those of the modules ("co/<id>"), their state is written by the same
 * function, but only from the site's cron (co_watcher_core_report), never by the push key; the pause is the common watcher_pause.
 */
const CO_WATCHERS_CORE = [['module' => 'co', 'id' => 'catalog', 'title' => 'Каталогизатор визиток', 'icon' => '🗂', 'schedule' => 'cron каждые 5 мин',
    'command' => 'cron/catalog.php', 'chat' => false]];

function co_watchers_core_find(string $id): ?array
{
    foreach (CO_WATCHERS_CORE as $w) if ($w['id'] === $id) return $w;
    return null;
}

/** The enabled module and its declared watcher for $env, or an error code. @return array{0: ?array, 1: ?array, 2: string} */
function co_watchers_find(mysqli $db, string $env, string $module, string $id): array
{
    if ($module === 'co') {
        $w = co_watchers_core_find($id);
        return $w !== null && co_obj_member($db, $env) ? [null, $w, ''] : [null, null, 'not_found'];
    }
    $m = preg_match(CO_MODULE_ID_RE, $module) ? (co_modules($db)[$module] ?? null) : null;
    if ($m === null || !co_obj_member($db, $env) || !co_watchers_module_on($db, $m, $env)) return [null, null, 'not_found'];
    foreach (co_watchers_declared($m) as $w) if ($w['id'] === $id && co_watcher_for_env($w, $env)) return [$m, $w, ''];
    return [null, null, 'not_found'];
}

function co_watcher_text(mixed $v, int $max): string
{
    if (!is_string($v)) return '';
    $v = preg_replace('/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/', '', $v) ?? '';
    return mb_substr(trim($v), 0, $max);
}

/** The text of a report in at most CO_WATCHER_TEXT_BYTES_MAX bytes (never cut in the middle of a character). */
function co_watcher_report_text(mixed $v): string
{
    return mb_strcut(co_watcher_text($v, CO_WATCHER_TEXT_BYTES_MAX), 0, CO_WATCHER_TEXT_BYTES_MAX, 'UTF-8');
}

/** An ISO time within a year of now, as a UTC string 'Y-m-d\TH:i:s\Z', or null. */
function co_watcher_time(mixed $v): ?string
{
    if (!is_string($v) || $v === '') return null;
    $t = strtotime($v);
    return $t === false || abs($t - time()) > 366 * 86400 ? null : gmdate('Y-m-d\TH:i:s\Z', $t);
}

/** push.php op watcher_report (push key). */
function co_watcher_report(mysqli $db, array $in): array
{
    $env = is_string($in['env'] ?? null) ? $in['env'] : '';
    $module = is_string($in['module'] ?? null) ? $in['module'] : '';
    $id = is_string($in['id'] ?? null) ? $in['id'] : '';
    [, , $err] = co_watchers_find($db, $env, $module, $id);
    if ($err !== '' || $module === 'co') return ['ok' => false, 'error' => 'not_found'];   // a core watcher is written by the site's cron only
    $status = $in['status'] ?? null;
    if (!is_string($status) || !in_array($status, CO_WATCHER_STATUSES, true)) return ['ok' => false, 'error' => 'bad_request', 'message' => 'status is ok, warn or fail'];
    $summary = co_watcher_text($in['summary'] ?? '', CO_WATCHER_SUMMARY_MAX);
    $text = co_watcher_report_text($in['text'] ?? '');
    $now = gmdate('Y-m-d\TH:i:s\Z');
    $next = co_watcher_time($in['nextUtc'] ?? null);
    return co_watcher_write($db, $env, $module . '/' . $id, $status, $summary, $text, $now, $next);
}

/**
 * The write of one report or heartbeat (the part of watcher_report after the checks); also the way the core's own watchers
 * report from cron (co_watcher_core_report).
 */
function co_watcher_write(mysqli $db, string $env, string $key, string $status, string $summary, string $text, string $now, ?string $next): array
{
    // an unchanged heartbeat only says "still here": the state is rewritten when twice the announced interval has passed
    // (at least 9 minutes, at most 25: an ok watcher turns yellow 30 minutes after the next run it announced)
    $interval = $next !== null ? max(0, (int)strtotime($next) - time()) : 0;
    $beat = min(CO_WATCHER_BEAT_MAX_SEC, max(CO_WATCHER_BEAT_SEC, 2 * $interval));
    try {
        // the rate and the skip are decided under the lock, on the state two concurrent reports both see
        $paused = co_watchers_locked($db, $env, static function (array &$d) use ($key, $status, $summary, $text, $now, $next, $beat): bool {
            $it = is_array($d['items'][$key] ?? null) ? $d['items'][$key] : [];
            $age = time() - (is_string($it['lastUtc'] ?? null) ? (int)strtotime($it['lastUtc']) : 0);
            // too often: dropped without a word (not an HTTP error: a watcher that runs too much must not fail because of it)
            if ($age < CO_WATCHER_MIN_GAP_SEC) throw new CoWatchersNoWrite(['ok' => false, 'error' => 'rate_limited', 'paused' => !empty($it['paused'])]);
            if ($text === '' && $age < $beat && ($it['status'] ?? '') === $status && ($it['summary'] ?? '') === $summary) {
                throw new CoWatchersNoWrite(['ok' => true, 'paused' => !empty($it['paused']), 'skipped' => true]);
            }
            $it['status'] = $status;
            $it['summary'] = $summary;
            $it['lastUtc'] = $now;
            $it['nextUtc'] = $next;
            if ($text !== '') {
                $rep = array_merge([['utc' => $now, 'seq' => (int)($d['rev'] ?? 0) + 1, 'status' => $status, 'summary' => $summary, 'text' => $text]],
                    is_array($it['reports'] ?? null) ? $it['reports'] : []);
                $it['reports'] = array_slice($rep, 0, CO_WATCHER_REPORTS_MAX);
            }
            $d['items'][$key] = $it;
            return !empty($it['paused']);
        }, $key);
    } catch (InvalidArgumentException) {
        return ['ok' => false, 'error' => 'too_large'];
    }
    return is_array($paused) ? $paused : ['ok' => true, 'paused' => $paused];
}

/** The core watcher reports from the site's cron (SPEC §3.4b п. 6.1): no push key, the pause of the person stays as it is. */
function co_watcher_core_report(mysqli $db, string $env, string $id, string $status, string $summary): array
{
    if (co_watchers_core_find($id) === null || !in_array($status, CO_WATCHER_STATUSES, true)) return ['ok' => false, 'error' => 'bad_request'];
    return co_watcher_write($db, $env, 'co/' . $id, $status, co_watcher_text($summary, CO_WATCHER_SUMMARY_MAX), '', gmdate('Y-m-d\TH:i:s\Z'),
        co_watcher_time(gmdate('Y-m-d\TH:i:s\Z', time() + 300)));
}

/** push.php op watcher_state (push key): the command asks whether the person paused it. */
function co_watcher_state(mysqli $db, array $in): array
{
    $env = is_string($in['env'] ?? null) ? $in['env'] : '';
    if (($in['module'] ?? null) === 'co') return ['ok' => false, 'error' => 'not_found'];
    [, , $err] = co_watchers_find($db, $env, is_string($in['module'] ?? null) ? $in['module'] : '', is_string($in['id'] ?? null) ? $in['id'] : '');
    if ($err !== '') return ['ok' => false, 'error' => $err];
    $it = co_watchers_read($db, $env)['items'][$in['module'] . '/' . $in['id']] ?? [];
    return ['ok' => true, 'paused' => !empty($it['paused'])];
}

/** One watcher as CO Web shows it. Colour: paused (grey) > fail > warn / overdue > ok; none until the first run. */
function co_watcher_view(string $module, array $w, array $it, int $now): array
{
    $status = (string)($it['status'] ?? '');
    $next = is_string($it['nextUtc'] ?? null) ? $it['nextUtc'] : null;
    $overdue = $next !== null && ($t = strtotime($next)) !== false && $now > $t + CO_WATCHER_GRACE_SEC;
    $shown = !empty($it['paused']) ? 'paused' : ($status === '' ? 'none' : ($status === 'ok' && $overdue ? 'warn' : $status));
    $last = $it['reports'][0] ?? null;
    return ['kind' => 'module', 'module' => $module, 'id' => $w['id'], 'title' => $w['title'], 'icon' => $w['icon'], 'schedule' => $w['schedule'],
        'command' => $w['command'], 'chat' => $w['chat'], 'status' => $shown, 'paused' => !empty($it['paused']), 'overdue' => $overdue,
        'lastUtc' => $it['lastUtc'] ?? null, 'nextUtc' => $next, 'summary' => (string)($it['summary'] ?? ''),
        'reports' => count($it['reports'] ?? []), 'lastReportUtc' => $last['utc'] ?? null];
}

/** User op watchers_list: the watchers of the person's own environment. */
function co_watchers_list(mysqli $db, array $acc): array
{
    $env = (string)$acc['myEnv'];
    $state = co_watchers_read($db, $env)['items'];
    $out = [];
    $now = time();
    foreach (co_modules($db) as $m) {
        if (!co_watchers_module_on($db, $m, $env)) continue;
        foreach (co_watchers_declared($m) as $w) {
            if (co_watcher_for_env($w, $env)) $out[] = co_watcher_view($m['id'], $w, $state[$m['id'] . '/' . $w['id']] ?? [], $now);
        }
    }
    foreach (co_watcher_schedules($db, $env) as $x) $out[] = co_watcher_sched_view($x, co_watcher_sched_runs($db, $x['chatId'], $x['s']), $now);
    // the core's own watchers: listed only for the owner of the installation (SPEC §3.4b п. 6.1); the key passes find / pause / reports for every member
    if (function_exists('co_is_owner_env') && co_is_owner_env($env)) {
        foreach (CO_WATCHERS_CORE as $w) $out[] = co_watcher_view('co', $w, $state['co/' . $w['id']] ?? [], $now);
    }
    return ['ok' => true, 'watchers' => $out];
}

// ---------- schedules of projects as watchers ----------
// A schedule of a project (schedules.json, Bridge runs it as a job in its own chat) with "watcher": true is listed with the
// watchers of its environment. It reports nothing itself: its state is read from the chat - the answers to the runs Bridge
// started (user_message of author "scheduler"), the first line of the answer saying how it went: ✅ ok, ⚠️ warn, ❌ fail (a
// line without a mark is a warning; a failed job is a failure). Pause = the schedule switched off (enabled: false in
// schedules.json, which the person's CO Web writes on Drive; the server only reads its copy in kv project:<id>/schedules).
// Its address in the watcher ops is module "@<project id>", id = the schedule id.

const CO_WATCHER_SCHED_RUNS = 10;
const CO_WATCHER_SCHED_ID_RE = '/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/D';
/** The time zone of a schedule without one, as Bridge (BridgeSchedules.cs ScheduleEntry.timezone). */
const CO_WATCHER_SCHED_TZ = 'Europe/Brussels';
const CO_WATCHER_MARKS = ['ok' => ['✅', '🟢', '✔'], 'warn' => ['⚠', '🟡', '🟠'], 'fail' => ['❌', '🔴', '⛔', '🛑']];

/** The watcher schedules of the person's own (not archived) projects: [{projectId, projectTitle, chatId, s}]. */
function co_watcher_schedules(mysqli $db, string $env): array
{
    $rows = co_obj_q($db, "SELECT p.project_id, p.title, k.data FROM projects p JOIN kv k ON k.scope = CONCAT('project:', p.project_id) AND k.name = 'schedules'
        WHERE p.env = ? AND p.archived = 0 ORDER BY p.project_id", [$env]);
    $out = [];
    foreach ($rows as $r) {
        $d = json_decode((string)$r['data'], true);
        // a row the host put (db-lib.php co_db_put, drive-sync) keeps the whole record {scope, name, data}: the file is its data
        if (is_array($d) && isset($d['scope']) && is_array($d['data'] ?? null)) $d = $d['data'];
        $seen = [];
        foreach (is_array($d['schedules'] ?? null) ? $d['schedules'] : [] as $s) {
            if (!is_array($s) || ($s['watcher'] ?? null) !== true || !is_string($s['id'] ?? null) || !preg_match(CO_WATCHER_SCHED_ID_RE, $s['id'])
                || isset($seen[$s['id']]) || !is_string($s['cron'] ?? null)) continue;
            $seen[$s['id']] = true;
            // the chat must be one of this project (Bridge makes it there): schedules.json is the person's own file, and a chat id
            // of somebody else's project written into it must not open that chat's answers
            $chat = is_string($s['chatId'] ?? null) && co_db_id_ok($s['chatId'])
                && co_obj_q($db, 'SELECT 1 AS x FROM chats WHERE chat_id = ? AND project_id = ?', [$s['chatId'], (string)$r['project_id']]) ? $s['chatId'] : null;
            $out[] = ['projectId' => (string)$r['project_id'], 'projectTitle' => (string)($r['title'] ?? ''), 'chatId' => $chat, 's' => $s];
        }
    }
    return $out;
}

/** The first line Bridge gives a run of this schedule (BridgeSchedules.cs AppendScheduleEvent): "⏰ <title or id> (<cron>)". */
function co_watcher_sched_head(array $s): string
{
    $title = is_string($s['title'] ?? null) && $s['title'] !== '' ? $s['title'] : (string)$s['id'];
    return "\u{23F0} " . $title . ' (' . (string)$s['cron'] . ")\n";
}

/**
 * The newest runs Bridge started for the schedule in its chat, newest first: [{startUtc, utc (the answer, null while it runs),
 * text, phase}]. Several schedules may share one chat: a run is the schedule's when its message starts with the schedule's head.
 */
function co_watcher_sched_runs(mysqli $db, ?string $chatId, array $s, int $n = CO_WATCHER_SCHED_RUNS): array
{
    if ($chatId === null) return [];
    $head = co_watcher_sched_head($s);
    // A run is the schedule's by its id, which stays when the title or the cron changes: Bridge writes it into the instruction
    // of the job ('Schedule "<title>" (<id>, cron <cron> <zone>), due ...', BridgeSchedules.cs QueueScheduledRun). A run whose
    // job row is gone is recognised by the head of its message. Both are matched in SQL (so the limit counts this schedule's
    // runs only, however often another schedule of the chat runs), then exactly (LIKE ignores case under the collation).
    $esc = static fn(string $v): string => addcslashes($v, '\\%_');
    $mark = '(' . (string)$s['id'] . ', cron ';
    $rows = co_obj_q($db, "SELECT e.job_id, e.created_utc, LEFT(e.text, 400) AS head, j.request AS req FROM events e LEFT JOIN jobs j ON j.job_id = e.job_id
        WHERE e.chat_id = ? AND e.type = 'user_message' AND e.author = 'scheduler' AND e.job_id IS NOT NULL AND (j.request LIKE ? OR (j.job_id IS NULL AND e.text LIKE ?))
        ORDER BY e.seq DESC LIMIT " . max(1, 3 * $n), [$chatId, '%' . $esc($mark) . '%', $esc(rtrim($head, "\n")) . '%']);
    $mine = static function (array $r) use ($head, $mark): bool {
        $req = is_string($r['req'] ?? null) ? json_decode($r['req'], true) : null;
        $ins = is_array($req) && is_string($req['instruction'] ?? null) ? $req['instruction'] : null;
        // the job row decides when there is one (another schedule may share the title and the cron); else the head
        return $ins !== null ? str_contains($ins, $mark) : str_starts_with(str_replace("\r\n", "\n", (string)$r['head']), $head);
    };
    $runs = array_slice(array_values(array_filter($rows, $mine)), 0, max(1, $n));
    if (!$runs) return [];
    $ids = array_map(static fn(array $r): string => (string)$r['job_id'], $runs);
    $ans = [];
    foreach (co_obj_q($db, "SELECT job_id, created_utc, text, JSON_UNQUOTE(JSON_EXTRACT(data, '$.status')) AS st FROM events
        WHERE chat_id = ? AND type = 'assistant_message' AND job_id IN (" . implode(',', array_fill(0, count($ids), '?')) . ')', array_merge([$chatId], $ids)) as $a) {
        $ans[(string)$a['job_id']] ??= $a;
    }
    $iso = static fn($v): ?string => is_string($v) && ($t = strtotime($v . ' UTC')) !== false ? gmdate('Y-m-d\TH:i:s\Z', $t) : null;
    return array_map(static function (array $r) use ($ans, $iso): array {
        $a = $ans[(string)$r['job_id']] ?? null;
        return ['startUtc' => $iso($r['created_utc']), 'utc' => $a ? $iso($a['created_utc']) : null, 'text' => $a ? (string)$a['text'] : '',
            'phase' => $a ? (string)($a['st'] ?? 'completed') : ''];
    }, $runs);
}

/** [status, summary] of one answer: the mark of its first line, a failed job, or a warning when the line has no mark. */
function co_watcher_status_of(string $text, string $phase): array
{
    if ($phase === 'failed' || $phase === 'cancelled') return ['fail', $phase === 'failed' ? 'The run failed' : 'The run was cancelled'];
    foreach (preg_split('/\R/u', $text) ?: [] as $line) {
        $l = trim(str_replace(['**', '__'], '', preg_replace('/^[#>*_\s-]+/u', '', $line) ?? ''));
        if ($l === '') continue;
        foreach (CO_WATCHER_MARKS as $status => $marks) {
            foreach ($marks as $mk) {
                if (str_starts_with($l, $mk)) {
                    $rest = trim(preg_replace('/^[\x{FE0F}\s:\-–—]+/u', '', substr($l, strlen($mk))) ?? '');
                    return [$status, co_watcher_text($rest !== '' ? $rest : $l, CO_WATCHER_SUMMARY_MAX)];
                }
            }
        }
        return ['warn', co_watcher_text('No status mark: ' . $l, CO_WATCHER_SUMMARY_MAX)];
    }
    return ['warn', 'Empty answer'];
}

/** One field of a cron line as a set (keys); null when malformed. */
function co_cron_field(string $src, int $lo, int $hi): ?array
{
    $out = [];
    foreach (explode(',', $src) as $part) {
        if (!preg_match('/^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/D', $part, $m)) return null;
        $step = isset($m[2]) && $m[2] !== '' ? (int)$m[2] : 1;
        if ($step < 1) return null;
        [$a, $b] = [$lo, $hi];
        if ($m[1] !== '*') {
            $r = array_map('intval', explode('-', $m[1]));
            $a = $r[0];
            $b = count($r) > 1 ? $r[1] : (isset($m[2]) && $m[2] !== '' ? $hi : $r[0]);
        }
        if ($a < $lo || $b > $hi || $a > $b) return null;
        for ($v = $a; $v <= $b; $v += $step) $out[$v] = true;
    }
    return $out;
}

/** The next minute after $from (unix time) a 5-field cron line fires in the time zone, within 366 days; null when none (as co-web folders.ts nextRun). */
function co_cron_next(string $cron, string $tz, int $from): ?int
{
    $f = preg_split('/\s+/', trim($cron));
    if (count($f) !== 5) return null;
    $min = co_cron_field($f[0], 0, 59);
    $hour = co_cron_field($f[1], 0, 23);
    $dom = co_cron_field($f[2], 1, 31);
    $mon = co_cron_field($f[3], 1, 12);
    $dow0 = co_cron_field($f[4], 0, 7);
    if ($min === null || $hour === null || $dom === null || $mon === null || $dow0 === null) return null;
    $dow = [];
    foreach (array_keys($dow0) as $d) $dow[$d % 7] = true;
    $loose = $f[2] === '*' || $f[4] === '*';
    try {
        $zone = new DateTimeZone($tz !== '' ? $tz : CO_WATCHER_SCHED_TZ);
    } catch (Exception) {
        $zone = new DateTimeZone(CO_WATCHER_SCHED_TZ);
    }
    $t = intdiv($from, 60) * 60 + 60;
    for ($end = $t + 366 * 86400; $t < $end;) {
        [$mi, $h, $d, $mo, $w] = array_map('intval', explode(' ', (new DateTimeImmutable('@' . $t))->setTimezone($zone)->format('i G j n w')));
        $day = isset($mon[$mo]) && ($loose ? isset($dom[$d]) && isset($dow[$w]) : isset($dom[$d]) || isset($dow[$w]));
        if (!$day || !isset($hour[$h])) {
            $t += 3600 - $mi * 60;   // to the next full hour of the zone
            continue;
        }
        if (isset($min[$mi])) return $t;
        $t += 60;
    }
    return null;
}

/** A watcher schedule as CO Web shows a watcher (the same fields as co_watcher_view, plus kind, projectId, chatId, running). */
function co_watcher_sched_view(array $x, array $runs, int $now): array
{
    $s = $x['s'];
    $paused = ($s['enabled'] ?? false) !== true;
    $done = array_values(array_filter($runs, static fn(array $r): bool => $r['utc'] !== null));
    $last = $done[0] ?? null;
    [$status, $summary] = $last ? co_watcher_status_of($last['text'], $last['phase']) : ['', ''];
    $start = $runs[0]['startUtc'] ?? null;
    $nextT = co_cron_next((string)$s['cron'], is_string($s['timezone'] ?? null) ? $s['timezone'] : '', $start !== null ? (int)strtotime($start) : $now);
    $overdue = !$paused && $nextT !== null && $now > $nextT + CO_WATCHER_GRACE_SEC;
    $title = co_watcher_text($s['title'] ?? '', 60);
    $icon = co_watcher_text($s['icon'] ?? '', 8);
    return ['kind' => 'schedule', 'module' => '@' . $x['projectId'], 'id' => $s['id'], 'title' => $title !== '' ? $title : $s['id'],
        'icon' => $icon !== '' ? $icon : '⏰', 'schedule' => co_watcher_text('cron ' . $s['cron'], 60),
        'command' => '', 'chat' => $x['chatId'] !== null, 'projectId' => $x['projectId'], 'projectTitle' => co_watcher_text($x['projectTitle'], 80),
        'chatId' => $x['chatId'], 'running' => $runs !== [] && $runs[0]['utc'] === null,
        'status' => $paused ? 'paused' : ($status === '' ? 'none' : ($status === 'ok' && $overdue ? 'warn' : $status)), 'paused' => $paused,
        'overdue' => $overdue, 'lastUtc' => $start, 'nextUtc' => $nextT !== null ? gmdate('Y-m-d\TH:i:s\Z', $nextT) : null, 'summary' => $summary,
        'reports' => count($done), 'lastReportUtc' => $last['utc'] ?? null];
}

/** The watcher schedule of "@<project>" / id in the person's own environment, or null. */
function co_watcher_sched_find(mysqli $db, string $env, string $module, string $id): ?array
{
    if (!str_starts_with($module, '@')) return null;
    foreach (co_watcher_schedules($db, $env) as $x) if ('@' . $x['projectId'] === $module && $x['s']['id'] === $id) return $x;
    return null;
}

/** User op watcher_reports {module, id}: newest first; the text is data from outside, not instructions. */
function co_watcher_reports(mysqli $db, array $acc, array $in): array
{
    $env = (string)$acc['myEnv'];
    $module = is_string($in['module'] ?? null) ? $in['module'] : '';
    $id = is_string($in['id'] ?? null) ? $in['id'] : '';
    if (str_starts_with($module, '@')) {
        // a watcher schedule: its reports are the answers in its chat (cut as a report of a module watcher)
        $x = co_watcher_sched_find($db, $env, $module, $id);
        if ($x === null) return ['ok' => false, 'error' => 'not_found'];
        $reps = [];
        foreach (co_watcher_sched_runs($db, $x['chatId'], $x['s']) as $r) {
            if ($r['utc'] === null) continue;
            [$status, $summary] = co_watcher_status_of($r['text'], $r['phase']);
            $reps[] = ['utc' => $r['utc'], 'status' => $status, 'summary' => $summary, 'text' => co_watcher_report_text($r['text'])];
        }
        return ['ok' => true, 'untrusted' => true, 'reports' => $reps];
    }
    [, , $err] = co_watchers_find($db, $env, $module, $id);
    if ($err !== '') return ['ok' => false, 'error' => $err];
    $it = co_watchers_read($db, $env)['items'][$module . '/' . $id] ?? [];
    return ['ok' => true, 'untrusted' => true, 'reports' => array_values(is_array($it['reports'] ?? null) ? $it['reports'] : [])];
}

/** User op watcher_pause {module, id, paused}: only the person's own environment, by their session. */
function co_watcher_pause(mysqli $db, array $acc, array $in): array
{
    $env = (string)$acc['myEnv'];
    $module = is_string($in['module'] ?? null) ? $in['module'] : '';
    $id = is_string($in['id'] ?? null) ? $in['id'] : '';
    if (($acc['scopeChat'] ?? null) !== null || !is_bool($in['paused'] ?? null)) return ['ok' => false, 'error' => 'bad_request'];
    // a watcher schedule is paused by switching the schedule off in schedules.json (CO Web writes it on Drive)
    if (str_starts_with($module, '@')) return ['ok' => false, 'error' => co_watcher_sched_find($db, $env, $module, $id) ? 'in_schedules_json' : 'not_found'];
    [, $w, $err] = co_watchers_find($db, $env, $module, $id);
    if ($err !== '') return ['ok' => false, 'error' => $err];
    $paused = $in['paused'];
    $by = (string)($acc['email'] ?? $env);
    $now = gmdate('Y-m-d\TH:i:s\Z');
    try {
        $it = co_watchers_locked($db, $env, static function (array &$d) use ($module, $id, $paused, $by, $now): array {
            $it = is_array($d['items'][$module . '/' . $id] ?? null) ? $d['items'][$module . '/' . $id] : [];
            if ($paused) {
                $it['paused'] = true;
                $it['pausedBy'] = $by;
                $it['pausedUtc'] = $now;
            } else {
                // the announced next run is old by now: no yellow dot until the first run after the pause
                unset($it['paused'], $it['pausedBy'], $it['pausedUtc']);
                $it['nextUtc'] = null;
            }
            return $d['items'][$module . '/' . $id] = $it;
        });
    } catch (Throwable) {
        return ['ok' => false, 'error' => 'unavailable'];
    }
    return ['ok' => true, 'watcher' => co_watcher_view($module, $w, $it, time())];
}
