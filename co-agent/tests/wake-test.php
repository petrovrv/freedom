<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// Run with PHP CLI; a private temporary state tree, no database or network.
declare(strict_types=1);
$home = sys_get_temp_dir() . '/co-wake-test-' . bin2hex(random_bytes(6));
putenv('CO_AGENT_HOME=' . $home);
require __DIR__ . '/../web/agent/wake-lib.php';
$fail = 0;
function check(string $name, bool $ok): void {
    global $fail;
    if (!$ok) $fail++;
    echo ($ok ? 'ok ' : 'FAIL ') . $name . "\n";
}
try {
    $start = microtime(true);
    $r = co_job_wait('host-a', 0, '');
    check('empty initial timeout, minimum one second', !$r['wake'] && $r['since'] === '0|0' && microtime(true) - $start >= 1);
    co_wake_touch('host-b');
    $r = co_job_wait('host-a', 1, $r['since']);
    check('other host does not wake', !$r['wake']);
    co_wake_touch('host-a');
    $next = co_job_wait('host-a', 99, $r['since']);
    check('between-request signal retained', $next['ok'] && $next['wake'] && $next['since'] !== $r['since']);
    check('maximum timeout is clamped', (int)ini_get('max_execution_time') === 35);
    check('first poll includes last second', co_job_wait('host-a', 1, '')['wake']);
    co_wake_touch('host-a');
    $r = co_job_wait('host-a', 1, $next['since']);
    check('same-second writes have distinct tokens', $r['wake']);
    $code = 'require ' . var_export(realpath(__DIR__ . '/../web/agent/wake-lib.php'), true)
        . '; usleep(300000); co_wake_touch();';
    $child = proc_open([PHP_BINARY, '-r', $code], [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes);
    $start = microtime(true);
    $next = co_job_wait('host-a', 3, $r['since']);
    foreach ($pipes as $pipe) fclose($pipe);
    check('global signal interrupts an active wait', proc_close($child) === 0 && $next['wake'] && microtime(true) - $start < 2);
    check('consumed token times out', !co_job_wait('host-a', 1, $next['since'])['wake']);
    file_put_contents(co_wake_path('host-a'), '1-old');
    file_put_contents(co_wake_path('_any'), '1-old');
    check('initial poll ignores old signals', !co_job_wait('host-a', 1, '')['wake']);
    try { co_job_wait('../outside', 1, ''); check('reject traversal', false); }
    catch (InvalidArgumentException) { check('reject traversal', true); }
} finally {
    foreach (glob($home . '/co-agent/state/wake/*') ?: [] as $f) unlink($f);
    foreach (['/co-agent/state/wake', '/co-agent/state', '/co-agent', ''] as $d) if (is_dir($home . $d)) rmdir($home . $d);
}
exit($fail ? 1 : 0);
