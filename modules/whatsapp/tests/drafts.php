<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// php tests/drafts.php  (from the module folder): draft ops of the WhatsApp message card, without a database or a service
declare(strict_types=1);
function co_db_id_ok(mixed $v): bool { return is_string($v) && preg_match('/^[A-Za-z0-9_-]{1,64}$/', $v) === 1; }
require __DIR__ . '/../server/whatsapp-lib.php';
require __DIR__ . '/../server/whatsapp-draft.php';
$d = sys_get_temp_dir() . '/wa-draft-test-' . bin2hex(random_bytes(5));
mkdir($d);
$checks = 0;
function check(bool $v, string $what): void { global $checks; if (!$v) throw new Exception("failed: $what"); $checks++; }
function fails(callable $f, string $msg, string $what): void
{
    try { $f(); } catch (InvalidArgumentException $e) { check($e->getMessage() === $msg, "$what ($msg, got {$e->getMessage()})"); return; }
    check(false, "$what: no error");
}
$owner = ['stateDir' => $d, 'myEnv' => 'enva', 'owner' => true];
$agent = $owner + ['actor' => 'agent', 'jobId' => 'JOB-1', 'jobTainted' => false];
$member = ['stateDir' => $d, 'myEnv' => 'envb', 'owner' => false];
try {
    // the agent files a draft: a card line with an opaque id, nothing is sent
    $r = co_wa_draft_create($agent, ['to' => 'Anna', 'text' => "Hello\nAnna", 'purpose' => 'ask for the key']);
    $id = $r['id'];
    check(preg_match('/^D[A-Z0-9]{15}$/', $id) === 1 && $r['card'] === "[[card whatsapp/draft id=$id]]", 'card line');
    check(co_wa_outbox($owner, [])['items'] === [], 'a draft is not sent');
    fails(fn() => co_wa_draft_create($member + ['actor' => 'agent'], ['to' => 'A', 'text' => 'x']), 'owner_only', 'a member never');
    fails(fn() => co_wa_draft_create($agent, ['to' => '', 'text' => 'x']), 'no_recipient', 'recipient needed');
    fails(fn() => co_wa_draft_create($agent, ['to' => 'A', 'text' => " \n"]), 'empty_text', 'text needed');
    // the person edits; rev moves only on a real change
    $v = co_wa_draft_get($owner, ['id' => $id]);
    check($v['text'] === "Hello\nAnna" && $v['rev'] === 1 && $v['state'] === 'draft', 'get');
    $v = co_wa_draft_save($owner, ['id' => $id, 'rev' => 1, 'to' => 'Anna', 'text' => "Hello\nAnna", 'purpose' => 'ask for the key']);
    check($v['rev'] === 1, 'same text keeps the revision');
    $v = co_wa_draft_save($owner, ['id' => $id, 'rev' => 1, 'to' => '+32470000000', 'text' => 'Hi Anna, do you have the key?', 'purpose' => 'key']);
    check($v['rev'] === 2 && $v['to'] === '+32470000000', 'edit');
    fails(fn() => co_wa_draft_save($owner, ['id' => $id, 'rev' => 1, 'to' => 'x', 'text' => 'y']), 'conflict', 'stale revision');
    fails(fn() => co_wa_draft_get($member, ['id' => $id]), 'owner_only', 'a member cannot read');
    fails(fn() => co_wa_draft_get(array_merge($owner, ['myEnv' => 'envc']), ['id' => $id]), 'not_found', 'another environment');
    // Send is the person's click only
    fails(fn() => co_wa_draft_send($agent, ['id' => $id, 'rev' => 2]), 'person_only', 'agent cannot send');
    fails(fn() => co_wa_draft_send($owner, ['id' => $id]), 'conflict', 'send names the revision');
    fails(fn() => co_wa_draft_send($owner, ['id' => $id, 'rev' => 1]), 'conflict', 'send of a stale revision');
    $v = co_wa_draft_send($owner, ['id' => $id, 'rev' => 2]);
    check($v['state'] === 'queued' && $v['undo'] > 0 && $v['undo'] <= CO_WA_UNDO_S, 'queued with a delay');
    check(co_wa_outbox($owner, [])['items'] === [], 'nothing leaves during the delay');
    fails(fn() => co_wa_draft_save($owner, ['id' => $id, 'to' => 'x', 'text' => 'y']), 'not_a_draft', 'no edit while queued');
    // Cancel inside the delay returns the draft
    $v = co_wa_draft_cancel($owner, ['id' => $id]);
    check($v['state'] === 'draft', 'cancelled');
    co_wa_draft_send($owner, ['id' => $id, 'rev' => 2]);
    // the delay is over: backdate it
    $f = "$d/drafts.json"; $s = json_decode(file_get_contents($f), true); $s['items'][$id]['sendAfter'] = time() - 1; file_put_contents($f, json_encode($s));
    fails(fn() => co_wa_draft_cancel($owner, ['id' => $id]), 'too_late', 'no cancel after the delay');
    $due = co_wa_outbox($owner, [])['items'];
    check(count($due) === 1 && $due[0]['id'] === $id && $due[0]['to'] === '+32470000000' && $due[0]['purpose'] === 'key', 'handed to the PC');
    check(co_wa_outbox($owner, [])['items'] === [], 'handed out once');
    check(co_wa_draft_get($owner, ['id' => $id])['state'] === 'sending', 'sending');
    co_wa_outbox_done($owner, ['id' => $id, 'result' => 'sent', 'to' => 'Anna Peeters']);
    $v = co_wa_draft_get($owner, ['id' => $id]);
    check($v['state'] === 'sent' && $v['sentAt'] > 0, 'sent');
    check($v['sentTo'] === 'Anna Peeters' && $v['text'] === '' && $v['purpose'] === '', 'the contact written to is kept, the text is not');
    fails(fn() => co_wa_outbox_done($owner, ['id' => $id, 'result' => 'sent']), 'not_sending', 'a report only for a claimed draft');
    fails(fn() => co_wa_outbox_done($owner, ['id' => $id, 'result' => 'maybe']), 'bad_result', 'result values');
    // an unanswered claim becomes unknown and is not offered again
    $r2 = co_wa_draft_create($agent, ['to' => 'Bob', 'text' => 'x']);
    co_wa_draft_send($owner, ['id' => $r2['id'], 'rev' => 1]);
    $s = json_decode(file_get_contents($f), true); $s['items'][$r2['id']]['sendAfter'] = time() - 1; file_put_contents($f, json_encode($s));
    check(count(co_wa_outbox($owner, [])['items']) === 1, 'second draft handed out');
    $s = json_decode(file_get_contents($f), true); $s['items'][$r2['id']]['claimed'] = time() - CO_WA_CLAIM_STALE_S - 5; file_put_contents($f, json_encode($s));
    $v = co_wa_draft_get($owner, ['id' => $r2['id']]);
    check($v['state'] === 'unknown' && $v['text'] === '', 'stale claim is unknown, text dropped');
    check(co_wa_outbox($owner, [])['items'] === [], 'unknown is never retried');
    // a draft the PC never took (service off) fails instead of leaving hours later
    $r4 = co_wa_draft_create($agent, ['to' => 'Eve', 'text' => 'late']);
    co_wa_draft_send($owner, ['id' => $r4['id'], 'rev' => 1]);
    $s = json_decode(file_get_contents($f), true); $s['items'][$r4['id']]['sendAfter'] = time() - CO_WA_QUEUE_STALE_S - 5; file_put_contents($f, json_encode($s));
    $v = co_wa_draft_get($owner, ['id' => $r4['id']]);
    check($v['state'] === 'failed' && $v['reason'] === 'service_offline' && co_wa_outbox($owner, [])['items'] === [], 'stale queue fails');
    // a chat that met an injection files no draft (its purpose would become the owner's standing note)
    fails(fn() => co_wa_draft_create(array_merge($agent, ['jobTainted' => true]), ['to' => 'Zed', 'text' => 'x', 'purpose' => 'can tell the address']), 'tainted_chat', 'tainted chat');
    // discard
    $r3 = co_wa_draft_create($agent, ['to' => 'Cy', 'text' => 'secret text']);
    $v = co_wa_draft_discard($owner, ['id' => $r3['id']]);
    check($v['state'] === 'discarded' && $v['text'] === '', 'discard drops the text');
    fails(fn() => co_wa_draft_get($owner, ['id' => 'x']), 'bad_id', 'bad id');
    // storage: a failed write is an error for the caller and a claim that was not stored is not handed out
    $before = file_get_contents($f);
    co_wa_draft_get($owner, ['id' => $r3['id']]);
    check(file_get_contents($f) === $before, 'a read does not rewrite the file');
    $r5 = co_wa_draft_create($agent, ['to' => 'Fay', 'text' => 'due']);
    co_wa_draft_send($owner, ['id' => $r5['id'], 'rev' => 1]);
    $s = json_decode(file_get_contents($f), true); $s['items'][$r5['id']]['sendAfter'] = time() - 1; file_put_contents($f, json_encode($s));
    $GLOBALS['co_wa_draft_writer'] = static fn(string $file, string $json): bool => false;
    $before = file_get_contents($f);
    fails(fn() => co_wa_outbox($owner, []), 'storage_failed', 'claim not stored: error, nothing handed out');
    fails(fn() => co_wa_draft_create($agent, ['to' => 'Gus', 'text' => 'x']), 'storage_failed', 'write failure is an error, not success');
    check(file_get_contents($f) === $before, 'failed writes leave the file as it was');
    unset($GLOBALS['co_wa_draft_writer']);
    $due = co_wa_outbox($owner, [])['items'];
    check(count($due) === 1 && $due[0]['id'] === $r5['id'], 'after the failure the draft is still queued and handed out once');
    check(co_wa_outbox($owner, [])['items'] === [], 'and not twice');
    check(glob("$d/*.tmp") === [], 'no temporary files left');
    // the PC could not even start sending (temporary file): the draft is the owner's again, with its text and the reason
    $r6 = co_wa_draft_create($agent, ['to' => 'Ivy', 'text' => 'keep me', 'purpose' => 'p']);
    co_wa_draft_send($owner, ['id' => $r6['id'], 'rev' => 1]);
    $s = json_decode(file_get_contents($f), true); $s['items'][$r6['id']]['sendAfter'] = time() - 1; file_put_contents($f, json_encode($s));
    check(count(co_wa_outbox($owner, [])['items']) === 1, 'claimed');
    co_wa_outbox_done($owner, ['id' => $r6['id'], 'result' => 'not_sent', 'error' => 'temp_file: disk full']);
    $v = co_wa_draft_get($owner, ['id' => $r6['id']]);
    check($v['state'] === 'draft' && $v['text'] === 'keep me' && $v['purpose'] === 'p' && $v['reason'] === 'temp_file: disk full', 'not_sent: back to a draft, text kept, reason shown');
    check(co_wa_outbox($owner, [])['items'] === [], 'and not handed out again without a new Send');
    co_wa_draft_send($owner, ['id' => $r6['id'], 'rev' => $v['rev']]);
    check(co_wa_draft_get($owner, ['id' => $r6['id']])['reason'] === '', 'a new Send clears the reason');
    co_wa_draft_cancel($owner, ['id' => $r6['id']]);
    co_wa_draft_discard($owner, ['id' => $r6['id']]);
    // a file that cannot be read is never overwritten
    $good = file_get_contents($f);
    file_put_contents($f, '{broken');
    fails(fn() => co_wa_draft_create($agent, ['to' => 'Hal', 'text' => 'x']), 'storage_failed', 'unreadable state');
    check(file_get_contents($f) === '{broken', 'unreadable state is kept for repair');
    file_put_contents($f, $good);
    // limit of open drafts
    for ($i = 0; $i < CO_WA_DRAFT_OPEN_MAX; $i++) { try { co_wa_draft_create($agent, ['to' => 'Dee', 'text' => "m$i"]); } catch (InvalidArgumentException $e) { break; } }
    fails(fn() => co_wa_draft_create($agent, ['to' => 'Dee', 'text' => 'one more']), 'too_many_drafts', 'open drafts limit');
    echo "ok $checks checks\n";
} finally {
    array_map('unlink', glob("$d/*") ?: []);
    @rmdir($d);
}
