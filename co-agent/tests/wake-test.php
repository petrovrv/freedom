<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// job_wait file flags (wake-lib.php) in a private temporary state tree; no database or network. Driver (lays out web/auth):
// python co-agent/tests/actions-test.py --test wake-test.php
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
    check('maximum timeout is clamped to 15 s', (int)ini_get('max_execution_time') === 25);
    check('first poll includes last second', co_job_wait('host-a', 1, '')['wake']);
    co_wake_touch('host-a');
    $r = co_job_wait('host-a', 1, $next['since']);
    check('same-second writes have distinct tokens', $r['wake']);
    $code = 'require ' . var_export(realpath(__DIR__ . '/../web/agent/wake-lib.php'), true)
        . '; usleep(300000); co_wake_touch();';
    // the child gets the test home explicitly; PHP start-up on Windows can take a second or more
    $child = proc_open([PHP_BINARY, '-r', $code], [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']], $pipes,
        null, ['CO_AGENT_HOME' => $home] + getenv());
    $start = microtime(true);
    $next = co_job_wait('host-a', 8, $r['since']);
    $took = microtime(true) - $start;
    $err = stream_get_contents($pipes[2]);
    foreach ($pipes as $pipe) fclose($pipe);
    $code = proc_close($child);
    check('global signal interrupts an active wait', $code === 0 && $next['wake'] && $took < 7.5);
    if (!$next['wake'] || $code !== 0) echo "  child exit $code, waited " . round($took, 2) . " s: $err
";
    check('consumed token times out', !co_job_wait('host-a', 1, $next['since'])['wake']);
    file_put_contents(co_wake_path('host-a'), '1-old');
    file_put_contents(co_wake_path('_any'), '1-old');
    check('initial poll ignores old signals', !co_job_wait('host-a', 1, '')['wake']);
    try { co_job_wait('../outside', 1, ''); check('reject traversal', false); }
    catch (InvalidArgumentException) { check('reject traversal', true); }
    try { co_wake_path('a..b'); check('reject double dot', false); }
    catch (InvalidArgumentException) { check('reject double dot', true); }
    try { co_wake_path('slots'); check('reject the slots directory name', false); }
    catch (InvalidArgumentException) { check('reject the slots directory name', true); }
    // ids of co_db_id_ok with . and @ work
    co_wake_touch('pc.home@lan');
    check('host id with dot and at sign', co_job_wait('pc.home@lan', 1, '')['wake']);
    // all slots taken: an answer at once with retryAfter, a freed slot lets the wait run again
    $cur = co_job_wait('host-a', 1, '')['since'];
    $held = [];
    for ($i = 0; $i < CO_WAKE_SLOTS; $i++) $held[] = co_wake_slot();
    check('slots are handed out', !in_array(null, $held, true) && co_wake_slot() === null);
    $start = microtime(true);
    $busy = co_job_wait('host-a', 15, $cur);
    check('no free slot answers at once', $busy['ok'] && !$busy['wake'] && $busy['retryAfter'] === 5 && $busy['since'] === $cur
        && microtime(true) - $start < 1);
    fclose(array_pop($held));
    check('freed slot is used and released', !co_job_wait('host-a', 1, $cur)['wake'] && co_wake_slot() !== null);
    foreach ($held as $h) fclose($h);
    // vNEXT prewarm hints: handed out once with the wake, deduplicated, other hosts untouched
    $cur = co_job_wait('host-p', 1, '')['since'];
    co_prewarm_add('host-p', 'CHAT-A');
    co_prewarm_add('host-p', 'CHAT-A');
    co_prewarm_add('host-q', 'CHAT-B');
    $w = co_job_wait('host-p', 1, $cur);
    check('prewarm wakes its host with the chat once', $w['wake'] && ($w['prewarm'] ?? null) === ['CHAT-A']);
    $w2 = co_job_wait('host-p', 1, $w['since']);
    check('prewarm is handed out only once', !$w2['wake'] && !isset($w2['prewarm']));
    check('prewarm of another host stays', co_prewarm_take('host-q', false) === ['CHAT-B']);
} finally {
    foreach (glob($home . '/co-agent/state/wake/slots/*') ?: [] as $f) @unlink($f);
    foreach (glob($home . '/co-agent/state/wake/*') ?: [] as $f) if (is_file($f)) unlink($f);
    foreach (['/co-agent/state/wake/slots', '/co-agent/state/wake', '/co-agent/state', '/co-agent', ''] as $d) if (is_dir($home . $d)) rmdir($home . $d);
}
exit($fail ? 1 : 0);
