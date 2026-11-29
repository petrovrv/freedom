<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// objaccess-lib.php (Freedom F16b-4, SPEC §3.4a п. 9a.7) against a throwaway MariaDB (never production): the request for
// access to a closed object (levels, one answer for "no such address" and level 0, the card, one pending request, a No and
// the week before the next one, the daily limit, the decision by a subject who can manage the sharing, the revision of the
// card), and the change list of a former reader when a share is taken away (share_set / share_delete_target touch the links).
// Driver: python co-agent/tests/actions-test.py --test objstore-access-test.php
declare(strict_types=1);
require __DIR__ . '/../web/agent/db-lib.php';
require __DIR__ . '/../web/agent/share-lib.php';
require __DIR__ . '/../web/agent/objstore-lib.php';
require __DIR__ . '/../web/agent/objaccess-lib.php';

$db = co_db();
$fail = 0;
$ok = static function (string $name, bool $cond) use (&$fail): void {
    if (!$cond) $fail++;
    echo ($cond ? 'ok   ' : 'FAIL ') . $name . "\n";
};
$raises = static function (callable $f, string $cls): bool {
    try { $f(); return false; } catch (Throwable $e) { return $e instanceof $cls; }
};
$q = static fn(string $sql, array $p = []): array => co_obj_q($db, $sql, $p);

// owner, sam and alex are the household of the driver; zed is not a member
$owner = ['myEnv' => 'owner', 'admin' => true, 'email' => 'owner@example.org'];
$sam = ['myEnv' => 'sam', 'admin' => false, 'email' => 'sam@example.org'];
$alex = ['myEnv' => 'alex', 'admin' => false, 'email' => 'alex@example.org'];
$zed = ['myEnv' => 'zed', 'admin' => false];

$q("INSERT INTO projects (project_id, env, title, data, sha, synced_utc) VALUES
    ('P-own', 'owner', 'Mine', '{}', 'x', UTC_TIMESTAMP(3)), ('P-sam', 'sam', 'Sams', '{}', 'x', UTC_TIMESTAMP(3))");
$chat = static function (string $id, string $p, string $t) use ($q): string {
    $q("INSERT INTO chats (chat_id, project_id, title, created_utc, data, sha, synced_utc) VALUES (?, ?, ?, '2026-11-20 10:00:00', '{}', 'x', UTC_TIMESTAMP(3))", [$id, $p, $t]);
    $q("INSERT INTO events (event_id, chat_id, seq, type, data, sha, synced_utc) VALUES (?, ?, 1, 'user_message', '{}', 'x', UTC_TIMESTAMP(3))", ["E-$id", $id]);
    return co_obj_chat_addr($p === 'P-sam' ? 'sam' : 'owner', $id);
};
$req = static fn(array $acc, string $addr, string $note = '') => co_objaccess_request($db, $acc, ['addr' => $addr, 'note' => $note]);
$decide = static fn(array $acc, string $id, string $d, string $etag = '', string $role = 'viewer', bool $dismiss = false) => co_objaccess_decide($db, $acc, ['id' => $id, 'decision' => $d, 'role' => $role, 'etag' => $etag] + ($dismiss ? ['dismiss' => true] : []));
$card = static function (string $env, string $id) use ($db): ?array {
    foreach (co_objaccess_inbox($db, $env, false) as $c) if ($c['objaccess']['requestId'] === $id) return $c['objaccess'];
    return null;
};
$records = static fn(): array => co_objaccess_read($db);

$mri = $chat('CHAT-MRI', 'P-own', 'MRI results');
$tax = $chat('CHAT-TAX', 'P-own', 'Tax papers');
$notes = $chat('CHAT-NOTES', 'P-sam', 'Sam notes');
$plan = $chat('CHAT-PLAN', 'P-own', 'Trip plan');
// sam's own link to a chat of the owner needs full access to both ends: the owner's share, then taken back (the lawful path)
share_set($db, 'chat', 'CHAT-PLAN', 'sam', 'viewer', 'test');
co_obj_link_put($db, $sam, ['from' => $notes, 'to' => $plan, 'type' => 'related']);
share_delete_target($db, 'chat', 'CHAT-PLAN');

// 1. who may ask: level 2 and above on a live closed object; everything else is the one not_found
$ok('level 0 (no path, no raise): not_found', $raises(fn() => $req($sam, $mri), CoObjNotFound::class));
$ok('a missing address: the same not_found', $raises(fn() => $req($sam, co_obj_chat_addr('owner', 'CHAT-NONE')), CoObjNotFound::class));
$ok('an address of another keeper (mail): the same not_found', $raises(fn() => $req($sam, 'aiwb://sam/concierge-mail/thread/abc.123'), CoObjNotFound::class));
$ok('a bad address: the same not_found', $raises(fn() => $req($sam, 'not an address'), CoObjNotFound::class));
$ok('level 1 (plate by sam\'s own link): not_found, nothing more than obj_get says', co_obj_get($db, $sam, $plan)['level'] === 1
    && $raises(fn() => $req($sam, $plan), CoObjNotFound::class));
$ok('zed (not a member) even raised for everyone: not_found', (static function () use ($db, $owner, $mri, $req, $zed, $raises): bool {
    co_obj_set_level($db, $owner, $mri, '*', 2);
    $r = $raises(fn() => $req($zed, $mri), CoObjNotFound::class);
    co_obj_set_level($db, $owner, $mri, '*', 0);
    return $r;
})());
$ok('the owner of the installation is no reader of a member\'s chat: not_found', $raises(fn() => $req($owner, $notes), CoObjNotFound::class));
co_obj_set_level($db, $owner, $mri, 'sam', 2);
co_obj_set_secret($db, $owner, $mri, true);
$ok('secret beats the raise: not_found', $raises(fn() => $req($sam, $mri), CoObjNotFound::class));
co_obj_set_secret($db, $owner, $mri, false);
$ok('a message of the chat: not_found', $raises(fn() => $req($sam, $mri . '/msg/1'), CoObjNotFound::class));
$ok('no request was written by any refusal', $records() === []);

// 2. a request from level 2: a card for the owner, one pending request
$r1 = $req($sam, $mri, "  Please,\n\n\x07 let me <b>read</b> it " . str_repeat('x', 400));
$ok('level 2: pending, with an id and an expiry a week ahead', $r1['ok'] === true && $r1['status'] === 'pending' && preg_match('/^[0-9a-f]{16}$/', $r1['requestId'])
    && abs(strtotime($r1['expiresUtc']) - (time() + 7 * 86400)) < 5);
$id1 = $r1['requestId'];
$c = $card('owner', $id1);
$ok('the owner\'s card: who, what, a note of at most 300 characters as one line of plain text', $c !== null && $c['requester'] === ['env' => 'sam', 'name' => 'Сэм']
    && $c['fn'] === 'MRI results' && $c['kind'] === 'chat' && $c['addr'] === $mri && mb_strlen($c['note']) <= 300 && str_starts_with($c['note'], 'Please, let me <b>read</b> it xxx')
    && !str_contains($c['note'], "\n") && !str_contains($c['note'], "\x07"));
$ok('the card offers the weakest role first and the owner can manage', $c['roles'] === ['viewer', 'editor'] && $c['role'] === 'viewer' && $c['canManage'] === true && $c['stale'] === false);
$ok('nobody else sees the card (sam, alex)', $card('sam', $id1) === null && $card('alex', $id1) === null);
$again = $req($sam, $mri, 'second try');
$ok('the same request again: the same pending one, no second card', $again['status'] === 'pending' && $again['requestId'] === $id1
    && count($records()) === 1 && count(co_objaccess_inbox($db, 'owner', false)) === 1);
$ok('status of the asker: pending', co_objaccess_status($db, $sam, ['addr' => $mri])['status'] === 'pending'
    && co_objaccess_status($db, $sam, ['addr' => $mri])['requestId'] === $id1);
$ok('status of others and of any address: none, one answer', co_objaccess_status($db, $alex, ['addr' => $mri]) === ['status' => 'none']
    && co_objaccess_status($db, $sam, ['addr' => co_obj_chat_addr('owner', 'CHAT-NONE')]) === ['status' => 'none']
    && co_objaccess_status($db, $sam, ['addr' => 'junk']) === ['status' => 'none']);

// 3. a No is remembered; the next request comes after a week
$ok('only the addressee decides (alex, sam: not_found)', $decide($alex, $id1, 'decline')['error'] === 'not_found' && $decide($sam, $id1, 'decline')['error'] === 'not_found');
$ok('No', $decide($owner, $id1, 'decline') === ['ok' => true, 'status' => 'declined']);
$ok('the card is gone and a second decision is refused', $card('owner', $id1) === null && $decide($owner, $id1, 'decline')['error'] === 'already_decided');
$st = co_objaccess_status($db, $sam, ['addr' => $mri]);
$ok('status: declined with the date of the retry (a week after the No)', $st['status'] === 'declined' && abs(strtotime($st['retryAfterUtc']) - (time() + 7 * 86400)) < 5);
$r = $req($sam, $mri, 'again');
$ok('a new request before that: declined with the date, no card', $r['ok'] === false && $r['error'] === 'declined' && $r['retryAfterUtc'] === $st['retryAfterUtc']
    && co_objaccess_inbox($db, 'owner', false) === []);
$ok('the No is not a share: sam still sees the door only', co_obj_get($db, $sam, $mri)['level'] === 2);
// the week passes
co_objaccess_locked($db, static function (array &$list): void { foreach ($list as &$x) { $x['decided'] -= 8 * 86400; $x['created'] -= 8 * 86400; } });
$ok('after the week sam may ask again', $req($sam, $mri, 'again')['status'] === 'pending');
$id2 = $records()[count($records()) - 1]['id'];
$ok('a request for another object is not held back by the No of this one', (static function () use ($db, $owner, $tax, $req, $sam): bool {
    co_obj_set_level($db, $owner, $tax, 'sam', 3);
    return $req($sam, $tax)['status'] === 'pending';
})());

// 4. the decision Yes: a subject who can manage, the card of the revision, one transaction with the share
$c = $card('owner', $id2);
$ok('Yes with a stale etag is refused', $decide($owner, $id2, 'grant', 'deadbeef')['error'] === 'changed' && co_obj_get($db, $sam, $mri)['level'] === 2);
$ok('Yes with a role of nonsense is refused', $decide($owner, $id2, 'grant', $c['etag'], 'owner')['error'] === 'bad_role');
$ok('a custodian who cannot manage the sharing (any more) loses the card to the owner of the object', (static function () use ($db, $id2, $decide, $owner, $card): bool {
    $addr = '';
    co_objaccess_locked($db, static function (array &$list) use ($id2, &$addr): void { foreach ($list as &$x) if ($x['id'] === $id2) { $x['to'] = 'alex'; $addr = $x; } });
    $a = ['myEnv' => 'alex', 'admin' => false, 'email' => 'alex@example.org'];
    $res = $decide($a, $id2, 'grant', co_objaccess_etag($id2, $addr['addr'], $addr['reqEnv'], 'alex', $addr['rev']));
    $seen = co_objaccess_inbox($db, 'alex', false) === [] && $card('owner', $id2) !== null && $card('owner', $id2)['canManage'] === true;
    // the owner decides it (etag of the stored addressee), here a Yes is left for later: only the shape is checked
    co_objaccess_locked($db, static function (array &$list) use ($id2): void { foreach ($list as &$x) if ($x['id'] === $id2) $x['to'] = 'owner'; });
    $flagged = array_values(array_filter(co_objaccess_read($db), static fn(array $x): bool => $x['id'] === $id2))[0]['ownerPushed'] ?? false;
    return $res === ['ok' => false, 'error' => 'not_found'] && $seen && $flagged === true; // the owner was pushed once (the mark is kept)
})());
$rev0 = co_objaccess_rev($db, co_obj_resolve($db, $mri));
co_obj_set_level($db, $owner, $mri, 'sam', 3); // the object's revision moves
$ok('the card of an older revision is stale and Yes is refused', $card('owner', $id2)['stale'] === true && $decide($owner, $id2, 'grant', $c['etag'])['error'] === 'changed'
    && co_objaccess_rev($db, co_obj_resolve($db, $mri)) !== $rev0 && co_obj_get($db, $sam, $mri)['level'] === 3);
// sam asks again: the stale card is closed as 'changed' (not a decline) and a new card of the new revision follows
$oldId = $id2;
$again = $req($sam, $mri, 'asking again');
$id2 = $again['requestId'];
$oldRec = array_values(array_filter($records(), static fn(array $x): bool => $x['id'] === $oldId))[0];
$ok('a request on a stale card: the old one is closed as changed, a new card is made', $again['status'] === 'pending' && $id2 !== $oldId && $oldRec['state'] === 'changed'
    && co_objaccess_status($db, $sam, ['addr' => $mri])['requestId'] === $id2);
$c = $card('owner', $id2);
$ok('the owner sees only the new card, and it follows the new revision', $c['stale'] === false && $card('owner', $oldId) === null
    && $decide($owner, $oldId, 'grant', 'x')['error'] === 'changed');
$cur0 = co_obj_changes($db, $sam, null, 0)['cursor'];
$g = $decide($owner, $id2, 'grant', $c['etag'], 'viewer');
$ok('Yes: granted as viewer', $g === ['ok' => true, 'status' => 'granted', 'role' => 'viewer'] && share_role_for($db, 'chat', 'CHAT-MRI', 'sam') === 'viewer'
    && co_obj_get($db, $sam, $mri)['level'] === 4);
$ok('the share records who decided, the card is gone, a second Yes is refused', $q("SELECT added_by FROM shares WHERE kind = 'chat' AND target_id = 'CHAT-MRI' AND env = 'sam'")[0]['added_by'] === 'owner@example.org'
    && $card('owner', $id2) === null && $decide($owner, $id2, 'grant', $c['etag'])['error'] === 'already_decided');
$ok('status: granted; a request now is "granted" without a new card', co_objaccess_status($db, $sam, ['addr' => $mri])['status'] === 'granted'
    && $req($sam, $mri) === ['ok' => true, 'status' => 'granted']);
// the share is taken away again: the request may be made anew (level 3 is still raised)
share_set($db, 'chat', 'CHAT-MRI', 'sam', null, 'test');
$ok('share taken away: no stale "granted"', co_objaccess_status($db, $sam, ['addr' => $mri]) === ['status' => 'none'] && co_obj_get($db, $sam, $mri)['level'] === 3);
$ok('the objects lock is free after the decision (the re-entrant take in share_write gave back its own hold)', (int)$q("SELECT IS_FREE_LOCK(CONCAT(DATABASE(), '.co_obj_seq')) AS f")[0]['f'] === 1);
// a No on a stale card is a dismissal, not a refusal: no week of waiting for sam
$again = $req($sam, $mri, 'once more');
co_obj_set_level($db, $owner, $mri, 'sam', 2); // the revision moves
$cs = $card('owner', $again['requestId']);
$dis = $decide($owner, $again['requestId'], 'decline', $cs['etag'], 'viewer', true);
$ok('Dismiss (dismiss:true) on a stale card: dismissed, no decline recorded', $cs['stale'] === true && $dis === ['ok' => true, 'status' => 'dismissed']
    && co_objaccess_status($db, $sam, ['addr' => $mri]) === ['status' => 'none']);
$fresh = $req($sam, $mri, 'and again');
$ok('after the dismissal sam may ask at once', $fresh['status'] === 'pending' && $fresh['requestId'] !== $again['requestId']);
co_obj_set_level($db, $owner, $mri, 'sam', 3); // the revision moves: the card is stale again
$ok('a plain No on a stale card is a decline (7 days), not a dismissal', $decide($owner, $fresh['requestId'], 'decline') === ['ok' => true, 'status' => 'declined']
    && co_objaccess_status($db, $sam, ['addr' => $mri])['status'] === 'declined');
co_objaccess_locked($db, static function (array &$list): void { foreach ($list as &$x) if (($x['state'] ?? '') === 'declined') $x['state'] = 'expired'; });
co_obj_set_level($db, $owner, $mri, 'sam', 3);
// the list is cut by age only: 600 pending cards and a fresh decline all stay
$big = [];
for ($i = 0; $i < 600; $i++) $big[] = ['id' => sprintf('%016x', $i), 'state' => 'pending', 'created' => time(), 'expires' => time() + 3600];
$big[] = ['id' => 'ffffffffffffffff', 'state' => 'declined', 'created' => time() - 86400, 'decided' => time() - 86400];
$big[] = ['id' => 'eeeeeeeeeeeeeeee', 'state' => 'granted', 'created' => time() - 20 * 86400, 'decided' => time() - 20 * 86400];
$ok('the list keeps all pending and the recent decline, drops the old resolved one', count(co_objaccess_tidy($big)) === 601);
// share_write in the caller's open transaction: without the objects lock held by the caller it is refused (LogicException)
$db->begin_transaction();
$refused = $raises(fn() => share_set($db, 'chat', 'CHAT-MRI', 'sam', 'viewer', 'test'), LogicException::class);
$db->rollback();
$ok('share_set inside a caller transaction without the lock: LogicException, lock not taken', $refused
    && (int)$q("SELECT IS_FREE_LOCK(CONCAT(DATABASE(), '.co_obj_seq')) AS f")[0]['f'] === 1);
co_obj_write($db, static function () use ($db): void { share_set($db, 'chat', 'CHAT-MRI', 'sam', 'viewer', 'test'); });
$ok('share_set under the caller own lock works and the lock is free afterwards', (int)$q("SELECT IS_FREE_LOCK(CONCAT(DATABASE(), '.co_obj_seq')) AS f")[0]['f'] === 1);
share_set($db, 'chat', 'CHAT-MRI', 'sam', null, 'test');

// 5. the project: a request for a project, the share of a project, the custodian link
$pm = co_obj_project_addr('owner', 'P-own');
$ok('project: level 0 for sam, not_found', $raises(fn() => $req($sam, $pm), CoObjNotFound::class));
co_obj_set_level($db, $owner, $pm, 'sam', 2);
$rp = $req($sam, $pm, 'the whole folder');
$cp = $card('owner', $rp['requestId']);
$ok('project: a card of kind project', $rp['status'] === 'pending' && $cp['kind'] === 'project' && $cp['fn'] === 'Mine');
$ok('project: Yes with editor', $decide($owner, $rp['requestId'], 'grant', $cp['etag'], 'editor')['role'] === 'editor' && share_role_for($db, 'project', 'P-own', 'sam') === 'editor');
share_set($db, 'project', 'P-own', 'sam', null, 'test');

// 6. a stone has no custodian of its copy: a clear refusal for level 2+, not_found below
$st1 = $chat('CHAT-GONE', 'P-own', 'Old chat');
co_obj_set_level($db, $owner, $st1, 'sam', 2);
co_obj_write($db, static function () use ($db): void {
    co_obj_tombstone_chat($db, 'CHAT-GONE', 'plate', 'person:owner');
    co_obj_q($db, 'DELETE FROM events WHERE chat_id = ?', ['CHAT-GONE']);
    co_obj_q($db, 'DELETE FROM chats WHERE chat_id = ?', ['CHAT-GONE']);
});
$ok('a stone at level 2: no_copy_holder, no request written', $req($sam, $st1) === ['ok' => false, 'error' => 'no_copy_holder'] && count(array_filter($records(), static fn(array $x): bool => $x['addr'] === $st1)) === 0);
$ok('a stone at level 0 (alex): not_found', $raises(fn() => $req($alex, $st1), CoObjNotFound::class));

// 7. the custodian link moves the card to another member who can manage the sharing; one who cannot manage is passed by
$sc = $chat('CHAT-SAMC', 'P-sam', 'Sam chat');
$alexchat = $chat('CHAT-ALEX', 'P-own', 'Alex chat');
co_obj_set_level($db, $sam, $sc, 'alex', 2);
$ok('custodian: the owner of the object by default', $req($alex, $sc)['status'] === 'pending' && $records()[count($records()) - 1]['to'] === 'sam');

// 8. the daily limit of an environment
co_objaccess_locked($db, static function (array &$list): void { $list = []; });
$many = [];
for ($i = 1; $i <= 22; $i++) $many[] = $chat("CHAT-M$i", 'P-own', "M $i");
$lim = 0;
foreach ($many as $a) {
    co_obj_set_level($db, $owner, $a, 'sam', 2);
    $r = $req($sam, $a);
    if (($r['error'] ?? '') === 'rate_limited') { $lim++; continue; }
}
$ok('at most 20 requests of an environment in 24 hours', count(array_filter($records(), static fn(array $x): bool => $x['reqEnv'] === 'sam')) === 20 && $lim === 2);
$ok('the limit is the environment\'s own (alex may still ask)', (static function () use ($db, $owner, $many, $req, $alex): bool {
    co_obj_set_level($db, $owner, $many[0], 'alex', 2);
    return $req($alex, $many[0])['status'] === 'pending';
})());

// 9. the change list of a former reader when a share is taken away (the bug of the F16b-3 scratch report)
co_objaccess_locked($db, static function (array &$list): void { $list = []; });
$ra = $chat('CHAT-RA', 'P-own', 'Shared notes');
$rn = $chat('CHAT-RN', 'P-sam', 'Sam link source');
share_set($db, 'chat', 'CHAT-RA', 'sam', 'viewer', 'test');
$lk = co_obj_link_put($db, $sam, ['from' => $rn, 'to' => $ra, 'type' => 'related']);
$cur = co_obj_changes($db, $sam, null, 0)['cursor'];
$vis = static function (array $items, string $id): ?array { foreach ($items as $it) if (isset($it['link']) && $it['link']['id'] === $id) return $it['link']; return null; };
$ok('the reader sees the link while the share stands', count(co_obj_links($db, $sam, $rn)['links']) === 1);
share_set($db, 'chat', 'CHAT-RA', 'sam', null, 'test');
$ch = co_obj_changes($db, $sam, null, $cur);
$l = $vis($ch['items'], $lk['link']['id']);
$ok('share taken away: the list of the former reader brings his own link again (the other end is a closed door now)', $l !== null && ($l['deleted'] ?? true) === false
    && co_obj_links($db, $sam, $rn)['links'][0]['other']['status'] === 'closed');
$ok('and the cursor moves past it', $ch['cursor'] > $cur && co_obj_changes($db, $sam, null, $ch['cursor'])['items'] === []);
$cur = $ch['cursor'];
share_set($db, 'chat', 'CHAT-RA', 'sam', 'viewer', 'test');
$l = $vis(co_obj_changes($db, $sam, null, $cur)['items'], $lk['link']['id']);
$ok('share given again: the link comes back, the other end open', $l !== null && ($l['deleted'] ?? true) === false && $l['to'] === $ra
    && co_obj_links($db, $sam, $rn)['links'][0]['other']['status'] === 'live');
$cur = co_obj_changes($db, $sam, null, $cur)['cursor'];
share_set($db, 'chat', 'CHAT-RA', 'sam', 'editor', 'test');
$ok('role changed: the link is touched too', $vis(co_obj_changes($db, $sam, null, $cur)['items'], $lk['link']['id']) !== null);
$cur = co_obj_changes($db, $sam, null, $cur)['cursor'];
share_delete_target($db, 'chat', 'CHAT-RA');
$ok('share_delete_target: the same as taking the share away', $vis(co_obj_changes($db, $sam, null, $cur)['items'], $lk['link']['id']) !== null
    && co_obj_links($db, $sam, $rn)['links'][0]['other']['status'] === 'closed');
// a project share: sam's link between two chats of the project, both lost with the share -> a bare deletion (hidden)
$q("INSERT INTO projects (project_id, env, title, data, sha, synced_utc) VALUES ('P-two', 'owner', 'Two', '{}', 'x', UTC_TIMESTAMP(3))");
$pc = $chat('CHAT-PC', 'P-two', 'In the project');
$pd = $chat('CHAT-PD', 'P-two', 'In the project too');
share_set($db, 'project', 'P-two', 'sam', 'editor', 'test');
$lk2 = co_obj_link_put($db, $sam, ['from' => $pc, 'to' => $pd, 'type' => 'related']);
$cur = co_obj_changes($db, $sam, null, 0)['cursor'];
share_set($db, 'project', 'P-two', 'sam', null, 'test');
$l = $vis(co_obj_changes($db, $sam, null, $cur)['items'], $lk2['link']['id']);
$ok('project share taken away: the link between two of its chats comes as hidden (a bare deletion)', $l !== null && ($l['deleted'] ?? false) === true && !isset($l['from']));
$ok('share_set inside the transaction of the caller is written and rolled back with it', (static function () use ($db): bool {
    try {
        co_obj_write($db, static function () use ($db): void { share_set($db, 'chat', 'CHAT-RA', 'alex', 'viewer', 'test'); throw new RuntimeException('undo'); });
    } catch (RuntimeException) {
    }
    return share_role_for($db, 'chat', 'CHAT-RA', 'alex') === null;
})());

// the ops are user ops of the core: in $coreOps and the user-op match, and nowhere in db.php before the core list (that is
// where the host-key ops of agents are handled) - an agent has none of them
$dbsrc = (string)file_get_contents(__DIR__ . '/../web/agent/db.php');
$core = strpos($dbsrc, '$coreOps = [');
$ok('obj_access_* are core user ops (coreOps, the obj_ match) and in no host-key op', $core !== false && !str_contains(substr($dbsrc, 0, $core), 'obj_access')
    && substr_count($dbsrc, "'obj_access_request'") === 2 && substr_count($dbsrc, "'obj_access_status'") === 2 && substr_count($dbsrc, "'obj_access_decide'") === 2);

echo $fail === 0 ? "ALL OK\n" : "FAILED: $fail\n";
exit($fail === 0 ? 0 : 1);
