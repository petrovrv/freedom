<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// php tests/drafts.php  (from the module folder): 0.7.0 - the site holds no draft: status and sealed calls go through the
// home-relay lib, an older drafts.json is reduced to id/state, no op of the module hands out or stores a text.
declare(strict_types=1);
function co_db_id_ok(mixed $v): bool { return is_string($v) && preg_match('/^[A-Za-z0-9_-]{1,64}$/', $v) === 1; }
function co_push_write_atomic(string $p, string $v, int $m = 0600): void { file_put_contents($p . '.t', $v); rename($p . '.t', $p); }
$relay = require __DIR__ . '/../../home-relay/server/ops.php';
$h = require __DIR__ . '/../server/ops.php';  // requires whatsapp-lib.php and whatsapp-draft.php
$d = sys_get_temp_dir() . '/wa-draft-test-' . bin2hex(random_bytes(5));
mkdir($d);
$checks = 0;
function check(bool $v, string $what): void { global $checks; if (!$v) throw new Exception("failed: $what"); $checks++; }
$rc = ['stateDir' => $d, 'myEnv' => 'enva', 'owner' => true];
$own = ['stateDir' => $d, 'myEnv' => 'enva', 'owner' => true, 'relay' => [$relay['relay'], $rc]];
$member = ['stateDir' => $d, 'myEnv' => 'envb', 'owner' => false, 'relay' => [$relay['relay'], ['myEnv' => 'envb', 'owner' => false] + $rc]];
$sealed = ['id' => str_repeat('a', 32), 'pk' => base64_encode('pk'), 'iv' => base64_encode('iv'), 'ct' => base64_encode('ciphertext')];
$f = "$d/drafts.json";
try {
    // the manifest, the ops of the module and what the site can do agree: no draft op stores or reads a text on the site
    $manifest = json_decode(file_get_contents(__DIR__ . '/../module.json'), true);
    $ops = $manifest['server']['ops'];
    foreach (['user', 'push', 'host'] as $kind) {
        check(array_keys($h[$kind]) === $ops[$kind], "manifest ops of $kind equal the handlers");
    }
    foreach (['wa_draft_create', 'wa_draft_get', 'wa_draft_save', 'wa_draft_send', 'wa_draft_cancel', 'wa_draft_discard', 'wa_outbox', 'wa_outbox_done'] as $gone) {
        check(!isset($h['user'][$gone]) && !isset($h['host'][$gone]), "$gone is no site op any more");
    }
    $create = array_values(array_filter($manifest['provides']['actions'], fn($a) => $a['op'] === 'wa_draft_create'))[0];
    check(($create['via'] ?? '') === 'home-relay' && $create['outward'] === false && in_array('home-relay', $manifest['requires']['modules'], true),
        'wa_draft_create goes through the home relay');
    check(version_compare($manifest['version'], '0.7.0', '>='), 'version');
    $src = file_get_contents(__DIR__ . '/../server/whatsapp-draft.php');
    check(!preg_match('/function co_wa_draft_(create|get|save|send|cancel|discard)|function co_wa_outbox/', $src), 'no draft handler left in the site code');

    // status through the relay: flat counters, never text; the owner only
    check($h['user']['wa_draft_status']($own, []) ['paired'] === false, 'not paired at first');
    check(($h['user']['wa_draft_call']($own, $sealed)['error'] ?? '') === 'not_paired', 'call without worker');
    $t = $relay['push']['relay_worker_token']($rc, ['env' => 'enva'])['token'];
    co_relay_worker($rc, ['env' => 'enva', 'token' => $t, 'nowait' => 1, 'status' => ['pub' => base64_encode('P'), 'modules' => ['concierge-mail' => ['bound' => true]]]]);
    check(($h['user']['wa_draft_call']($own, $sealed)['error'] ?? '') === 'not_served', 'a worker without the keeper handler');
    co_relay_worker($rc, ['env' => 'enva', 'token' => $t, 'nowait' => 1, 'status' => ['pub' => base64_encode('P'), 'modules' => ['whatsapp' => [
        'bound' => true, 'open' => 2, 'queued' => 1, 'to' => 'Anna', 'text' => 'leak']]]]);
    $st = $h['user']['wa_draft_status']($own, []);
    check($st['paired'] && $st['online'] && $st['open'] === 2 && $st['queued'] === 1 && $st['pub'] === base64_encode('P'), 'flat counters');
    check(!array_key_exists('to', $st) && !array_key_exists('text', $st) && strpos(json_encode($st), 'Anna') === false, 'no recipient or text through the site');
    check(($h['user']['wa_draft_status']($member, [])['error'] ?? '') === 'owner_only', 'a member has no card status');
    check(($h['user']['wa_draft_call']($member, $sealed)['error'] ?? '') === 'owner_only', 'a member cannot reach the keeper');

    // migration: a 0.6.x drafts.json loses recipient, text, purpose
    $old = ['items' => [
        'DAAAAAAAAAAAAAAA' => ['id' => 'DAAAAAAAAAAAAAAA', 'env' => 'enva', 'to' => 'Anna', 'text' => 'secret', 'purpose' => 'key', 'state' => 'draft', 'rev' => 2, 'created' => time() - 50, 'updated' => time() - 5, 'sendAfter' => 0],
        'DBBBBBBBBBBBBBBB' => ['id' => 'DBBBBBBBBBBBBBBB', 'env' => 'enva', 'to' => 'Bob', 'text' => 'queued text', 'purpose' => '', 'state' => 'queued', 'rev' => 1, 'created' => time() - 50, 'updated' => time() - 5, 'sendAfter' => time() + 3],
        'DCCCCCCCCCCCCCCC' => ['id' => 'DCCCCCCCCCCCCCCC', 'env' => 'enva', 'to' => 'Cy', 'text' => 'in flight', 'purpose' => '', 'state' => 'sending', 'rev' => 1, 'claimed' => time() - 20, 'updated' => time() - 20],
        'DDDDDDDDDDDDDDDD' => ['id' => 'DDDDDDDDDDDDDDDD', 'env' => 'enva', 'to' => 'Dee', 'text' => '', 'purpose' => '', 'state' => 'sent', 'sentTo' => 'Dee Peeters', 'sentAt' => time() - 100, 'updated' => time() - 100],
        'DEEEEEEEEEEEEEEE' => ['id' => 'DEEEEEEEEEEEEEEE', 'env' => 'enva', 'to' => 'Old', 'text' => '', 'purpose' => '', 'state' => 'failed', 'error' => 'x', 'updated' => time() - 15 * 86400],
    ]];
    file_put_contents($f, json_encode($old));
    $h['user']['wa_status']($own, []);  // gate K11a: the tray's call never touches drafts.json
    check(file_get_contents($f) === json_encode($old), 'wa_status leaves an older drafts.json alone');
    check(co_wa_drafts_pending($d) === 2, 'two drafts could still be sent (sending was handed out already)');
    $exp = $h['host']['wa_drafts_export']($rc, [])['items'];
    check(array_column($exp, 'id') === ['DAAAAAAAAAAAAAAA', 'DBBBBBBBBBBBBBBB'] && $exp[0]['text'] === 'secret' && $exp[0]['to'] === 'Anna'
        && $exp[1]['state'] === 'queued' && $exp[0]['env'] === 'enva', 'export: the open drafts with their message for the keeper');
    $r = $h['host']['wa_drafts_scrub']($rc, []);
    check($r['cleaned'] === -2 && $r['pending'] === 2 && file_get_contents($f) === json_encode($old), 'scrub refused while drafts are open');
    $r = $h['host']['wa_drafts_scrub']($rc, ['migrated' => ['DAAAAAAAAAAAAAAA']]);
    check($r['cleaned'] === -2 && $r['pending'] === 1, 'one not migrated: still refused');
    check($h['host']['wa_drafts_scrub']($rc, ['force' => 'yes'])['cleaned'] === -2, 'force must be true, not truthy');
    $r = $h['host']['wa_drafts_scrub']($rc, ['migrated' => ['DAAAAAAAAAAAAAAA', 'DBBBBBBBBBBBBBBB', 7]]);
    check($r['cleaned'] === 5 && $r['pending'] === 0, 'all open drafts migrated: the scrub runs');
    $raw = file_get_contents($f);
    foreach (['Anna', 'secret', 'Bob', 'queued text', 'in flight', 'Dee Peeters', 'sentTo', 'key', 'purpose', 'text', '"to"'] as $needle) {
        check(strpos($raw, $needle) === false, "no '$needle' left in drafts.json");
    }
    $s = json_decode($raw, true)['items'];
    check(array_keys($s) === ['DAAAAAAAAAAAAAAA', 'DBBBBBBBBBBBBBBB', 'DCCCCCCCCCCCCCCC', 'DDDDDDDDDDDDDDDD'], 'the old tombstone is dropped');
    check($s['DAAAAAAAAAAAAAAA']['state'] === 'discarded' && $s['DBBBBBBBBBBBBBBB']['state'] === 'discarded', 'open and queued can no longer be sent');
    check($s['DCCCCCCCCCCCCCCC']['state'] === 'unknown' && $s['DDDDDDDDDDDDDDDD']['state'] === 'sent', 'in flight is unknown, sent stays sent');
    foreach ($s as $row) check(array_keys($row) === ['id', 'env', 'state', 'updated'], 'only id/env/state/updated');
    check(co_wa_drafts_scrub($d) === 0 && $h['host']['wa_drafts_scrub']($rc, [])['cleaned'] === 0, 'idempotent');
    check(glob("$d/*.tmp") === [], 'no temporary files');

    // a failed write keeps the file; an unreadable file is never overwritten
    file_put_contents($f, json_encode($old));
    $GLOBALS['co_wa_draft_writer'] = static fn(string $file, string $json): bool => false;
    check(co_wa_drafts_scrub($d, true) === -1 && file_get_contents($f) === json_encode($old), 'failed write: file as it was, reported');
    unset($GLOBALS['co_wa_draft_writer']);
    check($h['host']['wa_drafts_scrub']($rc, ['force' => true])['cleaned'] === 5, 'host op cleans the 4 live rows and drops the old tombstone');
    $done = ['items' => ['DDDDDDDDDDDDDDDD' => $old['items']['DDDDDDDDDDDDDDDD']]];
    file_put_contents($f, json_encode($done));
    check($h['host']['wa_drafts_scrub']($rc, [])['cleaned'] === 1, 'nothing open: scrub runs without force');
    file_put_contents($f, '{broken');
    check(co_wa_drafts_scrub($d, true) === -1 && file_get_contents($f) === '{broken', 'unreadable file left for repair');
    check(co_wa_drafts_scrub($d) === -1 && co_wa_drafts_pending($d) === -1, 'unreadable: pending -1, file untouched');
    check(($h['host']['wa_drafts_export']($rc, [])['error'] ?? '') === 'unreadable', 'unreadable: export says so');
    unlink($f);
    check(co_wa_drafts_scrub($d) === 0, 'no file: nothing to do');
    echo "PHP checks: $checks passed\n";
} finally {
    exec('rm -rf ' . escapeshellarg($d));
}
