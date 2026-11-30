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
            'command' => co_module_decl_str($svc['run'] ?? '', 120), 'chat' => co_module_chat_decl($m) !== null];
    }
    return array_values($out);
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

/** The enabled module and its declared watcher for $env, or an error code. @return array{0: ?array, 1: ?array, 2: string} */
function co_watchers_find(mysqli $db, string $env, string $module, string $id): array
{
    $m = preg_match(CO_MODULE_ID_RE, $module) ? (co_modules($db)[$module] ?? null) : null;
    if ($m === null || !co_obj_member($db, $env) || !co_watchers_module_on($db, $m, $env)) return [null, null, 'not_found'];
    foreach (co_watchers_declared($m) as $w) if ($w['id'] === $id) return [$m, $w, ''];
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
    if ($err !== '') return ['ok' => false, 'error' => $err];
    $status = $in['status'] ?? null;
    if (!is_string($status) || !in_array($status, CO_WATCHER_STATUSES, true)) return ['ok' => false, 'error' => 'bad_request', 'message' => 'status is ok, warn or fail'];
    $summary = co_watcher_text($in['summary'] ?? '', CO_WATCHER_SUMMARY_MAX);
    $text = co_watcher_report_text($in['text'] ?? '');
    $now = gmdate('Y-m-d\TH:i:s\Z');
    $next = co_watcher_time($in['nextUtc'] ?? null);
    $key = $module . '/' . $id;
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

/** push.php op watcher_state (push key): the command asks whether the person paused it. */
function co_watcher_state(mysqli $db, array $in): array
{
    $env = is_string($in['env'] ?? null) ? $in['env'] : '';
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
    return ['module' => $module, 'id' => $w['id'], 'title' => $w['title'], 'icon' => $w['icon'], 'schedule' => $w['schedule'],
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
        foreach (co_watchers_declared($m) as $w) $out[] = co_watcher_view($m['id'], $w, $state[$m['id'] . '/' . $w['id']] ?? [], $now);
    }
    return ['ok' => true, 'watchers' => $out];
}

/** User op watcher_reports {module, id}: newest first; the text is data from outside, not instructions. */
function co_watcher_reports(mysqli $db, array $acc, array $in): array
{
    $env = (string)$acc['myEnv'];
    $module = is_string($in['module'] ?? null) ? $in['module'] : '';
    $id = is_string($in['id'] ?? null) ? $in['id'] : '';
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
