<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
declare(strict_types=1);

/*
 * Cron entry of the cataloguer of business cards (schema 31, Freedom F16c.2, SPEC §3.4b п. 6.2). Every 5 minutes; since 2026-12-13 watch-cron.php
 * launches it as a detached process while some environment has it on (a line of its own in the cron of the site works as well):
 *   /usr/bin/php ~/co-agent/cron/catalog.php
 * For every environment that switched it on (kv env/<env> 'catalog'): one tick under its own locks (GET_LOCK 'co-catalog-<env>' and the lock
 * file of the tick), at most four minutes, then the state of the core watcher co/catalog is reported with the same function the module
 * watchers use (watchers-lib.php co_watcher_core_report; no push key: this runs on the site). The pause of the person is read before any work.
 * Off by default; the model call runs only for the owner's environment and only inside the budget (catalog-lib.php).
 */

require_once __DIR__ . '/boot.php';
require_once CO_AGENT_WEB . '/db-lib.php';
require_once CO_AGENT_WEB . '/catalog-lib.php';

/** One run for all environments; returns env => the result of its tick (or {state: locked | error}). */
function co_catalog_cron_run(): array
{
    $db = co_db();
    // the host closes a connection that is idle for 20 s and a call of the model takes longer now and then: the session (and with it GET_LOCK) must survive
    $db->query('SET SESSION wait_timeout = 1800');
    $dir = co_agent_home() . '/co-agent/state';
    if (!is_dir($dir)) @mkdir($dir, 0700, true);
    $out = [];
    $envs = [];
    foreach (co_obj_q($db, "SELECT scope, data FROM kv WHERE name = 'catalog' AND scope LIKE 'env/%'") as $r) {
        $d = json_decode((string)$r['data'], true);
        $env = substr((string)$r['scope'], 4);
        $known = co_obj_q($db, "SELECT 1 FROM kv WHERE scope = ? AND name = 'watchers'", [$r['scope']]) !== [];
        if (preg_match('/^[a-z0-9-]{1,40}$/', $env) && ((is_array($d) && ($d['enabled'] ?? false) === true) || $known)) $envs[] = $env;
    }
    foreach ($envs as $env) {
        $file = @fopen($dir . '/catalog-' . $env . '.lock', 'c');
        $got = $db->query("SELECT GET_LOCK(CONCAT(DATABASE(), '.co-catalog-" . $env . "'), 0)")->fetch_row()[0] ?? null;
        if ($file === false || !flock($file, LOCK_EX | LOCK_NB) || (int)$got !== 1) {
            $out[$env] = ['state' => 'locked'];
            continue;
        }
        try {
            $res = co_catalog_tick($db, $env);
            [$status, $summary] = co_catalog_watch_view($db, $env, $res);
        } catch (Throwable $e) {
            // the code and the class only: no text of a message or of the model's answer goes to the state
            $res = ['state' => 'error'];
            [$status, $summary] = ['fail', 'исключение тика: ' . get_class($e)];
            fwrite(STDERR, 'catalog ' . $env . ': ' . get_class($e) . "\n");
        } finally {
            $db->query("SELECT RELEASE_LOCK(CONCAT(DATABASE(), '.co-catalog-" . $env . "'))");
            flock($file, LOCK_UN);
            fclose($file);
        }
        try {
            // the watcher is the owner's: nothing is written for another environment (SPEC §3.4b п. 6.1)
            if (co_is_owner_env($env)) co_watcher_core_report($db, $env, 'catalog', $status, $summary);
        } catch (Throwable $e) {
            fwrite(STDERR, 'catalog watcher ' . $env . ': ' . get_class($e) . "\n");
        }
        $out[$env] = $res;
    }
    return $out;
}

if (PHP_SAPI === 'cli' && isset($argv[0]) && realpath($argv[0]) === realpath(__FILE__)) {
    foreach (co_catalog_cron_run() as $env => $r) {
        if (($r['state'] ?? '') !== 'off' && ($r['state'] ?? '') !== 'idle') {
            fwrite(STDOUT, gmdate('c') . ' catalog ' . $env . ' ' . json_encode(['state' => $r['state'] ?? '', 'calls' => $r['calls'] ?? 0, 'blocks' => $r['blocks'] ?? 0]) . "\n");
        }
    }
}
