<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// objaccess-lib.php (Freedom F16b-4, SPEC §3.4a п. 9a.7): a request for access to a closed object. A person who sees the
// links of a chat or project (level 2-3: the owner raised it for them) but may not open it asks its custodian for a share;
// the custodian gets a Yes / No card in "Waiting for you" (with a push), chooses the role and decides. No new table: the
// requests of the installation are one JSON list in kv (scope 'objaccess', name 'requests'), changed under a row lock like
// the app requests of F14b (apps-lib.php). The decision "Yes" is share_set for the asker in the same transaction as the
// mark of the request. Only a person asks: the ops are user ops (db.php), an agent's host key never reaches them.
// Level 0, level 1 and a missing address get the one not_found of obj_get (nothing about the reason).
declare(strict_types=1);
require_once __DIR__ . '/objstore-lib.php';

const CO_OBJACCESS_TTL_DAYS = 7;       // a card waits this long for the custodian (the SPEC names no time; a week fits a holiday)
const CO_OBJACCESS_RETRY_DAYS = 7;     // after a No the same environment may ask for the same object again after this long
const CO_OBJACCESS_DAILY_MAX = 20;     // requests one environment may file in 24 hours (any objects)
const CO_OBJACCESS_NOTE_MAX = 300;
const CO_OBJACCESS_ROLES = ['viewer', 'editor'];

/** The asker's note as plain one-line text, at most 300 characters (untrusted: shown as text, never as markup). */
function co_objaccess_note(mixed $s): string
{
    $t = is_string($s) ? $s : '';
    $t = (string)preg_replace('/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]+/u', ' ', $t);
    $t = trim((string)preg_replace('/\s+/u', ' ', $t));
    return mb_strlen($t) > CO_OBJACCESS_NOTE_MAX ? rtrim(mb_substr($t, 0, CO_OBJACCESS_NOTE_MAX - 1)) . '…' : $t;
}

/**
 * Pending records past their time read as expired; resolved ones (declined, granted, expired, changed) older than the
 * retry window are dropped. Nothing else is cut: pending cards and declines of the last week stay whatever the count
 * (the daily limit per environment bounds the list).
 */
function co_objaccess_tidy(array $list): array
{
    $now = time();
    $out = [];
    foreach ($list as $q) {
        if (!is_array($q) || !is_string($q['id'] ?? null)) continue;
        if (($q['state'] ?? '') === 'pending' && (int)($q['expires'] ?? 0) <= $now) $q['state'] = 'expired';
        if (($q['state'] ?? '') !== 'pending' && (int)($q['decided'] ?? $q['expires'] ?? 0) + (CO_OBJACCESS_RETRY_DAYS + 1) * 86400 < $now) continue;
        $out[] = $q;
    }
    return $out;
}

/** Reads and changes the list under a row lock (one transaction; inside the caller's open one the caller commits). */
function co_objaccess_locked(mysqli $db, callable $f): mixed
{
    $outer = (int)(co_obj_q($db, 'SELECT @@in_transaction AS t')[0]['t'] ?? 0) === 1;
    if (!$outer) $db->begin_transaction();
    try {
        co_obj_q($db, "INSERT IGNORE INTO kv (scope, name, data, sha, updated_utc) VALUES ('objaccess', 'requests', '[]', '', UTC_TIMESTAMP(3))");
        $row = co_obj_q($db, "SELECT data FROM kv WHERE scope = 'objaccess' AND name = 'requests' FOR UPDATE")[0] ?? null;
        $list = $row ? json_decode((string)$row['data'], true) : null;
        $list = co_objaccess_tidy(is_array($list) && array_is_list($list) ? $list : []);
        $out = $f($list);
        $data = co_db_json(co_objaccess_tidy($list));
        co_obj_q($db, "UPDATE kv SET data = ?, sha = ?, updated_utc = UTC_TIMESTAMP(3) WHERE scope = 'objaccess' AND name = 'requests'", [$data, hash('sha256', $data)]);
        if (!$outer) $db->commit();
        return $out;
    } catch (Throwable $e) {
        if (!$outer) $db->rollback();
        throw $e;
    }
}

/** The list without a lock (expired ones marked). */
function co_objaccess_read(mysqli $db): array
{
    $row = co_obj_q($db, "SELECT data FROM kv WHERE scope = 'objaccess' AND name = 'requests'")[0] ?? null;
    $list = $row ? json_decode((string)$row['data'], true) : null;
    return co_objaccess_tidy(is_array($list) && array_is_list($list) ? $list : []);
}

/**
 * The revision of what a card is about: the object's own row (rev moves with "secret", a raise, a stone) and the row of
 * its project (a chat's folder), and the project a chat sits in. A card made for another revision is no longer valid.
 */
function co_objaccess_rev(mysqli $db, array $r): string
{
    $row = co_obj_row($db, $r['base']);
    $prow = $r['kind'] === 'chat' && (string)($r['projectId'] ?? '') !== '' ? co_obj_row($db, co_obj_project_addr($r['env'], (string)$r['projectId'])) : null;
    return ($row ? (int)$row['rev'] . $row['state'] : '0') . '/' . ($prow ? (int)$prow['rev'] . $prow['state'] : '0') . '/' . (string)($r['projectId'] ?? '');
}

/** A card whose object is gone, a stone, or of another revision than the one the card was made for: 'Yes' would answer changed. */
function co_objaccess_stale(mysqli $db, array $q, ?array $r): bool
{
    return $r === null || !$r['live'] || !in_array($r['kind'], ['chat', 'project'], true) || co_obj_is_stone($db, $r)
        || co_objaccess_rev($db, $r) !== (string)$q['rev'];
}

/** What the person who decides sees is what is granted: the object, the asker, the addressee and the revision. */
function co_objaccess_etag(string $id, string $addr, string $reqEnv, string $to, string $rev): string
{
    return substr(hash('sha256', co_db_json([$id, $addr, $reqEnv, $to, $rev])), 0, 24);
}

/** The share kind and id of a resolved chat or project. */
function co_objaccess_share_target(array $r): array
{
    return $r['kind'] === 'project' ? ['project', (string)$r['projectId']] : ['chat', (string)$r['chatId']];
}

/** May this environment's person change the sharing of the object (what share_set of db.php asks: manage on its project)? */
function co_objaccess_can_manage(mysqli $db, string $env, bool $admin, array $r): bool
{
    $pid = $r['kind'] === 'project' ? (string)$r['projectId'] : (string)(share_chat_project($db, (string)$r['chatId']) ?? '');
    return $pid !== '' && share_can(share_project_role($db, $env, $admin, $pid), 'manage');
}

/**
 * Whom to ask (SPEC §3.4a п. 9a.4, 9a.7): the environment of the object; a confirmed live `custodian` link set by that
 * environment to an object of another current member's environment moves the card to that member, but only while they can
 * manage the sharing of the object (the link is only an address: it gives no power).
 */
function co_objaccess_custodian(mysqli $db, array $r): string
{
    $owner = (string)$r['env'];
    $ls = co_obj_q($db, "SELECT to_addr FROM links WHERE from_hash = ? AND env = ? AND type = 'custodian' AND deleted = 0 AND state = 'confirmed'
        AND by_who = ? ORDER BY change_seq DESC LIMIT 5", [$r['hash'], $owner, 'person:' . $owner]);
    foreach ($ls as $l) {
        try {
            $target = co_obj_parse((string)$l['to_addr']);
            if (isset($target['installation'])) continue;
            $env = (string)$target['env'];
        } catch (InvalidArgumentException) {
            continue;
        }
        if ($env !== $owner && co_obj_member($db, $env) && co_objaccess_can_manage($db, $env, false, $r)) return $env;
    }
    return $owner;
}

/**
 * Who may decide the card now: the addressee of the card, but if that custodian can no longer manage the sharing of the
 * object, the environment of the object (its owner) takes the card over.
 */
function co_objaccess_addressee(mysqli $db, array $q, ?array $r): string
{
    $to = (string)$q['to'];
    if ($r === null || $to === (string)$r['env'] || co_objaccess_can_manage($db, $to, false, $r)) return $to;
    return (string)$r['env'];
}

function co_objaccess_member_name(mysqli $db, string $env): string
{
    $n = trim((string)(co_obj_q($db, 'SELECT name FROM members WHERE env = ?', [$env])[0]['name'] ?? ''));
    return $n !== '' ? mb_substr($n, 0, 60) : $env;
}

/** Push to the devices of the custodian's environment (no quiet hours: the card waits a week). */
function co_objaccess_push(string $env, string $id, string $who, string $fn): void
{
    if (!function_exists('co_push_broadcast')) return;
    try {
        co_push_broadcast(
            static fn($sub): bool => is_array($sub) && ($sub['env'] ?? '') === $env,
            ['title' => 'Access request', 'body' => mb_substr($who . ' asks for access to ' . $fn, 0, 160),
                'url' => '/e/' . rawurlencode($env) . '/inbox#oba-' . $id, 'tag' => 'oba-' . $id],
            'oba-' . $id
        );
    } catch (Throwable $e) {
        error_log('co_objaccess_push: ' . $e->getMessage());
    }
}

/** What the asker may know of a record (never the custodian's person or the note's fate). */
function co_objaccess_view(array $q, string $status): array
{
    $iso = static fn(int $t): string => gmdate('Y-m-d\TH:i:s\Z', $t);
    $out = ['status' => $status, 'requestId' => (string)$q['id'], 'createdUtc' => $iso((int)$q['created'])];
    if ($status === 'pending') $out['expiresUtc'] = $iso((int)$q['expires']);
    if (isset($q['decided'])) $out['decidedUtc'] = $iso((int)$q['decided']);
    if ($status === 'declined') $out['retryAfterUtc'] = $iso((int)$q['decided'] + CO_OBJACCESS_RETRY_DAYS * 86400);
    if ($status === 'granted' && isset($q['role'])) $out['role'] = (string)$q['role'];
    return $out;
}

/**
 * obj_access_request {addr, note?} (user op; the reader is the session's own environment, never the owner of the
 * installation as such, SPEC §3.4a п. 9a.2a). Allowed only from level 2 or 3 (the owner raised it) on a live chat or
 * project the reader cannot open; everything else - level 0 and 1, a missing address, mail, "secret", a message, a
 * non-member - is the one CoObjNotFound of obj_get. A reader who already has full access gets 'granted'. The stone of a
 * chat has no custodian of its copy in this system yet: {ok:false, error:'no_copy_holder'} (level 2-3 only).
 * Answers: {ok:true, status:'pending'|'granted', requestId?} or {ok:false, error:'declined'|'rate_limited'|'no_copy_holder',
 * retryAfterUtc?}; a pending request of the same environment for the same object is returned as it is (no second card).
 */
function co_objaccess_request(mysqli $db, array $acc, array $in): array
{
    $r = co_obj_resolve($db, (string)($in['addr'] ?? ''));
    $lvl = co_obj_level($db, $acc, $r, false);
    if ($lvl < CO_OBJ_LINKS) throw new CoObjNotFound('not_found');
    if ($lvl >= CO_OBJ_FULL) return ['ok' => true, 'status' => 'granted'];
    if ($r['kind'] === 'message') throw new CoObjNotFound('not_found');
    if (co_obj_is_stone($db, $r)) return ['ok' => false, 'error' => 'no_copy_holder'];
    $me = (string)$acc['myEnv'];
    $to = co_objaccess_custodian($db, $r);
    if ($to === $me) throw new CoObjNotFound('not_found');
    $note = co_objaccess_note($in['note'] ?? '');
    $fn = mb_substr((string)$r['title'], 0, 200);
    $id = bin2hex(random_bytes(8));
    $rev = co_objaccess_rev($db, $r);
    $name = co_objaccess_member_name($db, $me);
    $res = co_objaccess_locked($db, static function (array &$list) use ($db, $me, $to, $r, $note, $fn, $id, $rev): array {
        $now = time();
        // a card that 'Yes' could no longer answer (changed revision) or that waits for a custodian who is not the one now
        // is closed as 'changed' (not a decline: no waiting week) and a new card follows
        foreach ($list as &$old) {
            if (($old['reqEnv'] ?? '') === $me && ($old['addr'] ?? '') === $r['addr'] && ($old['state'] ?? '') === 'pending'
                && (co_objaccess_stale($db, $old, $r) || (string)$old['to'] !== $to)) {
                $old['state'] = 'changed';
                $old['decided'] = $now;
            }
        }
        unset($old);
        $mine = array_values(array_filter($list, static fn(array $q): bool => ($q['reqEnv'] ?? '') === $me && ($q['addr'] ?? '') === $r['addr']));
        foreach (array_reverse($mine) as $q) {
            if ($q['state'] === 'pending') return ['ok' => true, 'new' => false] + co_objaccess_view($q, 'pending');
            if ($q['state'] === 'declined' && (int)$q['decided'] + CO_OBJACCESS_RETRY_DAYS * 86400 > $now) {
                return ['ok' => false, 'error' => 'declined', 'retryAfterUtc' => gmdate('Y-m-d\TH:i:s\Z', (int)$q['decided'] + CO_OBJACCESS_RETRY_DAYS * 86400)];
            }
            break; // only the newest record counts: a later grant or expiry ends the earlier decline
        }
        $today = count(array_filter($list, static fn(array $q): bool => ($q['reqEnv'] ?? '') === $me && (int)($q['created'] ?? 0) > $now - 86400));
        if ($today >= CO_OBJACCESS_DAILY_MAX) {
            return ['ok' => false, 'error' => 'rate_limited', 'retryAfterUtc' => gmdate('Y-m-d\TH:i:s\Z', $now + 3600)];
        }
        $q = ['id' => $id, 'addr' => $r['addr'], 'kind' => $r['kind'], 'fn' => $fn, 'reqEnv' => $me, 'to' => $to, 'note' => $note, 'rev' => $rev,
            'state' => 'pending', 'created' => $now, 'expires' => $now + CO_OBJACCESS_TTL_DAYS * 86400];
        $list[] = $q;
        return ['ok' => true, 'new' => true] + co_objaccess_view($q, 'pending');
    });
    if (!empty($res['new'])) co_objaccess_push($to, $id, $name, $fn);
    unset($res['new']);
    return $res;
}

/**
 * obj_access_status {addr}: the asker's own newest request for the address - none | pending | declined (retryAfterUtc) |
 * granted (only while they really have full access now). Nothing about anyone else's; an unknown address is 'none'.
 */
function co_objaccess_status(mysqli $db, array $acc, array $in): array
{
    try {
        $addr = co_obj_normalize((string)($in['addr'] ?? ''));
    } catch (InvalidArgumentException) {
        return ['status' => 'none'];
    }
    $me = (string)$acc['myEnv'];
    $mine = array_values(array_filter(co_objaccess_read($db), static fn(array $q): bool => ($q['reqEnv'] ?? '') === $me && ($q['addr'] ?? '') === $addr));
    $q = $mine ? end($mine) : null;
    if ($q === null) return ['status' => 'none'];
    if ($q['state'] === 'pending') return co_objaccess_view($q, 'pending');
    if ($q['state'] === 'declined' && (int)$q['decided'] + CO_OBJACCESS_RETRY_DAYS * 86400 > time()) return co_objaccess_view($q, 'declined');
    if ($q['state'] === 'granted' && co_obj_level($db, $acc, co_obj_resolve($db, $addr), false) >= CO_OBJ_FULL) return co_objaccess_view($q, 'granted');
    return ['status' => 'none'];
}

/**
 * A card that passed to the owner because its custodian lost the right to manage: one push to the owner, remembered on the
 * record (ownerPushed) so that the next inbox read does not repeat it.
 */
function co_objaccess_push_handed(mysqli $db, array $handed): void
{
    try {
        $todo = co_objaccess_locked($db, static function (array &$list) use ($handed): array {
            $todo = [];
            foreach ($list as &$x) {
                if (isset($handed[(string)($x['id'] ?? '')]) && ($x['state'] ?? '') === 'pending' && empty($x['ownerPushed'])) {
                    $x['ownerPushed'] = true;
                    $todo[] = $x;
                }
            }
            return $todo;
        });
        foreach ($todo as $x) {
            $r = co_obj_resolve($db, (string)$x['addr']);
            if ($r !== null) co_objaccess_push((string)$r['env'], (string)$x['id'], co_objaccess_member_name($db, (string)$x['reqEnv']), (string)$x['fn']);
        }
    } catch (Throwable $e) {
        error_log('co_objaccess_push_handed: ' . $e->getMessage());
    }
}

/**
 * Cards of the pending requests addressed to $env for "Waiting for you" (inbox-lib.php). canManage: this person may
 * change the sharing now (else only No works); etag binds the card to the object's revision now (a changed object
 * shows the card as stale: 'changed').
 */
function co_objaccess_inbox(mysqli $db, string $env, bool $admin): array
{
    $out = [];
    $handed = [];
    foreach (co_objaccess_read($db) as $q) {
        if (($q['state'] ?? '') !== 'pending') continue;
        $r = co_obj_resolve($db, (string)$q['addr']);
        if (co_objaccess_addressee($db, $q, $r) !== $env) continue;
        if ($env !== (string)$q['to'] && empty($q['ownerPushed'])) $handed[(string)$q['id']] = true;
        $live = $r !== null && $r['live'] && !co_obj_is_stone($db, $r) && in_array($r['kind'], ['chat', 'project'], true);
        $out[] = ['id' => 'oba:' . $q['id'], 'kind' => 'objaccess', 'chatId' => '', 'projectId' => '', 'chatTitle' => '', 'projectTitle' => '',
            'eventId' => '', 'agent' => null, 'utc' => gmdate('Y-m-d\TH:i:s\Z', (int)$q['created']),
            'excerpt' => co_objaccess_member_name($db, (string)$q['reqEnv']) . ' → ' . (string)$q['fn'],
            'objaccess' => ['requestId' => (string)$q['id'], 'addr' => (string)$q['addr'], 'kind' => (string)$q['kind'], 'fn' => (string)$q['fn'],
                'requester' => ['env' => (string)$q['reqEnv'], 'name' => co_objaccess_member_name($db, (string)$q['reqEnv'])],
                'note' => (string)($q['note'] ?? ''), 'roles' => CO_OBJACCESS_ROLES, 'role' => CO_OBJACCESS_ROLES[0],
                'canManage' => $live && co_objaccess_can_manage($db, $env, $admin, $r),
                'stale' => co_objaccess_stale($db, $q, $r),
                'etag' => co_objaccess_etag((string)$q['id'], (string)$q['addr'], (string)$q['reqEnv'], (string)$q['to'], (string)$q['rev']),
                'expiresUtc' => gmdate('Y-m-d\TH:i:s\Z', (int)$q['expires'])]];
    }
    if ($handed) co_objaccess_push_handed($db, $handed);
    return $out;
}

/**
 * obj_access_decide {id, decision grant|decline, role?, etag} (user op): the person of the addressed environment decides.
 *   decline - remembered; the asker may ask again after CO_OBJACCESS_RETRY_DAYS. With dismiss:true (the Dismiss button of a
 *             card the client saw as stale) and a card that is stale, it is closed as 'changed' (status dismissed) instead.
 *   grant   - only from a subject who can manage the sharing of the object now (as share_set of db.php asks), for the etag
 *             of the card (object, asker, addressee, revision) and while the asker still sees at least the links of a live,
 *             not secret object: then share_set for the asker with the chosen role and the mark of the request are written
 *             in one transaction under the objects lock (the links of the object get a new change_seq there).
 * Errors come as {ok:false, error}: not_found | not_yours | forbidden (no right to manage) | already_decided | expired |
 * changed (etag / revision / level no longer as on the card) | bad_role.
 */
function co_objaccess_decide(mysqli $db, array $acc, array $in): array
{
    $id = is_string($in['id'] ?? null) ? $in['id'] : '';
    $decision = $in['decision'] ?? null;
    if (!preg_match('/^[0-9a-f]{16}$/', $id) || !in_array($decision, ['grant', 'decline'], true)) {
        throw new InvalidArgumentException('id and decision grant|decline required');
    }
    $role = is_string($in['role'] ?? null) ? $in['role'] : CO_OBJACCESS_ROLES[0];
    if ($decision === 'grant' && !in_array($role, CO_OBJACCESS_ROLES, true)) return ['ok' => false, 'error' => 'bad_role'];
    $etag = is_string($in['etag'] ?? null) ? $in['etag'] : '';
    $dismiss = ($in['dismiss'] ?? null) === true;
    $me = (string)$acc['myEnv'];
    $email = (string)($acc['email'] ?? '');
    return co_obj_write($db, static function () use ($db, $acc, $id, $decision, $role, $etag, $dismiss, $me, $email): array {
        return co_objaccess_locked($db, static function (array &$list) use ($db, $acc, $id, $decision, $role, $etag, $dismiss, $me, $email): array {
            foreach ($list as &$q) {
                if ($q['id'] !== $id) continue;
                $r = co_obj_resolve($db, (string)$q['addr']);
                if ($q['state'] === 'pending' && co_objaccess_addressee($db, $q, $r) !== $me) return ['ok' => false, 'error' => 'not_found'];
                if ($q['state'] !== 'pending') return $q['to'] === $me || ($r !== null && (string)$r['env'] === $me) ? ['ok' => false, 'error' => in_array($q['state'], ['expired', 'changed'], true) ? $q['state'] : 'already_decided'] : ['ok' => false, 'error' => 'not_found'];
                if ($decision === 'decline' && $dismiss && co_objaccess_stale($db, $q, $r)) {
                    // only the Dismiss button of a card seen as stale: dismissed, not refused (no week of waiting); a plain No is always a decline
                    $q['state'] = 'changed';
                    $q['decided'] = time();
                    $q['by'] = $email;
                    return ['ok' => true, 'status' => 'dismissed'];
                }
                if ($decision === 'decline') {
                    $q['state'] = 'declined';
                    $q['decided'] = time();
                    $q['by'] = $email;
                    return ['ok' => true, 'status' => 'declined'];
                }
                if ($r === null || !$r['live'] || !in_array($r['kind'], ['chat', 'project'], true) || co_obj_is_stone($db, $r)) return ['ok' => false, 'error' => 'changed'];
                if (!co_objaccess_can_manage($db, $me, (bool)$acc['admin'], $r)) return ['ok' => false, 'error' => 'forbidden'];
                $asker = ['myEnv' => (string)$q['reqEnv'], 'admin' => false];
                $lvl = co_obj_level($db, $asker, $r, false);
                if (co_objaccess_rev($db, $r) !== (string)$q['rev']
                    || !hash_equals(co_objaccess_etag($id, (string)$q['addr'], (string)$q['reqEnv'], (string)$q['to'], (string)$q['rev']), $etag)
                    || $lvl < CO_OBJ_LINKS || (string)$q['reqEnv'] === (string)$r['env']) return ['ok' => false, 'error' => 'changed'];
                if ($lvl < CO_OBJ_FULL) {
                    [$kind, $sid] = co_objaccess_share_target($r);
                    share_set($db, $kind, $sid, (string)$q['reqEnv'], $role, $email);
                }
                $q['state'] = 'granted';
                $q['role'] = $role;
                $q['decided'] = time();
                $q['by'] = $email;
                return ['ok' => true, 'status' => 'granted', 'role' => $role];
            }
            unset($q);
            return ['ok' => false, 'error' => 'not_found'];
        });
    });
}
