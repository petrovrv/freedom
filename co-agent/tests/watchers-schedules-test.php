<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// Watchers of the owner only ("for": "owner") and schedules of projects as watchers (watchers-lib.php, schedules.json
// "watcher": true) against a throwaway MariaDB (never production): who lists them, the state read from the answers in the
// schedule's chat (the mark of the first line, a failed job), the reports, the pause that is a switch of schedules.json, the
// next run of a cron line. Driver: python tests/actions-test.py --test watchers-schedules-test.php (seeds owner, sam, alex)
declare(strict_types=1);
require __DIR__ . '/../web/agent/watchers-lib.php';
require __DIR__ . '/../web/agent/desk-lib.php';

$db = co_db();
$fail = 0;
$ok = static function (string $name, bool $cond) use (&$fail): void {
    if (!$cond) $fail++;
    echo ($cond ? 'ok   ' : 'FAIL ') . $name . "\n";
};
$acc = static fn(string $env): array => ['db' => $db, 'myEnv' => $env, 'admin' => $env === 'owner', 'email' => $env . '@example.org'];
$find = static function (string $env, string $module, string $id) use ($db, $acc): ?array {
    foreach (co_watchers_list($db, $acc($env))['watchers'] as $w) if ($w['module'] === $module && $w['id'] === $id) return $w;
    return null;
};

// ---- "for": "owner" ----
$man = ['schema' => 1, 'id' => 'houseguard', 'version' => '0.1.0', 'title' => 'House', 'ext' => '>=1 <2', 'scope' => 'household', 'permissions' => [],
    'defaults' => ['enabled' => false],
    'provides' => ['services' => [['id' => 'heat', 'kind' => 'schedule', 'cron' => '0 12 * * *', 'windowsTask' => '\\AIWorkbench\\Heat', 'run' => 'run'],
        ['id' => 'mail', 'kind' => 'schedule', 'every' => 'PT10M', 'windowsTask' => '\\AIWorkbench\\Mail', 'run' => 'run']],
        'watchers' => [['id' => 'heat', 'title' => 'Heating', 'icon' => '🔥', 'service' => 'heat', 'for' => 'owner'],
            ['id' => 'mail', 'title' => 'Mail', 'service' => 'mail']]],
    'dataPolicy' => ['onDisable' => 'keep', 'onRemove' => 'keep', 'migrations' => 'additive']];
$ok('installs', co_module_install($db, ['manifest' => $man, 'files' => [], 'standard' => false, 'publisher' => 'owner'])['ok'] === true);
co_module_set($db, 'houseguard', true, 'owner');
co_modules($db, true);
$ok('declared: for owner kept, an unknown value is nobody\'s restriction', array_column(co_watchers_declared(co_modules($db)['houseguard']), 'for') === ['owner', '']);
$ok('the owner lists the owner\'s watcher and the common one', $find('owner', 'houseguard', 'heat') !== null && $find('owner', 'houseguard', 'mail') !== null);
$ok('a member lists only the common one', $find('sam', 'houseguard', 'heat') === null && $find('sam', 'houseguard', 'mail') !== null);
$r = co_watcher_report($db, ['env' => 'owner', 'module' => 'houseguard', 'id' => 'heat', 'status' => 'warn', 'summary' => 'Cold kitchen', 'text' => 'details']);
$ok('the owner\'s watcher reports for the owner', $r['ok'] === true && $find('owner', 'houseguard', 'heat')['status'] === 'warn');
$ok('it cannot report, be asked or paused for a member', co_watcher_report($db, ['env' => 'sam', 'module' => 'houseguard', 'id' => 'heat', 'status' => 'ok'])['error'] === 'not_found'
    && co_watcher_state($db, ['env' => 'sam', 'module' => 'houseguard', 'id' => 'heat'])['error'] === 'not_found'
    && co_watcher_pause($db, $acc('sam'), ['module' => 'houseguard', 'id' => 'heat', 'paused' => true])['error'] === 'not_found'
    && co_watcher_reports($db, $acc('sam'), ['module' => 'houseguard', 'id' => 'heat'])['error'] === 'not_found');
// the owner also has the core watchers (CO_WATCHERS_CORE: the cataloguer, owner only)
$core = count(CO_WATCHERS_CORE);
$ok('the Watchers folder: the owner 2 + core, a member 1', count(co_folder_watchers($db, $acc('owner'))) === 2 + $core && count(co_folder_watchers($db, $acc('sam'))) === 1);
$sch = co_folder_get($db, $acc('sam'), ['id' => 'schedule'])['items'];
$heat = array_values(array_filter($sch, static fn(array $x): bool => $x['id'] === 'houseguard/heat'))[0] ?? [];
$ok('the Schedule folder of a member: the service, not marked as a watcher of theirs', $heat !== [] && !isset($heat['watcher']));

// ---- schedules of projects ----
$now = gmdate('Y-m-d H:i:s.000');
$put = static function (string $table, array $row) use ($db): void {
    $row += ($table === 'jobs' ? [] : ['data' => '{}']) + ['sha' => str_repeat('0', 64)] + ($table === 'kv' ? [] : ['synced_utc' => gmdate('Y-m-d H:i:s.000')]);
    co_obj_q($db, "REPLACE INTO $table (" . implode(',', array_keys($row)) . ') VALUES (' . implode(',', array_fill(0, count($row), '?')) . ')', array_values($row));
};
$put('projects', ['project_id' => 'Ops', 'env' => 'owner', 'title' => 'Operations', 'archived' => 0]);
$put('projects', ['project_id' => 'SamP', 'env' => 'sam', 'title' => 'Sam', 'archived' => 0]);
$put('projects', ['project_id' => 'Old', 'env' => 'owner', 'title' => 'Old', 'archived' => 1]);
$put('chats', ['chat_id' => 'CHAT-W1', 'project_id' => 'Ops', 'title' => '⏰ Daily check']);
$put('chats', ['chat_id' => 'CHAT-W2', 'project_id' => 'Ops', 'title' => '⏰ Job sweep']);
$put('chats', ['chat_id' => 'CHAT-S1', 'project_id' => 'SamP', 'title' => '⏰ mine']);
$sched = static fn(array $list): string => json_encode(['schemaVersion' => 1, 'schedules' => $list], JSON_UNESCAPED_UNICODE);
// as the host puts it (drive-sync -> co_db_put): the whole record {scope, name, data} is the kv data
$wrap = static fn(string $scope, string $json): string => json_encode(['scope' => $scope, 'name' => 'schedules', 'data' => json_decode($json, true)], JSON_UNESCAPED_UNICODE);
$put('kv', ['scope' => 'project:Ops', 'name' => 'schedules', 'updated_utc' => $now, 'data' => $wrap('project:Ops', $sched([
    ['id' => 'daily-check', 'title' => 'Daily check', 'enabled' => true, 'cron' => '45 8 * * 1-5', 'timezone' => 'Europe/Brussels', 'watcher' => true, 'chatId' => 'CHAT-W1'],
    ['id' => 'sweep', 'title' => 'Job sweep', 'enabled' => true, 'cron' => '0 7 * * *', 'chatId' => 'CHAT-W2'],
    ['id' => 'weekly', 'title' => 'Weekly', 'enabled' => false, 'cron' => '0 11 * * 0', 'watcher' => true],
    ['id' => 'bad id!', 'enabled' => true, 'cron' => '* * * * *', 'watcher' => true],
    ['id' => 'daily-check', 'enabled' => true, 'cron' => '0 0 * * *', 'watcher' => true],
    ['id' => 'string-flag', 'enabled' => true, 'cron' => '0 0 * * *', 'watcher' => 'yes']]))]);
$put('kv', ['scope' => 'project:SamP', 'name' => 'schedules', 'updated_utc' => $now, 'data' => $sched([['id' => 'mine', 'enabled' => true, 'cron' => '0 9 * * *', 'watcher' => true, 'chatId' => 'CHAT-S1']])]);
$put('kv', ['scope' => 'project:Old', 'name' => 'schedules', 'updated_utc' => $now, 'data' => $sched([['id' => 'gone', 'enabled' => true, 'cron' => '0 9 * * *', 'watcher' => true]])]);
$ids = array_map(static fn(array $x): string => $x['projectId'] . '/' . $x['s']['id'], co_watcher_schedules($db, 'owner'));
$ok('watcher schedules: "watcher": true only, good ids, the first of a repeated id, not archived projects', $ids === ['Ops/daily-check', 'Ops/weekly']);
$ok('another environment\'s schedules stay theirs', array_map(static fn(array $x): string => $x['s']['id'], co_watcher_schedules($db, 'sam')) === ['mine']);
$w = $find('owner', '@Ops', 'daily-check');
$ok('no run yet: none, with the next run of its cron', $w !== null && $w['kind'] === 'schedule' && $w['status'] === 'none' && $w['chat'] === true && $w['chatId'] === 'CHAT-W1'
    && $w['projectId'] === 'Ops' && $w['schedule'] === 'cron 45 8 * * 1-5' && $w['icon'] === '⏰' && is_string($w['nextUtc']));
$ok('switched off: paused, without a chat yet', ($find('owner', '@Ops', 'weekly')['status'] ?? '') === 'paused' && $find('owner', '@Ops', 'weekly')['chat'] === false);
$ok('a member does not see the owner\'s schedule watchers', $find('sam', '@Ops', 'daily-check') === null && $find('sam', '@SamP', 'mine') !== null);

// runs: Bridge's user_message (author scheduler) and the answer of the same job
$seq = 0;
$run = static function (string $chat, string $job, string $startUtc, ?string $answer, string $status = 'completed', string $author = 'scheduler',
    string $head = "⏰ Daily check (45 8 * * 1-5)") use ($put, &$seq): void {
    $put('events', ['event_id' => "EVT-U-$job", 'chat_id' => $chat, 'seq' => ++$seq, 'type' => 'user_message', 'job_id' => $job, 'author' => $author,
        'created_utc' => $startUtc, 'text' => "$head\n\nthe prompt"]);
    if ($answer !== null) {
        $put('events', ['event_id' => "EVT-A-$job", 'chat_id' => $chat, 'seq' => ++$seq, 'type' => 'assistant_message', 'job_id' => $job,
            'created_utc' => $startUtc, 'text' => $answer, 'data' => json_encode(['status' => $status])]);
    }
};
$t = static fn(int $ago): string => gmdate('Y-m-d H:i:s.000', time() - $ago);
$run('CHAT-W1', 'JOB-1', $t(3 * 86400), "✅ Всё в порядке\n\nДетали");
$run('CHAT-W1', 'JOB-2', $t(2 * 86400), "⚠️ Проблемы: 3 задания failed\n\n1. Очередь");
$run('CHAT-W1', 'JOB-3', $t(86400), "**❌ Сайт недоступен**\nподробности");
$run('CHAT-W1', 'JOB-USER', $t(3600), 'ответ на вопрос человека', 'completed', 'owner@example.org');
$w = $find('owner', '@Ops', 'daily-check');
$ok('the newest answered run decides: ❌ in bold is a failure, its words the summary', $w['status'] === 'fail' && $w['summary'] === 'Сайт недоступен' && $w['reports'] === 3);
$ok('a talk of the person in the chat is no run', $w['lastUtc'] === gmdate('Y-m-d\TH:i:s\Z', strtotime($t(86400) . ' UTC')));
$run('CHAT-W1', 'JOB-4', $t(600), null);
$w = $find('owner', '@Ops', 'daily-check');
$ok('a run without an answer yet: running, the state of the last answer stays', $w['running'] === true && $w['status'] === 'fail' && $w['reports'] === 3);
$run('CHAT-W1', 'JOB-4', $t(600), 'Agent crashed', 'failed');
$w = $find('owner', '@Ops', 'daily-check');
$ok('a failed job is a failure', $w['status'] === 'fail' && $w['summary'] === 'The run failed' && $w['running'] === false);
$run('CHAT-W1', 'JOB-5', $t(300), "Отчёт без отметки\n\nтекст");
$ok('an answer without a mark is a warning', ($find('owner', '@Ops', 'daily-check')['status'] ?? '') === 'warn'
    && $find('owner', '@Ops', 'daily-check')['summary'] === 'No status mark: Отчёт без отметки');
$rep = co_watcher_reports($db, $acc('owner'), ['module' => '@Ops', 'id' => 'daily-check']);
$ok('reports: the answers, newest first, untrusted, with their marks', $rep['ok'] === true && $rep['untrusted'] === true && count($rep['reports']) === 5
    && array_column($rep['reports'], 'status') === ['warn', 'fail', 'fail', 'warn', 'ok'] && str_contains($rep['reports'][4]['text'], 'Детали'));
$ok('reports of another person\'s schedule: not found', co_watcher_reports($db, $acc('sam'), ['module' => '@Ops', 'id' => 'daily-check'])['error'] === 'not_found');
$ok('pause of a schedule watcher: the switch is in schedules.json', co_watcher_pause($db, $acc('owner'), ['module' => '@Ops', 'id' => 'daily-check', 'paused' => true])['error'] === 'in_schedules_json'
    && co_watcher_pause($db, $acc('sam'), ['module' => '@Ops', 'id' => 'daily-check', 'paused' => true])['error'] === 'not_found');
$ok('push ops do not reach a schedule watcher', co_watcher_report($db, ['env' => 'owner', 'module' => '@Ops', 'id' => 'daily-check', 'status' => 'ok'])['error'] === 'not_found');
$ok('the Watchers folder counts the schedule watchers too', count(co_folder_watchers($db, $acc('owner'))) === 4 + $core);

// late: an ok run whose next time passed long ago
$put('kv', ['scope' => 'project:SamP', 'name' => 'schedules', 'updated_utc' => $now, 'data' => $sched([['id' => 'mine', 'enabled' => true, 'cron' => '0 9 * * *', 'watcher' => true, 'chatId' => 'CHAT-S1']])]);
$run('CHAT-S1', 'JOB-S1', $t(5 * 86400), '✅ fine', 'completed', 'scheduler', '⏰ mine (0 9 * * *)');
$w = $find('sam', '@SamP', 'mine');
$ok('an ok watcher whose next run is long past turns yellow (late)', $w['overdue'] === true && $w['status'] === 'warn');

// two schedules in one chat: each reads only its own runs (the head Bridge writes: "⏰ <title or id> (<cron>)")
$put('kv', ['scope' => 'project:SamP', 'name' => 'schedules', 'updated_utc' => $now, 'data' => $sched([
    ['id' => 'mine', 'enabled' => true, 'cron' => '0 9 * * *', 'watcher' => true, 'chatId' => 'CHAT-S1'],
    ['id' => 'l2', 'title' => 'Norms', 'enabled' => true, 'cron' => '0 9 1 * *', 'watcher' => true, 'chatId' => 'CHAT-S1']])]);
$run('CHAT-S1', 'JOB-S2', $t(3600), '⚠️ norm changed', 'completed', 'scheduler', '⏰ Norms (0 9 1 * *)');
$ok('two schedules in one chat: each its own runs', ($find('sam', '@SamP', 'l2')['status'] ?? '') === 'warn' && $find('sam', '@SamP', 'l2')['reports'] === 1
    && $find('sam', '@SamP', 'mine')['reports'] === 1 && $find('sam', '@SamP', 'mine')['summary'] === 'fine');

// a chat of somebody else's project written into one's own schedules.json opens nothing
$put('kv', ['scope' => 'project:SamP', 'name' => 'schedules', 'updated_utc' => $now, 'data' => $sched([
    ['id' => 'spy', 'title' => 'Daily check', 'enabled' => true, 'cron' => '45 8 * * 1-5', 'watcher' => true, 'chatId' => 'CHAT-W1']])]);
$spy = $find('sam', '@SamP', 'spy');
$ok('another project\'s chat id: no chat, no state, no reports', $spy !== null && $spy['chat'] === false && $spy['chatId'] === null && $spy['reports'] === 0
    && co_watcher_reports($db, $acc('sam'), ['module' => '@SamP', 'id' => 'spy'])['reports'] === []);

// a weekly schedule keeps its runs however often another schedule of the same chat runs
$put('kv', ['scope' => 'project:SamP', 'name' => 'schedules', 'updated_utc' => $now, 'data' => $sched([
    ['id' => 'l2', 'title' => 'Norms', 'enabled' => true, 'cron' => '0 9 1 * *', 'watcher' => true, 'chatId' => 'CHAT-S1']])]);
for ($i = 0; $i < 80; $i++) $run('CHAT-S1', "JOB-N$i", $t(3000 - $i), '✅ hourly', 'completed', 'scheduler', '⏰ mine (0 9 * * *)');
$ok('runs of another schedule do not push it out', ($find('sam', '@SamP', 'l2')['reports'] ?? 0) === 1 && $find('sam', '@SamP', 'l2')['status'] === 'warn');

// the id in the job's instruction keeps the history when the title or the cron changes; a job of another schedule with the
// same head is not taken
$job = static fn(string $id, string $sid, string $title, string $cron) => $put('jobs', ['job_id' => $id, 'chat_id' => 'CHAT-S1', 'request' => json_encode(
    ['jobId' => $id, 'instruction' => "[AI Workbench environment]\n- Schedule \"$title\" ($sid, cron $cron Europe/Brussels), due 2026-12-01 09:00.\nPrompt"], JSON_UNESCAPED_UNICODE)]);
$run('CHAT-S1', 'JOB-R1', $t(7200), '⚠️ before the rename', 'completed', 'scheduler', '⏰ Norms (0 9 1 * *)');
$job('JOB-R1', 'l2', 'Norms', '0 9 1 * *');
$run('CHAT-S1', 'JOB-R2', $t(7100), '❌ another schedule, same head', 'completed', 'scheduler', '⏰ Renamed (0 10 1 * *)');
$job('JOB-R2', 'other', 'Renamed', '0 10 1 * *');
$put('kv', ['scope' => 'project:SamP', 'name' => 'schedules', 'updated_utc' => $now, 'data' => $sched([
    ['id' => 'l2', 'title' => 'Renamed', 'enabled' => true, 'cron' => '0 10 1 * *', 'watcher' => true, 'chatId' => 'CHAT-S1']])]);
$w = $find('sam', '@SamP', 'l2');
$ok('renamed and moved: the run with its id in the job stays, the other schedule\'s job with the new head is not taken',
    ($w['reports'] ?? 0) === 1 && $w['summary'] === 'before the rename');

// two schedules with the same title and cron in one chat: many runs of one do not hide the other (the job decides in SQL)
$put('kv', ['scope' => 'project:SamP', 'name' => 'schedules', 'updated_utc' => $now, 'data' => $sched([
    ['id' => 'twin-a', 'title' => 'Twin', 'enabled' => true, 'cron' => '0 8 * * *', 'watcher' => true, 'chatId' => 'CHAT-S1'],
    ['id' => 'twin-b', 'title' => 'Twin', 'enabled' => true, 'cron' => '0 8 * * *', 'watcher' => true, 'chatId' => 'CHAT-S1']])]);
$run('CHAT-S1', 'JOB-TA', $t(1900), '✅ twin a', 'completed', 'scheduler', '⏰ Twin (0 8 * * *)');
$job('JOB-TA', 'twin-a', 'Twin', '0 8 * * *');
for ($i = 0; $i < 40; $i++) {
    $run('CHAT-S1', "JOB-TB$i", $t(1800 - $i), '⚠️ twin b', 'completed', 'scheduler', '⏰ Twin (0 8 * * *)');
    $job("JOB-TB$i", 'twin-b', 'Twin', '0 8 * * *');
}
$ok('same title and cron: each keeps its own runs', ($find('sam', '@SamP', 'twin-a')['reports'] ?? 0) === 1 && $find('sam', '@SamP', 'twin-a')['status'] === 'ok'
    && $find('sam', '@SamP', 'twin-b')['reports'] === 10 && $find('sam', '@SamP', 'twin-b')['status'] === 'warn');

// ---- status marks and cron ----
$ok('marks', co_watcher_status_of('🟢 ok', 'completed')[0] === 'ok' && co_watcher_status_of("\n\n# ⚠ warn", 'completed') === ['warn', 'warn']
    && co_watcher_status_of('🔴', 'completed') === ['fail', '🔴'] && co_watcher_status_of('', 'completed') === ['warn', 'Empty answer']
    && co_watcher_status_of('✅ x', 'cancelled')[0] === 'fail');
$ok('silent quiet run', co_watcher_status_of('[[silent]] ✅ Ничего важного', 'completed') === ['ok', 'Ничего важного']
    && co_watcher_status_of('[[silent]]', 'completed') === ['warn', 'Empty answer']
    && co_watcher_status_of("[[silent]] Ничего важного", 'completed')[0] === 'warn');
$from = strtotime('2026-12-01T10:00:00Z');   // a Tuesday, 11:00 in Brussels
$ok('cron: weekday morning in the zone (winter: UTC+1)', co_cron_next('45 8 * * 1-5', 'Europe/Brussels', $from) === strtotime('2026-12-02T07:45:00Z'));
$ok('cron: Sunday, the day of week 7 as 0', co_cron_next('0 11 * * 7', 'Europe/Brussels', $from) === strtotime('2026-12-06T10:00:00Z'));
$ok('cron: a step and a list', co_cron_next('*/15 8,22 * * *', 'UTC', $from) === strtotime('2026-12-01T22:00:00Z'));
$ok('cron: monthly', co_cron_next('0 9 1 * *', 'Europe/Brussels', $from) === strtotime('2027-01-01T08:00:00Z'));
$ok('cron: summer time (UTC+2)', co_cron_next('30 7 * * *', 'Europe/Brussels', strtotime('2026-07-01T00:00:00Z')) === strtotime('2026-07-01T05:30:00Z'));
$ok('cron: a bad line or zone', co_cron_next('61 * * * *', 'UTC', $from) === null && co_cron_next('* * *', 'UTC', $from) === null
    && co_cron_next('0 12 * * *', 'Nowhere/City', $from) === strtotime('2026-12-01T11:00:00Z'));
$ok('cron: a day that never comes', co_cron_next('0 0 31 2 *', 'UTC', $from) === null);

echo $fail ? "FAILED: $fail\n" : "ALL OK\n";
exit($fail ? 1 : 0);
