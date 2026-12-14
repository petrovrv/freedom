<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// objstore-lib.php (schema 29, Freedom F16a-2, SPEC §3.4a п. 3, 9, 9a): this database as the keeper of its own objects
// (module "co": chats, projects, messages) - links between them, the tombstone of a chat deleted for good, the "secret"
// mark and the visibility level of a card: 0 nothing, 1 plate, 2 links, 3 book, 4 full (F16b-2: the closed door of a live
// object reached by a lawful path, the book of a stone for its former readers, the level raised by the owner, posthumous
// links of a stone and its redirect_to). Objects of other keepers (homehub: mail, calendar; other installations) are level 0 here and links to them
// are refused: such a link lives with the more private keeper (п. 4.2, F16a-3).
// Level 0 and a missing address give the same answer (not_found), never a reason.
// Every write of objects/links takes its change_seq under one named lock held until the commit, so the order of the
// committed sequence numbers is the order of the commits and list(since) by cursor never skips a row.
declare(strict_types=1);
require_once __DIR__ . '/link-decay.php';
require_once __DIR__ . '/objects-lib.php';
require_once __DIR__ . '/share-lib.php';
require_once __DIR__ . '/modules-lib.php';

const CO_OBJ_NONE = 0;
const CO_OBJ_PLATE = 1;
const CO_OBJ_LINKS = 2;
const CO_OBJ_BOOK = 3;
const CO_OBJ_FULL = 4;
// SPEC §3.4a п. 9a.4: posthumous links of a stone (type => base); they stay when a chat is deleted with "keep the plate"
const CO_OBJ_POSTHUMOUS = ['merged-into' => 'replaced-by', 'successor' => 'replaced-by', 'split-into' => 'source-of',
    'derived-from' => 'derived-from', 'copy-of' => 'copy-of', 'has-copy' => 'has-copy', 'custodian' => 'custodian',
    'copy-held-by' => 'held-by', 'see-also' => 'related'];
const CO_OBJ_REDIRECT_MAX = 16;
// SPEC §3.4a п. 3.3: base types of links
const CO_OBJ_BASES = ['part-of', 'contains', 'about', 'subject-of', 'mentions', 'mentioned-in', 'derived-from', 'source-of',
    'replies-to', 'has-reply', 'version-of', 'replaces', 'has-version', 'replaced-by', 'same-as', 'copy-of', 'has-copy',
    'participant', 'participates-in', 'knows', 'scheduled-for', 'has-scheduled', 'depends-on', 'blocks', 'custodian',
    'custodian-of', 'held-by', 'holds', 'related'];
// F16b-5: kinds that belong to the core (objects-lib.php addresses, co_obj_resolve): a module may not declare them
const CO_OBJ_CORE_KINDS = ['chat', 'msg', 'message', 'project', 'app', 'setting', 'folder'];
const CO_OBJ_TYPE_RE = '/^[\p{L}\p{N}][\p{L}\p{N}._:-]{0,119}$/uD';
const CO_OBJ_RULE_RE = '/^[a-z0-9][a-z0-9._:-]{0,119}$/';

/** Thrown for level 0 and for a missing address alike (one answer, SPEC §3.4a п. 9a.3). */
final class CoObjNotFound extends RuntimeException {}
/** Expected revision differs (HTTP 409). */
final class CoObjConflict extends RuntimeException {}
/** Visible, but this person may not do it (HTTP 403). */
final class CoObjForbidden extends RuntimeException {}

function co_obj_q(mysqli $db, string $sql, array $args = []): array
{
    $st = $db->prepare($sql);
    $st->execute($args);
    $res = $st->get_result();
    $rows = $res ? $res->fetch_all(MYSQLI_ASSOC) : [];
    $st->close();
    return $rows;
}

function co_obj_lock(mysqli $db): void
{
    $got = $db->query("SELECT GET_LOCK(CONCAT(DATABASE(), '.co_obj_seq'), 15)")->fetch_row()[0] ?? null;
    if ((int)$got !== 1) throw new RuntimeException('objects busy, try again');
}

function co_obj_unlock(mysqli $db): void
{
    $db->query("SELECT RELEASE_LOCK(CONCAT(DATABASE(), '.co_obj_seq'))");
}

/** Next change_seq; only while co_obj_lock is held. */
function co_obj_next_seq(mysqli $db): int
{
    return (int)$db->query('SELECT NEXTVAL(obj_change_seq)')->fetch_row()[0];
}

/** Runs $fn in one transaction under the sequence lock (or in the caller's open transaction, which then holds the lock). */
function co_obj_write(mysqli $db, callable $fn): mixed
{
    co_obj_lock($db);
    try {
        $db->begin_transaction();
        try {
            $r = $fn();
            $db->commit();
            return $r;
        } catch (Throwable $e) {
            $db->rollback();
            throw $e;
        }
    } finally {
        co_obj_unlock($db);
    }
}

/** lnk_ + ULID (Crockford base32: 48 bits of milliseconds, 80 random bits). */
function co_obj_ulid(): string
{
    $abc = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
    $t = (int)floor(microtime(true) * 1000);
    $s = '';
    for ($i = 0; $i < 10; $i++) { $s = $abc[$t % 32] . $s; $t = intdiv($t, 32); }
    $bits = '';
    foreach (str_split(random_bytes(10)) as $c) $bits .= str_pad(decbin(ord($c)), 8, '0', STR_PAD_LEFT);
    foreach (str_split($bits, 5) as $b) $s .= $abc[bindec($b)];
    return $s;
}

function co_obj_like(string $s): string
{
    return str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $s);
}

/**
 * What an address of this keeper points at, or null (not ours / not an address): addr (normalized), hash, env, kind
 * (chat | message | project), chatId, seq, projectId, base (address of the chat or project whose row carries the
 * tombstone and secret mark), live (bool: the database row exists under this env), title.
 */
function co_obj_resolve(mysqli $db, string $addr): ?array
{
    try {
        $norm = co_obj_normalize($addr);
        $a = co_obj_parse($norm);
    } catch (InvalidArgumentException) {
        return null;
    }
    // F17a.3 (applink-lib.php, SPEC §3.6c п. 5): an app (aiwb://<env>/<module>/app/<pageId>) is an end of links; it has no row of
    // its own and its level is the person's own environment's (co_obj_level)
    if (!isset($a['installation']) && count($a['path']) === 1 && $a['path'][0]['type'] === 'app') {
        return ['addr' => $norm, 'hash' => hash('sha256', $norm), 'env' => (string)$a['env'], 'live' => true, 'title' => '', 'kind' => 'app', 'base' => $norm];
    }
    if (isset($a['installation']) || $a['module'] !== 'co') return null;
    $p = $a['path'];
    $types = implode('/', array_column($p, 'type'));
    $env = (string)$a['env'];
    $r = ['addr' => $norm, 'hash' => hash('sha256', $norm), 'env' => $env, 'live' => false, 'title' => ''];
    if ($types === 'chat' || $types === 'chat/msg') {
        $chatId = (string)$p[0]['id'];
        if (!co_db_id_ok($chatId)) return null;
        $r += ['kind' => $types === 'chat' ? 'chat' : 'message', 'chatId' => $chatId, 'base' => co_obj_chat_addr($env, $chatId)];
        if ($types === 'chat/msg') {
            if (!preg_match('/^[1-9][0-9]{0,8}$/', (string)$p[1]['id'])) return null;
            $r['seq'] = (int)$p[1]['id'];
        }
        $row = co_obj_q($db, 'SELECT c.project_id, c.title, p.env FROM chats c JOIN projects p ON p.project_id = c.project_id WHERE c.chat_id = ?', [$chatId])[0] ?? null;
        if ($row && (string)$row['env'] === $env) {
            $r['projectId'] = (string)$row['project_id'];
            $r['title'] = (string)$row['title'];
            $r['live'] = true;
            if (isset($r['seq'])) {
                $ev = co_obj_q($db, "SELECT JSON_EXTRACT(data, '$.deleted') AS d FROM events WHERE chat_id = ? AND seq = ? LIMIT 1", [$chatId, $r['seq']])[0] ?? null;
                $r['live'] = $ev !== null && $ev['d'] === null; // a hidden message (msgedit) is not there
            }
        }
        return $r;
    }
    if ($types === 'project') {
        $pid = (string)$p[0]['id'];
        if (!co_db_id_ok($pid)) return null;
        $r += ['kind' => 'project', 'projectId' => $pid, 'base' => co_obj_project_addr($env, $pid)];
        $row = co_obj_q($db, 'SELECT title, env FROM projects WHERE project_id = ?', [$pid])[0] ?? null;
        if ($row && (string)$row['env'] === $env) {
            $r['title'] = (string)$row['title'];
            $r['live'] = true;
        }
        return $r;
    }
    return null;
}

/**
 * obj_resolve (F16a-3, SPEC §3.4a п. 4.3): who keeps the objects of an address, by its env and module only - like DNS by
 * domain, it never looks the object up, so the answer is the same for a live, a dead and a never existing object.
 *   keeper co    - this database (module "co"): obj_get / obj_links here
 *   keeper home  - the home server of that environment: the module declares provides.objects.keeper = the module it
 *                  requires that carries its requests there (via); the reader's own module page asks it through that
 *                  module end to end (the module's ops obj_links / obj_changes); reach = the reader's own environment
 *                  with both modules switched on for them
 *   keeper null  - nobody here (unknown or switched off module, no keeper declared, another installation)
 * Another environment's home objects are never reachable from here (a home worker serves its own environment).
 */
function co_obj_keeper(mysqli $db, array $acc, string $addr): array
{
    $norm = co_obj_normalize($addr);
    $a = co_obj_parse($norm);
    $env = (string)$a['env'];
    $out = ['addr' => $norm, 'env' => $env, 'module' => (string)$a['module'], 'keeper' => null, 'reach' => false];
    if (isset($a['installation'])) return $out;
    if ($a['module'] === 'co') return ['keeper' => 'co', 'reach' => true] + $out;
    $mods = co_modules($db);
    $m = $mods[$a['module']] ?? null;
    $via = $m['manifest']['provides']['objects']['keeper'] ?? null;
    $carrier = is_string($via) && in_array($via, (array)($m['manifest']['requires']['modules'] ?? []), true) ? ($mods[$via] ?? null) : null;
    if (!$m || !$m['enabled'] || !co_module_for_env($m, $env)
        || !$carrier || !$carrier['enabled'] || !$carrier['standard'] || !co_module_for_env($carrier, $env)) return $out;
    $reach = $env === (string)$acc['myEnv'] && co_module_person_mode($db, $m, $env) !== 'off'
        && co_module_person_mode($db, $carrier, $env) !== 'off';
    $calls = $m['manifest']['provides']['objects']['calls'] ?? null;
    $ops = (array)($m['manifest']['server']['ops']['user'] ?? []);
    $transport = $reach && is_array($calls) && is_string($calls['status'] ?? null) && is_string($calls['call'] ?? null)
        && in_array($calls['status'], $ops, true) && in_array($calls['call'], $ops, true)
        ? ['calls' => ['status' => $calls['status'], 'call' => $calls['call']]] : [];
    return ['keeper' => 'home', 'via' => $via, 'reach' => $reach] + $transport + $out;
}

/** objects row of an address (by its normalized form), or null. */
function co_obj_row(mysqli $db, string $addr, bool $lock = false): ?array
{
    return co_obj_q($db, 'SELECT * FROM objects WHERE addr_hash = ?' . ($lock ? ' FOR UPDATE' : ''), [co_obj_hash($addr)])[0] ?? null;
}

/** Is the reader's environment a current (not retired) member of this installation? */
function co_obj_member(mysqli $db, string $env): bool
{
    $m = co_obj_q($db, 'SELECT retired_utc FROM members WHERE env = ?', [$env])[0] ?? null;
    return $m !== null && $m['retired_utc'] === null;
}

/** Stored card fields of an objects row (tombstone: readers, viaProject, project; any row: raise). */
function co_obj_card_json(?array $row): array
{
    $c = $row ? json_decode((string)$row['card_json'], true) : null;
    return is_array($c) ? $c : [];
}

/**
 * The level the owner raised for the reader (SPEC §3.4a п. 9a.2: for a person or the whole household '*', on the object
 * or its folder - the project of a chat), 0-3. A raise is the keeper's permission on the address (a lawful path); it never
 * lifts "secret", a restricted job or the membership condition, and never gives the full level. It covers the chat or
 * project itself, not the messages of a chat (they would let numbers and hidden messages be probed).
 */
function co_obj_raised(string $me, ?array $row, ?array $prow): int
{
    $lvl = 0;
    foreach ([$row, $prow] as $x) {
        $raise = co_obj_card_json($x)['raise'] ?? null;
        if (!is_array($raise)) continue;
        foreach ([$me, '*'] as $k) $lvl = max($lvl, (int)($raise[$k] ?? 0));
    }
    return max(0, min(CO_OBJ_BOOK, $lvl));
}

/**
 * A lawful path of the reader to an address they cannot open (SPEC §3.4a п. 9a.2): a link set by their own environment
 * whose other end they see in full. Links of other environments do not count (п. 9.5: a link across environments is not
 * shown to the second until its end is open to them), nor does knowing the address string.
 */
function co_obj_lawful(mysqli $db, array $acc, array $r): bool
{
    $ls = co_obj_q($db, "SELECT from_hash, from_addr, to_addr FROM links WHERE env = ? AND deleted = 0 AND state <> 'rejected'
        AND (from_hash = ? OR to_hash = ?) ORDER BY change_seq DESC LIMIT 50",
        [(string)$acc['myEnv'], $r['hash'], $r['hash']]);
    foreach ($ls as $l) {
        $other = $l['from_hash'] === $r['hash'] ? (string)$l['to_addr'] : (string)$l['from_addr'];
        if (co_obj_level($db, $acc, co_obj_resolve($db, $other), false) >= CO_OBJ_FULL) return true;
    }
    return false;
}

/**
 * F16b-3 (SPEC §3.4a п. 9a.2: "a card in a message"): a lawful path of the reader to a chat or project - the address stands
 * in an answer of an agent job ([[card <addr>]]) of a message the reader may read in full (the same co_obj_level check as
 * obj_get of that message). $inCard = {chatId, seq}. It only lets co_obj_level give the plate (1); "secret", a restricted
 * job and a non-member stay 0 there, a message address and a bare address in text get no path.
 * Who wrote the answer decides (a client writes events itself, so the text proves nothing): only an answer the server
 * wrote for a job (finalize, data.answerOf = {env, job}, set by the server only: co_db_put drops a client's value) counts,
 * and only for an object that job's environment could see in full - with the scope of that job (a job queued restricted
 * sees only its own chat) - so a card can never show more than the agent that wrote it could open itself. Answers
 * written by a person and old events without answerOf give no path.
 * Trust: answerOf is as trustworthy as the host key - db_job_result writes the jobs row (env, chat) from the host's own request,
 * so with hosts of family members holding their own keys the job's env must be checked to belong to that host (not done
 * while every host key is the installation's own).
 */
function co_obj_card_path(mysqli $db, array $acc, array $r, mixed $inCard): bool
{
    if (!is_array($inCard) || !in_array($r['kind'], ['chat', 'project'], true)) return false;
    $chatId = $inCard['chatId'] ?? null;
    $seq = $inCard['seq'] ?? null;
    if (is_string($seq) && preg_match('/^[1-9][0-9]{0,8}$/', $seq)) $seq = (int)$seq;
    if (!is_string($chatId) || !co_db_id_ok($chatId) || !is_int($seq) || $seq < 1) return false;
    $env = co_obj_q($db, 'SELECT p.env FROM chats c JOIN projects p ON p.project_id = c.project_id WHERE c.chat_id = ?', [$chatId])[0]['env'] ?? null;
    if (!is_string($env)) return false;
    $m = co_obj_resolve($db, co_obj_msg_addr($env, $chatId, $seq));
    if ($m === null || !$m['live'] || co_obj_level($db, $acc, $m, false) < CO_OBJ_FULL) return false;
    $ev = co_obj_q($db, "SELECT text, JSON_EXTRACT(data, '\$.answerOf') AS answer_of FROM events
        WHERE chat_id = ? AND seq = ? AND type = 'assistant_message' AND JSON_EXTRACT(data, '\$.deleted') IS NULL", [$chatId, $seq])[0] ?? null;
    if ($ev === null || !in_array($r['addr'], co_obj_card_markers((string)($ev['text'] ?? '')), true)) return false;
    $writer = co_obj_job_reader($db, json_decode((string)($ev['answer_of'] ?? ''), true), $chatId);
    return $writer !== null && co_obj_level($db, $writer, $r, false) >= CO_OBJ_FULL;
}

/**
 * The reader the job that wrote the answer was: the environment of the job the server recorded as answerOf (the job must exist
 * and belong to this chat and that environment), the scope of the job - restricted at its queueing (request.restricted,
 * written by the server only): its own chat and nothing else (SPEC §3.4a п. 9.4). null = no such job.
 */
function co_obj_job_reader(mysqli $db, mixed $writer, string $chatId): ?array
{
    if (!is_array($writer) || !is_string($writer['env'] ?? null) || !is_string($writer['job'] ?? null) || $writer['env'] === '' || !co_db_id_ok($writer['job'])) return null;
    $j = co_obj_q($db, "SELECT env, chat_id, JSON_EXTRACT(request, '\$.restricted') AS restricted FROM jobs WHERE job_id = ?", [$writer['job']])[0] ?? null;
    if ($j === null || (string)$j['env'] !== $writer['env'] || (string)$j['chat_id'] !== $chatId) return null;
    return ['myEnv' => $writer['env'], 'admin' => false, 'scopeChat' => $j['restricted'] === 'true' ? $chatId : null];
}

/**
 * The cards an answer shows (the rule of messageCards.ts extractCards): a [[card aiwb://…]] that is a paragraph of its own
 * (blank lines around it, at most 3 spaces of indent) outside fenced code (``` or ~~~, an unclosed fence runs to the end).
 * Normalized addresses, duplicates once, at most 3 (the client draws MAX_CARDS = 3 and leaves the rest as text).
 */
function co_obj_card_markers(string $text): array
{
    $lines = preg_split('/\r\n|\n|\r/', $text);
    $n = count($lines);
    $out = [];
    $fence = null; // [character, length] of the open fence
    for ($i = 0; $i < $n && count($out) < 3; $i++) {
        $l = $lines[$i];
        if ($fence !== null) {
            if (preg_match('/^ {0,3}(`{3,}|~{3,})\s*$/', $l, $f) && $f[1][0] === $fence[0] && strlen($f[1]) >= $fence[1]) $fence = null;
            continue;
        }
        if (preg_match('/^ {0,3}(`{3,}|~{3,})/', $l, $f)) {
            $fence = [$f[1][0], strlen($f[1])];
            continue;
        }
        if (!preg_match('/^ {0,3}\[\[card (aiwb:\/\/[^\s\]]{1,1900})\]\]\s*$/', $l, $c)) continue;
        if (($i > 0 && trim($lines[$i - 1]) !== '') || ($i + 1 < $n && trim($lines[$i + 1]) !== '')) continue;
        try {
            $a = co_obj_normalize($c[1]);
            if (!in_array($a, $out, true)) $out[] = $a;
        } catch (InvalidArgumentException) {
        }
    }
    return $out;
}

/** Does the object (or the chat of a message) lie under a stone? */
function co_obj_is_stone(mysqli $db, ?array $r): bool
{
    if ($r === null) return false;
    $row = co_obj_row($db, $r['base']);
    return $row !== null && $row['state'] === 'tombstone';
}

/**
 * Visibility level of a resolved object for the reader $acc (myEnv, admin, scopeChat): 0-4 (SPEC §3.4a п. 9a.1-9a.2).
 *   full (4)  - a live object the reader may read
 *   book (3)  - a stone for those who could read it right before the deletion, with later revocations
 *   1-3       - the closed door of a live object / the plate of a stone for anyone else of the household who came by a
 *               lawful path (1), or the level the owner raised for them (up to 3)
 *   nothing   - "secret" for everyone but the owner's environment, a restricted job outside its own chat, a reader who is
 *               not a current member, an erased stone, a hidden message, a missing address
 * $lawful: true - the caller knows the reader came by a lawful path (a link they see, a posthumous link or redirect_to of
 * a stone they see); false - do not look for one; null - look (co_obj_lawful).
 */
function co_obj_level(mysqli $db, array $acc, ?array $r, ?bool $lawful = null): int
{
    if ($r === null) return CO_OBJ_NONE;
    // F16b-1: a restricted agent job (shared chat, below one, queued restricted; SPEC §3.4a п. 9.4) gets only its own chat
    // and its messages - everything else, the initiator's own private objects too, is level 0
    $scope = $acc['scopeChat'] ?? null;
    if ($scope !== null && ($r['chatId'] ?? null) !== $scope) return CO_OBJ_NONE;
    // an app: full for its own environment while its module is on for it, nothing for anybody else
    if (($r['kind'] ?? '') === 'app') return function_exists('co_desk_target') && co_desk_target($db, $acc, $r['addr']) !== null ? CO_OBJ_FULL : CO_OBJ_NONE;
    $me = (string)$acc['myEnv'];
    $row = co_obj_row($db, $r['base']);
    $stone = $row !== null && $row['state'] !== 'live';
    if ($stone && $row['state'] !== 'tombstone') return CO_OBJ_NONE; // erased: only the ban on the address is left
    $card = co_obj_card_json($row);
    $pid = $stone ? (is_string($card['project'] ?? null) ? $card['project'] : '') : (string)($r['projectId'] ?? '');
    // "secret" on the object or its folder (the project of a chat, also the one a stone recorded): nothing for everyone
    // but the owner's environment, whatever the path or raise
    $prow = $r['kind'] !== 'project' && $pid !== '' ? co_obj_row($db, co_obj_project_addr($r['env'], $pid)) : null;
    if ((($row && (int)$row['secret'] === 1) || ($prow && (int)$prow['secret'] === 1)) && $me !== $r['env']) return CO_OBJ_NONE;
    if ($stone) {
        if (co_obj_stone_reader($db, $acc, $r, $card, $pid)) return CO_OBJ_BOOK;
        // a stone of the first F16a-2 format (no project recorded) cannot follow revocations: nothing for others
        if ($pid === '') return CO_OBJ_NONE;
    } else {
        if (!$r['live']) return CO_OBJ_NONE;
        $role = $r['kind'] === 'project'
            ? share_project_role($db, $me, (bool)$acc['admin'], $r['projectId'])
            : share_chat_role($db, $me, (bool)$acc['admin'], $r['chatId']);
        if (share_can($role, 'read')) return CO_OBJ_FULL;
    }
    // the closed door / the plate of a stone for others: only a current member of the installation (the household)
    if (!co_obj_member($db, $me)) return CO_OBJ_NONE;
    $raised = $r['kind'] === 'message' ? CO_OBJ_NONE : co_obj_raised($me, $row, $prow);
    if ($raised > CO_OBJ_NONE) return $raised;
    return ($lawful ?? co_obj_lawful($db, $acc, $r)) ? CO_OBJ_PLATE : CO_OBJ_NONE;
}

/**
 * Had the reader full access to a stone right before the deletion, and still (SPEC §3.4a п. 9a.2)? Readers recorded by
 * the way they could read; a project share is checked again (a later revocation takes the book away), a retired member
 * has none.
 */
function co_obj_stone_reader(mysqli $db, array $acc, array $r, array $card, string $pid): bool
{
    $me = (string)$acc['myEnv'];
    $readers = is_array($card['readers'] ?? null) ? $card['readers'] : [];
    if (!in_array($me, $readers, true)) return false;
    if ($me !== $r['env']) {
        if ($pid === '') return false;
        if (in_array($me, (array)($card['viaProject'] ?? []), true) && !share_can(share_role_for($db, 'project', $pid, $me), 'read')) return false;
    }
    return co_obj_member($db, $me);
}

/**
 * Card of a resolved object at the reader's level, or null for level 0 (SPEC §3.4a п. 9a.1). $lvl: already computed by
 * the caller. $brief: no redirect_to / place (the cards inside a card, so a chain of stones is never walked here).
 *   1 plate - addr, kind, fn, status (tombstone | closed); a stone: born, died, reason, redirect_to (when its target is
 *             at least a plate for the reader - the stone is the lawful path to it)
 *   2 links - plus custodian (whom to ask: the owner's environment)
 *   3 book  - plus note, place (as a card of the reader's level), a stone: diedBy
 *   4 full  - the live card (co_obj_describe adds note, place, abstract)
 */
function co_obj_card(mysqli $db, array $acc, ?array $r, ?bool $lawful = null, ?int $lvl = null, bool $brief = false): ?array
{
    $lvl ??= co_obj_level($db, $acc, $r, $lawful);
    if ($lvl === CO_OBJ_NONE) return null;
    if (($r['kind'] ?? '') === 'app') return co_desk_card($db, $acc, $r['addr']);
    $row = co_obj_row($db, $r['base']);
    if ($lvl < CO_OBJ_FULL) {
        $stone = $row !== null && $row['state'] === 'tombstone';
        $fn = $stone ? (string)$row['fn'] : $r['title'];
        $fn = co_obj_plate_fn($db, $acc, $r, $fn, $lvl);   // F16b-5: a module's kind may show only its common name on the plate
        $c = ['addr' => $r['addr'], 'kind' => $r['kind'], 'fn' => $r['kind'] === 'message' ? '#' . $r['seq'] . ' · ' . $fn : $fn,
            'status' => $stone ? 'tombstone' : 'closed', 'level' => $lvl];
        if ($stone) {
            $c += ['born' => $row['born_utc'], 'died' => $row['died_utc'], 'reason' => $row['reason']];
            if (!$brief && $r['addr'] === $r['base'] && (string)($row['redirect_to'] ?? '') !== '') {
                $tc = co_obj_card($db, $acc, co_obj_resolve($db, (string)$row['redirect_to']), true, null, true);
                if ($tc !== null) $c['redirect_to'] = ['addr' => $tc['addr'], 'kind' => $tc['kind'], 'fn' => $tc['fn'], 'status' => $tc['status']];
            }
        }
        if ($lvl >= CO_OBJ_LINKS) $c['custodian'] = [['env' => $r['env']]];
        if ($lvl >= CO_OBJ_BOOK) {
            $c['note'] = CO_OBJ_NOTE[$r['kind']] ?? '';
            if ($stone) $c['diedBy'] = $row['died_by'];
            if (!$brief) {
                $pid = $stone ? (string)(co_obj_card_json($row)['project'] ?? '') : (string)($r['projectId'] ?? '');
                $place = $r['kind'] === 'message' ? co_obj_chat_addr($r['env'], $r['chatId'])
                    : ($r['kind'] === 'chat' && $pid !== '' ? co_obj_project_addr($r['env'], $pid) : null);
                $pc = $place !== null ? co_obj_card($db, $acc, co_obj_resolve($db, $place), false, null, true) : null;
                if ($pc !== null) $c['place'] = ['addr' => $pc['addr'], 'kind' => $pc['kind'], 'fn' => $pc['fn'], 'status' => $pc['status']];
            }
        }
        return $c;
    }
    $c = ['addr' => $r['addr'], 'kind' => $r['kind'], 'fn' => $r['kind'] === 'message' ? '#' . $r['seq'] . ' · ' . $r['title'] : $r['title'],
        'status' => 'live', 'level' => $lvl, 'rev' => $row ? (int)$row['rev'] : 0];
    if ((string)$acc['myEnv'] === $r['env'] && $r['kind'] !== 'message') $c['secret'] = $row && (int)$row['secret'] === 1;
    return $c;
}

/**
 * obj_get: the card or CoObjNotFound; at level 4 with note, place and abstract (co_obj_describe). $follow (SPEC §3.4a
 * п. 9a.4): walk redirect_to of stones while the next target is at least a plate for the reader (checked on every step),
 * at most CO_OBJ_REDIRECT_MAX steps, stopping at a cycle; the card reached carries via = the stones passed.
 */
function co_obj_get(mysqli $db, array $acc, string $addr, bool $follow = false, mixed $inCard = null): array
{
    try { $addr = co_obj_normalize($addr); } catch (InvalidArgumentException) { throw new CoObjNotFound('not_found'); }
    if (($remote = co_obj_remote($addr)) !== null) return $remote;
    // F17a.1 (desk-lib.php): the core's own apps, Settings tiles and service folders (aiwb://<env>/<module>/app/<id> ...)
    if (function_exists('co_desk_card') && ($d = co_desk_card($db, $acc, $addr)) !== null) return $d;
    $r = co_obj_resolve($db, $addr);
    // F16b-3: the card of this address stands in a message the reader may read ([[card <addr>]]): a lawful path (plate)
    $c = co_obj_describe($db, $acc, $r, $r !== null && co_obj_card_path($db, $acc, $r, $inCard) ? true : null);
    if (!$follow) return $c;
    $via = [];
    $seen = [$c['addr'] => true];
    while (($c['status'] ?? '') === 'tombstone' && isset($c['redirect_to']) && count($via) < CO_OBJ_REDIRECT_MAX) {
        $next = (string)$c['redirect_to']['addr'];
        if (isset($seen[$next])) break;
        $seen[$next] = true;
        try {
            $n = co_obj_describe($db, $acc, co_obj_resolve($db, $next), true);
        } catch (CoObjNotFound) {
            break;
        }
        $via[] = $c['addr'];
        $c = $n;
    }
    if ($via) $c['via'] = $via;
    return $c;
}

const CO_OBJ_NOTE = ['app' => 'app', 'chat' => 'CO chat', 'message' => 'message of a CO chat', 'project' => 'CO project'];
const CO_OBJ_ABSTRACT_MAX = 1500;

/**
 * F16b-1: the card of obj_get / obj_about - co_obj_card plus, at level 4 only (SPEC §3.4a п. 2a.7, п. 10): note (what it
 * is, from metadata, never the content), place (the chat of a message, the project of a chat - as a card of the
 * reader's level, left out at level 0) and abstract (a chat: the secretary's automatic summary, state proposed, stale
 * when the chat moved on after it). Level 0 and a missing address throw CoObjNotFound alike.
 */
function co_obj_describe(mysqli $db, array $acc, ?array $r, ?bool $lawful = null): array
{
    $c = co_obj_card($db, $acc, $r, $lawful);
    if ($c === null) throw new CoObjNotFound('not_found');
    if ($c['level'] < CO_OBJ_FULL) return $c;
    $c['note'] = CO_OBJ_NOTE[$r['kind']] ?? '';
    $place = match ($r['kind']) {
        'message' => co_obj_chat_addr($r['env'], $r['chatId']),
        'chat' => co_obj_project_addr($r['env'], (string)$r['projectId']),
        default => null,
    };
    $pc = $place !== null ? co_obj_card($db, $acc, co_obj_resolve($db, $place), false, null, true) : null;
    if ($pc !== null) $c['place'] = ['addr' => $pc['addr'], 'kind' => $pc['kind'], 'fn' => $pc['fn'], 'status' => $pc['status']];
    if ($r['kind'] === 'chat') {
        $a = co_obj_chat_abstract($db, $r['chatId']);
        if ($a !== null) $c['abstract'] = [$a];
    }
    return $c;
}

/**
 * Did the chat read text flagged by read-guard: an action held as tainted, or a read_guard event in a job of the chat (SPEC §3.4a п. 2a.6;
 * the abstract and the cataloguer of business cards, §3.4b п. 3.6, take it from here).
 */
function co_obj_chat_tainted(mysqli $db, string $chatId): bool
{
    return (bool)co_obj_q($db, 'SELECT 1 FROM action_requests WHERE chat_id = ? AND tainted = 1 LIMIT 1', [$chatId])
        || (bool)co_obj_q($db, "SELECT 1 FROM job_events e JOIN jobs j ON j.job_id = e.job_id WHERE j.chat_id = ? AND e.data LIKE '%\"read\\_guard\"%' LIMIT 1", [$chatId]);
}

/** The secretary's summary of a chat as an abstract variant (SPEC §3.4a п. 2a.3-2a.5), or null when there is none. */
function co_obj_chat_abstract(mysqli $db, string $chatId): ?array
{
    $row = co_obj_q($db, 'SELECT summary, summary_utc, updated_utc FROM chats WHERE chat_id = ?', [$chatId])[0] ?? null;
    $text = trim((string)($row['summary'] ?? ''));
    if ($text === '') return null;
    if (mb_strlen($text) > CO_OBJ_ABSTRACT_MAX) $text = rtrim(mb_substr($text, 0, CO_OBJ_ABSTRACT_MAX - 1)) . '…';
    // a chat that read text flagged by read-guard (its event in a job of the chat, or an action held as tainted) gives a
    // tainted abstract (п. 2a.6)
    $tainted = co_obj_chat_tainted($db, $chatId);
    $at = $row['summary_utc'] ?? null;
    return ['text' => $text, 'by' => 'secretary', 'state' => 'proposed', 'at' => $at, 'tainted' => $tainted,
        'stale' => $at !== null && $row['updated_utc'] !== null && (string)$row['updated_utc'] > (string)$at];
}

function co_obj_link_view(array $l): array
{
    return ['id' => $l['id'], 'from' => $l['from_addr'], 'to' => $l['to_addr'], 'type' => $l['type'], 'base' => $l['base'],
        'by' => $l['by_who'], 'rule' => $l['rule'], 'state' => $l['state'], 'rev' => (int)$l['rev'], 'at' => $l['at_utc'],
        'w' => round(co_decay_values($l)['w'], 4), 'hidden' => co_decay_hidden($l), 'deleted' => (int)$l['deleted'] === 1];
}

/**
 * May the person write links of this object (write on its chat or project)? A stone of a chat: its owner's environment
 * while it sees the book (posthumous links, SPEC §3.4a п. 9a.4).
 */
function co_obj_can_write(mysqli $db, array $acc, array $r): bool
{
    if (($r['kind'] ?? '') === 'app') return function_exists('co_desk_target') && co_desk_target($db, $acc, $r['addr']) !== null;   // an app belongs to its own environment
    if (co_obj_is_stone($db, $r)) {
        return $r['addr'] === $r['base'] && (string)$acc['myEnv'] === $r['env'] && co_obj_level($db, $acc, $r, false) >= CO_OBJ_BOOK;
    }
    if (!$r['live']) return false;
    $role = $r['kind'] === 'project'
        ? share_project_role($db, (string)$acc['myEnv'], (bool)$acc['admin'], $r['projectId'])
        : share_chat_role($db, (string)$acc['myEnv'], (bool)$acc['admin'], $r['chatId']);
    return share_can($role, 'write');
}

/**
 * obj_link_put: a person links two objects of this keeper. Needs full access to both ends and write on the "from" end;
 * by = person:<env> from the session (never from the request), state confirmed. Idempotent on (from, to, type): the
 * same link again is 'same'; expectRev (0 = must not exist yet) guards against a lost update.
 * F16b-2: from a stone of a chat only a posthumous link (CO_OBJ_POSTHUMOUS, base set by its type) by the owner's
 * environment; merged-into / successor / split-into set redirect_to and the reason of the stone (co_obj_stone_sync).
 */
function co_obj_link_put(mysqli $db, array $acc, array $in): array
{
    $type = is_string($in['type'] ?? null) ? trim($in['type']) : '';
    if (!preg_match(CO_OBJ_TYPE_RE, $type)) throw new InvalidArgumentException('bad type');
    $base = $in['base'] ?? null;
    if ($base === null && in_array($type, CO_OBJ_BASES, true)) $base = $type;
    if ($base !== null && !in_array($base, CO_OBJ_BASES, true)) throw new InvalidArgumentException('bad base');
    $rule = $in['rule'] ?? null;
    if ($rule !== null && (!is_string($rule) || !preg_match(CO_OBJ_RULE_RE, $rule))) throw new InvalidArgumentException('bad rule');
    $expect = array_key_exists('expectRev', $in) ? (int)$in['expectRev'] : null;
    $by = 'person:' . $acc['myEnv'];
    return co_obj_write($db, static function () use ($db, $acc, $in, $type, $base, $rule, $expect, $by): array {
        // the ends are checked under the lock: a deletion for good holds it until its commit, so an ordinary link never
        // starts at a stone
        $from = co_obj_resolve($db, (string)($in['from'] ?? ''));
        $remote = co_obj_remote((string)($in['to'] ?? ''));
        $to = $remote !== null ? ['addr' => $remote['addr'], 'hash' => hash('sha256', $remote['addr'])] : co_obj_resolve($db, (string)($in['to'] ?? ''));
        $stone = co_obj_is_stone($db, $from);
        if (co_obj_level($db, $acc, $from, false) < ($stone ? CO_OBJ_BOOK : CO_OBJ_FULL) || ($remote === null && co_obj_level($db, $acc, $to, false) < CO_OBJ_FULL)) throw new CoObjNotFound('not_found');
        if ($from['addr'] === $to['addr']) throw new InvalidArgumentException('a link needs two objects');
        if ($stone) {
            if (!isset(CO_OBJ_POSTHUMOUS[$type])) throw new InvalidArgumentException('a stone takes only posthumous links');
            $base = CO_OBJ_POSTHUMOUS[$type];
        }
        if (!co_obj_can_write($db, $acc, $from)) throw new CoObjForbidden('forbidden');
        $old = co_obj_q($db, 'SELECT * FROM links WHERE from_hash = ? AND to_hash = ? AND type = ? FOR UPDATE', [$from['hash'], $to['hash'], $type])[0] ?? null;
        $rev = $old ? ((int)$old['deleted'] === 1 ? 0 : (int)$old['rev']) : 0;
        if ($expect !== null && $expect !== $rev) throw new CoObjConflict('rev');
        if ($old && (int)$old['deleted'] === 0 && $old['base'] === $base && $old['rule'] === $rule && $old['state'] === 'confirmed') {
            return ['result' => 'same', 'link' => co_obj_link_view($old)];
        }
        $seq = co_obj_next_seq($db);
        if ($old) {
            // the author of a live link stays (only they may delete it); a link deleted before is set anew by this person
            co_obj_q($db, "UPDATE links SET base = ?, rule = ?, env = IF(deleted = 1, ?, env), by_who = IF(deleted = 1, ?, by_who), state = 'confirmed', deleted = 0,
                w = 1, w_utc = UTC_TIMESTAMP(3), rev = rev + 1, at_utc = IF(deleted = 1, UTC_TIMESTAMP(3), at_utc), change_seq = ?, updated_utc = UTC_TIMESTAMP(3) WHERE id = ?",
                [$base, $rule, $acc['myEnv'], $by, $seq, $old['id']]);
            $id = (string)$old['id'];
        } else {
            $id = 'lnk_' . co_obj_ulid();
            co_obj_q($db, "INSERT INTO links (id, env, from_hash, from_addr, to_hash, to_addr, type, base, by_who, rule, state, rev,
                deleted, at_utc, change_seq, updated_utc, w, w_utc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', 1, 0, UTC_TIMESTAMP(3), ?, UTC_TIMESTAMP(3), 1, UTC_TIMESTAMP(3))",
                [$id, $acc['myEnv'], $from['hash'], $from['addr'], $to['hash'], $to['addr'], $type, $base, $by, $rule, $seq]);
        }
        if ($stone) co_obj_stone_sync($db, $from);
        $l = co_obj_q($db, 'SELECT * FROM links WHERE id = ?', [$id])[0];
        return ['result' => $old ? 'updated' : 'inserted', 'link' => co_obj_link_view($l)];
    });
}

/**
 * redirect_to and reason of a stone from its posthumous links (SPEC §3.4a п. 9a.4): merged-into (reason merged) wins,
 * else the first successor; split-into alone gives the reason split and no redirect (the reader chooses). Under the lock.
 */
function co_obj_stone_sync(mysqli $db, array $r): void
{
    $by = [];
    $env = (string)co_obj_parse(co_obj_normalize($r['base']))['env'];
    foreach (co_obj_q($db, "SELECT type, to_addr FROM links WHERE from_hash = ? AND env = ? AND deleted = 0 AND state <> 'rejected'
        AND type IN ('merged-into', 'successor', 'split-into') ORDER BY at_utc, id", [co_obj_hash($r['base']), $env]) as $l) $by[$l['type']] ??= (string)$l['to_addr'];
    $to = $by['merged-into'] ?? $by['successor'] ?? null;
    $reason = isset($by['merged-into']) ? 'merged' : (isset($by['split-into']) ? 'split' : 'deleted');
    $row = co_obj_row($db, $r['base'], true);
    if (!$row || $row['state'] !== 'tombstone' || ($row['redirect_to'] === $to && $row['reason'] === $reason)) return;
    co_obj_q($db, 'UPDATE objects SET redirect_to = ?, reason = ?, rev = rev + 1, change_seq = ?, updated_utc = UTC_TIMESTAMP(3) WHERE addr_hash = ?',
        [$to, $reason, co_obj_next_seq($db), $row['addr_hash']]);
}

/**
 * A link the reader may see: not deleted, both ends at least a plate for them; else null (SPEC §3.4a п. 9.2, 9a).
 * The reader's own link (set by their environment) is a lawful path to the end they cannot open while they see the
 * other end in full: it shows the closed door or the stone's plate, so their links do not break. A posthumous link of a
 * stone (set by the stone's own environment, п. 9.5) is shown from the links level of the stone (2) and is the lawful
 * path to its target (a plate when closed); one of another environment is shown only as an ordinary link.
 */
function co_obj_link_visible(mysqli $db, array $acc, array $l, bool $showHidden = false): ?array
{
    if ((int)$l['deleted'] === 1 || (!$showHidden && co_decay_hidden($l))) return null;
    $rf = co_obj_resolve($db, (string)$l['from_addr']);
    $remote = co_obj_remote((string)$l['to_addr']);
    // External ends reveal only the supplied address, and only through the author's visible local end.
    if ($remote !== null) {
        if ((string)$l['env'] !== (string)$acc['myEnv'] || co_obj_level($db, $acc, $rf, false) < CO_OBJ_LINKS) return null;
        return ['from' => co_obj_card($db, $acc, $rf), 'to' => $remote];
    }
    $rt = co_obj_resolve($db, (string)$l['to_addr']);
    $own = (string)$l['env'] === (string)$acc['myEnv'];
    $lf = co_obj_level($db, $acc, $rf, false);
    if ($lf === CO_OBJ_NONE && !$own) return null;
    if (isset(CO_OBJ_POSTHUMOUS[(string)$l['type']]) && $rf !== null && $rf['addr'] === $rf['base'] && (string)$l['env'] === $rf['env']
        && co_obj_is_stone($db, $rf)) {
        if ($lf < CO_OBJ_LINKS) return null;
        $lt = co_obj_level($db, $acc, $rt, true);
    } else {
        $lt = co_obj_level($db, $acc, $rt, false);
        if ($own && $lf >= CO_OBJ_FULL && $lt === CO_OBJ_NONE) $lt = co_obj_level($db, $acc, $rt, true);
        elseif ($own && $lt >= CO_OBJ_FULL && $lf === CO_OBJ_NONE) $lf = co_obj_level($db, $acc, $rf, true);
    }
    if ($lf === CO_OBJ_NONE || $lt === CO_OBJ_NONE) return null;
    return ['from' => co_obj_card($db, $acc, $rf, null, $lf, true), 'to' => co_obj_card($db, $acc, $rt, null, $lt, true)];
}

/** obj_link_confirm / obj_link_reject (state confirmed | rejected) and obj_link_delete (only the one who set it). */
function co_obj_link_change(mysqli $db, array $acc, string $id, string $what, ?int $expect): array
{
    if (!preg_match('/^lnk_[0-9A-Z]{26}$/', $id)) throw new CoObjNotFound('not_found');
    return co_obj_write($db, static function () use ($db, $acc, $id, $what, $expect): array {
        $l = co_obj_q($db, 'SELECT * FROM links WHERE id = ? FOR UPDATE', [$id])[0] ?? null;
        if (!$l || co_obj_link_visible($db, $acc, $l, true) === null) throw new CoObjNotFound('not_found');
        if ($expect !== null && $expect !== (int)$l['rev']) throw new CoObjConflict('rev');
        if ($what === 'delete') {
            if ($l['by_who'] !== 'person:' . $acc['myEnv']) throw new CoObjForbidden('forbidden');
            co_obj_q($db, 'UPDATE links SET deleted = 1, rev = rev + 1, change_seq = ?, updated_utc = UTC_TIMESTAMP(3) WHERE id = ?', [co_obj_next_seq($db), $id]);
        } else {
            // confirming and rejecting is for a person who may write the "from" end
            if (!co_obj_can_write($db, $acc, co_obj_resolve($db, (string)$l['from_addr']))) throw new CoObjForbidden('forbidden');
            if ($l['state'] === $what) return ['result' => 'same', 'link' => co_obj_link_view($l)];
            // F16c: a person's yes lifts the weight of the link to 1 (SPEC §3.4a п. 3.7); a no leaves it
            co_obj_q($db, 'UPDATE links SET state = ?, w = ?, hidden_since = NULL, budget_hidden = 0, w_utc = UTC_TIMESTAMP(3), rev = rev + 1, change_seq = ?, updated_utc = UTC_TIMESTAMP(3) WHERE id = ?', [$what, $what === 'confirmed' ? 1 : 0, co_obj_next_seq($db), $id]);
        }
        $from = co_obj_resolve($db, (string)$l['from_addr']);
        if (co_obj_is_stone($db, $from)) co_obj_stone_sync($db, $from);
        return ['result' => 'updated', 'link' => co_obj_link_view(co_obj_q($db, 'SELECT * FROM links WHERE id = ?', [$id])[0])];
    });
}

const CO_OBJ_SCAN_MAX = 2000;
const CO_OBJ_ABOUT_NEXT = 10;

/**
 * obj_links: links of an object the reader can see (dir out | in | both, base), each with the card of the other end at
 * the reader's level, in change order. Rejected links come with their state (the person's no is kept, so a rule does not
 * offer it again). Needs level 2 on the object: a plate shows no links. A stone (F16b-2) has only its posthumous links
 * (out); the links of others pointing at it are listed with those objects.
 * F16b-1: paged - visibility is checked before the limit; pass cursor back as `after` for the next page while more is
 * true. At most CO_OBJ_SCAN_MAX rows are looked at per call (then more, with the cursor of the last row looked at).
 */
function co_obj_links(mysqli $db, array $acc, string $addr, string $dir = 'both', ?string $base = null, int $limit = 200, int $after = 0, bool $showHidden = false): array
{
    $r = co_obj_resolve($db, $addr);
    if (co_obj_level($db, $acc, $r) < CO_OBJ_LINKS) throw new CoObjNotFound('not_found');
    $limit = max(1, min(500, $limit));
    if (co_obj_is_stone($db, $r)) {
        if ($dir === 'in' || $r['addr'] !== $r['base']) return ['addr' => $r['addr'], 'links' => [], 'cursor' => max(0, $after), 'more' => false];
        $dir = 'out';
        $where = "from_hash = ? AND type IN ('" . implode("', '", array_keys(CO_OBJ_POSTHUMOUS)) . "')";
    } else {
        $where = match ($dir) {
            'out' => 'from_hash = ?',
            'in' => 'to_hash = ?',
            default => '(from_hash = ? OR to_hash = ?)',
        };
    }
    $args = $dir === 'out' || $dir === 'in' ? [$r['hash']] : [$r['hash'], $r['hash']];
    if ($base !== null) {
        $where .= ' AND base = ?';
        $args[] = $base;
    }
    $out = [];
    $after = max(0, $after);
    $scan = $after;     // change_seq of the last row looked at
    $cursor = $after;   // change_seq of the last link returned: hidden rows give no sequence numbers away
    $scanned = 0;
    while (true) {
        $batch = min(200, CO_OBJ_SCAN_MAX - $scanned);
        $rows = co_obj_q($db, "SELECT * FROM links WHERE $where AND deleted = 0 AND change_seq > ? ORDER BY change_seq LIMIT " . ($batch + 1),
            array_merge($args, [$scan]));
        foreach (array_slice($rows, 0, $batch) as $i => $l) {
            $scanned++;
            $scan = (int)$l['change_seq'];
            $v = co_obj_link_visible($db, $acc, $l, $showHidden);
            if ($v === null) continue;
            // F17a.3: what this reader may do with the link, so that the screen of links offers only that: answer a proposal
            // (confirm / refuse: write on the "from" end) and delete it (only the one who set it)
            $out[] = co_obj_link_view($l) + ['dir' => $l['from_hash'] === $r['hash'] ? 'out' : 'in',
                'other' => $l['from_hash'] === $r['hash'] ? $v['to'] : $v['from'],
                'mayDecide' => ($rf = co_obj_resolve($db, (string)$l['from_addr'])) !== null && co_obj_can_write($db, $acc, $rf),
                'mayDelete' => (string)$l['by_who'] === 'person:' . $acc['myEnv']];
            $cursor = $scan;
            if (count($out) >= $limit) {
                // more only for a visible link left in this batch (or rows past it, unknown yet)
                foreach (array_slice($rows, $i + 1, $batch - $i - 1) as $n) {
                    if (co_obj_link_visible($db, $acc, $n, $showHidden) !== null) return ['addr' => $r['addr'], 'links' => $out, 'cursor' => $cursor, 'more' => true];
                }
                return ['addr' => $r['addr'], 'links' => $out, 'cursor' => $cursor, 'more' => count($rows) > $batch];
            }
        }
        if (count($rows) <= $batch) break;
        // the scan limit: the cursor has to move past the hidden rows looked at, or the next page would see them again
        if ($scanned >= CO_OBJ_SCAN_MAX) return ['addr' => $r['addr'], 'links' => $out, 'cursor' => $scan, 'more' => true];
    }
    return ['addr' => $r['addr'], 'links' => $out, 'cursor' => $cursor, 'more' => false];
}

/**
 * obj_about (F16b-1, SPEC §3.4a п. 11.3) - "everything about X" one or two steps along the links: the card of X
 * (co_obj_describe), its visible links with the other ends as cards, and with depth 2 the links of up to
 * CO_OBJ_ABOUT_NEXT neighbours the reader sees in full (not back to X or to a card already given). Each step only what
 * the reader may see; cards, not texts.
 */
function co_obj_about(mysqli $db, array $acc, string $addr, int $depth = 1, int $limit = 30, bool $showHidden = false): array
{
    try { $addr = co_obj_normalize($addr); } catch (InvalidArgumentException) { throw new CoObjNotFound('not_found'); }
    if (($remote = co_obj_remote($addr)) !== null) return $remote;
    $depth = max(1, min(2, $depth));
    $limit = max(1, min(100, $limit));
    $card = co_obj_describe($db, $acc, co_obj_resolve($db, $addr));
    $first = $card['level'] >= CO_OBJ_LINKS ? co_obj_links($db, $acc, $card['addr'], 'both', null, $limit, 0, $showHidden) : ['links' => [], 'more' => false];
    $res = ['card' => $card, 'links' => array_map('co_obj_about_link', $first['links']), 'more' => $first['more']];
    if ($depth === 1) return $res + ['types' => co_obj_types_for($db, $res)];
    $seen = [$card['addr'] => true];
    foreach ($first['links'] as $l) $seen[$l['other']['addr']] = true;
    $next = [];
    foreach ($first['links'] as $l) {
        $o = $l['other'];
        if (count($next) >= CO_OBJ_ABOUT_NEXT || $o['level'] < CO_OBJ_FULL || isset($next[$o['addr']])) continue;
        try {
            $page = co_obj_links($db, $acc, $o['addr'], 'both', null, $limit, 0, $showHidden);
        } catch (CoObjNotFound) {
            continue;
        }
        $ls = [];
        foreach ($page['links'] as $l2) {
            if (!isset($seen[$l2['other']['addr']])) $ls[] = co_obj_about_link($l2);
        }
        $next[$o['addr']] = ['addr' => $o['addr'], 'links' => $ls, 'more' => $page['more']];
    }
    $res['next'] = array_values($next);
    return $res + ['types' => co_obj_types_for($db, $res)];
}

/** A link of obj_about: what the agent needs, the other end as its card. */
function co_obj_about_link(array $l): array
{
    return ['id' => $l['id'], 'dir' => $l['dir'], 'type' => $l['type'], 'base' => $l['base'], 'state' => $l['state'],
        'by' => $l['by'], 'at' => $l['at'], 'w' => $l['w'] ?? null, 'other' => $l['other']];
}

/**
 * The reader of an agent job (F16b-1, db.php host ops obj_job_get / obj_job_about): the job's own environment from its
 * row (never from the caller), never the owner's admin role (SPEC §3.4a п. 9a.2a); a restricted job sees only its own
 * chat and its messages (п. 9.4). An unknown or finished job is refused (co_app_job).
 */
function co_obj_job_acc(mysqli $db, array $in): array
{
    require_once __DIR__ . '/apps-lib.php';
    $job = co_app_job($db, $in);
    return ['myEnv' => $job['env'], 'admin' => false, 'scopeChat' => $job['restricted'] ? $job['chatId'] : null];
}

/**
 * obj_changes: list(prefix, since) of the reader's own environment for its indexer - links (deleted ones too) and object
 * rows (tombstones, marks) with change_seq > since, in commit order; cursor = the last change_seq returned. Only one's own
 * environment (no exception for the owner of the installation: secret names of others stay out). A link whose other end
 * the reader can no longer see (secret, unshared, erased) comes as a bare deletion {id, deleted} without addresses, like every deleted link.
 */
function co_obj_changes(mysqli $db, array $acc, ?string $env, int $since, string $prefix = '', int $limit = 200): array
{
    $env = $env ?? (string)$acc['myEnv'];
    if ($env !== (string)$acc['myEnv']) throw new CoObjForbidden('forbidden');
    $limit = max(1, min(1000, $limit));
    // a prefix is a full address (normalized) or a raw ASCII start of one ("aiwb://owner/co/chat/CHAT-1/msg")
    if ($prefix !== '') {
        try {
            $prefix = co_obj_normalize($prefix);
        } catch (InvalidArgumentException) {
            if (!preg_match('#^aiwb://[!-~]*$#', $prefix) || strlen($prefix) > CO_OBJ_MAX_LEN) throw new InvalidArgumentException('bad prefix');
        }
    }
    $like = co_obj_like($prefix) . '%';
    co_obj_lock($db);
    try {
        [$links, $objs] = co_obj_changes_read($db, $env, $since, $like, $limit);
    } finally {
        co_obj_unlock($db);
    }
    return co_obj_changes_page($db, $acc, $env, $since, $links, $objs, $limit);
}

/** Both tables of the change list; only under co_obj_lock (writers hold it until their commit). */
function co_obj_changes_read(mysqli $db, string $env, int $since, string $like, int $limit): array
{
    $links = co_obj_q($db, 'SELECT * FROM links WHERE env = ? AND change_seq > ? AND from_addr LIKE ? ORDER BY change_seq LIMIT ' . ($limit + 1), [$env, $since, $like]);
    $objs = co_obj_q($db, 'SELECT addr, kind, fn, state, secret, rev, born_utc, died_utc, died_by, reason, change_seq FROM objects
        WHERE env = ? AND change_seq > ? AND addr LIKE ? ORDER BY change_seq LIMIT ' . ($limit + 1), [$env, $since, $like]);
    return [$links, $objs];
}

function co_obj_changes_page(mysqli $db, array $acc, string $env, int $since, array $links, array $objs, int $limit): array
{
    $all = [];
    foreach ($links as $l) {
        $all[] = [(int)$l['change_seq'], ['link' => (int)$l['deleted'] === 1 || co_obj_link_visible($db, $acc, $l) === null
            ? ['id' => $l['id'], 'deleted' => true] : co_obj_link_view($l)]];
    }
    foreach ($objs as $o) $all[] = [(int)$o['change_seq'], ['object' => ['addr' => $o['addr'], 'kind' => $o['kind'],
        'fn' => $o['state'] === 'erased' ? '' : $o['fn'], 'state' => $o['state'], 'secret' => (int)$o['secret'] === 1, 'rev' => (int)$o['rev'],
        'born' => $o['born_utc'], 'died' => $o['died_utc'], 'diedBy' => $o['died_by'], 'reason' => $o['reason']]]];
    usort($all, static fn(array $a, array $b): int => $a[0] <=> $b[0]);
    $more = count($all) > $limit;
    $all = array_slice($all, 0, $limit);
    return ['env' => $env, 'items' => array_column($all, 1), 'cursor' => $all ? end($all)[0] : $since, 'more' => $more];
}

/**
 * Gives every link touching one of the addresses (or an address under it: messages of a chat) a new change_seq, so the
 * indexers of all environments see that its visibility changed (a bare deletion now, or the link again). Under co_obj_lock.
 */
function co_obj_touch_links(mysqli $db, array $addrs): void
{
    foreach ($addrs as $a) {
        $h = co_obj_hash($a);
        $p = co_obj_like($a);
        $ids = co_obj_q($db, 'SELECT id FROM links WHERE from_hash = ? OR to_hash = ? OR from_addr LIKE ? OR to_addr LIKE ? FOR UPDATE',
            [$h, $h, $p . '/%', $p . '/%']);
        foreach ($ids as $l) {
            co_obj_q($db, 'UPDATE links SET change_seq = ?, updated_utc = UTC_TIMESTAMP(3) WHERE id = ?', [co_obj_next_seq($db), $l['id']]);
        }
    }
}

/** obj_secret: the owner's environment marks its chat or project "secret" (level 0 for everyone else) or clears it. */
function co_obj_set_secret(mysqli $db, array $acc, string $addr, bool $on): array
{
    return co_obj_write($db, static function () use ($db, $acc, $addr, $on): array {
        $r = co_obj_resolve($db, $addr);
        if (co_obj_level($db, $acc, $r) < CO_OBJ_FULL) throw new CoObjNotFound('not_found');
        if ($r['kind'] === 'message') throw new InvalidArgumentException('a chat or a project');
        if ((string)$acc['myEnv'] !== $r['env']) throw new CoObjForbidden('forbidden');
        $row = co_obj_row($db, $r['addr'], true);
        if ($row && (int)$row['secret'] === ($on ? 1 : 0)) return ['result' => 'same', 'secret' => $on];
        $seq = co_obj_next_seq($db);
        if ($row) {
            co_obj_q($db, 'UPDATE objects SET secret = ?, rev = rev + 1, change_seq = ?, updated_utc = UTC_TIMESTAMP(3) WHERE addr_hash = ?', [$on ? 1 : 0, $seq, $r['hash']]);
        } else {
            // a live object's card is built from its own row: the objects row only carries the mark (fn stays empty)
            co_obj_q($db, "INSERT INTO objects (addr_hash, addr, env, kind, fn, state, secret, rev, card_json, change_seq, updated_utc)
                VALUES (?, ?, ?, ?, '', 'live', ?, 1, '{}', ?, UTC_TIMESTAMP(3))", [$r['hash'], $r['addr'], $r['env'], $r['kind'], $on ? 1 : 0, $seq]);
        }
        co_obj_touch_object($db, $r);
        return ['result' => 'updated', 'secret' => $on];
    });
}

/** The links of the object, and for a project those of its chats and of their stones, change visibility for others. */
function co_obj_touch_object(mysqli $db, array $r): void
{
    $touch = [$r['addr']];
    if ($r['kind'] === 'project') {
        foreach (co_obj_q($db, 'SELECT chat_id FROM chats WHERE project_id = ?', [$r['projectId']]) as $c) $touch[] = co_obj_chat_addr($r['env'], (string)$c['chat_id']);
        // and the stones of its chats deleted for good (their plates follow the mark of the project, §11.28)
        foreach (co_obj_q($db, "SELECT addr FROM objects WHERE env = ? AND kind = 'chat' AND state = 'tombstone'
            AND JSON_UNQUOTE(JSON_EXTRACT(card_json, '$.project')) = ?", [$r['env'], $r['projectId']]) as $o) $touch[] = (string)$o['addr'];
    }
    co_obj_touch_links($db, $touch);
}

/**
 * obj_level (F16b-2, SPEC §3.4a п. 9a.2): the owner's environment raises the level of its chat or project (a project:
 * also its chats and their stones) for one member of the household or for all ('*') - 1 plate, 2 links, 3 book - or
 * takes the raise away (0). A raise is a permission on the address; "secret" and a restricted job still give nothing,
 * and it never gives the full level (that is a share).
 */
function co_obj_set_level(mysqli $db, array $acc, string $addr, string $who, int $level): array
{
    if ($level < CO_OBJ_NONE || $level > CO_OBJ_BOOK) throw new InvalidArgumentException('level 0-3');
    if ($who !== '*' && !preg_match('/^[a-z0-9-]{1,40}$/', $who)) throw new InvalidArgumentException('bad env');
    return co_obj_write($db, static function () use ($db, $acc, $addr, $who, $level): array {
        $r = co_obj_resolve($db, $addr);
        if (co_obj_level($db, $acc, $r, false) < CO_OBJ_BOOK) throw new CoObjNotFound('not_found');
        if ($r['kind'] === 'message') throw new InvalidArgumentException('a chat or a project');
        if ((string)$acc['myEnv'] !== $r['env']) throw new CoObjForbidden('forbidden');
        if ($who === $r['env'] || ($who !== '*' && !co_obj_member($db, $who))) throw new InvalidArgumentException('not another member');
        $row = co_obj_row($db, $r['addr'], true);
        $card = co_obj_card_json($row);
        $raise = is_array($card['raise'] ?? null) ? $card['raise'] : [];
        if ((int)($raise[$who] ?? 0) === $level) return ['result' => 'same', 'who' => $who, 'level' => $level];
        if ($level === CO_OBJ_NONE) unset($raise[$who]);
        else $raise[$who] = $level;
        if ($raise) $card['raise'] = $raise;
        else unset($card['raise']);
        $json = $card ? json_encode($card, JSON_UNESCAPED_UNICODE) : '{}';
        $seq = co_obj_next_seq($db);
        if ($row) {
            co_obj_q($db, 'UPDATE objects SET card_json = ?, rev = rev + 1, change_seq = ?, updated_utc = UTC_TIMESTAMP(3) WHERE addr_hash = ?', [$json, $seq, $r['hash']]);
        } else {
            co_obj_q($db, "INSERT INTO objects (addr_hash, addr, env, kind, fn, state, secret, rev, card_json, change_seq, updated_utc)
                VALUES (?, ?, ?, ?, '', 'live', 0, 1, ?, ?, UTC_TIMESTAMP(3))", [$r['hash'], $r['addr'], $r['env'], $r['kind'], $json, $seq]);
        }
        co_obj_touch_object($db, $r);
        return ['result' => 'updated', 'who' => $who, 'level' => $level];
    });
}

/**
 * The tombstone of a chat deleted for good (SPEC §3.4a п. 9a.5, 9a.8). Called inside the caller's transaction before the
 * chat's rows are deleted, with co_obj_lock held: mode 'plate' keeps the plate (kind, fn, born, died, reason) for the
 * environments that could read the chat right before (owner + shares); 'erase' keeps only the ban on the address. The
 * secret mark of the chat or its project stays with the stone, and so does a level the owner raised on the chat.
 * Ordinary links from the chat and its messages are deleted with it; with 'plate' its posthumous links (CO_OBJ_POSTHUMOUS,
 * F16b-2) that a person of the chat's environment set (confirmed, by person:<env>) stay as links of the stone and set its
 * redirect_to; proposed ones, those of agents and rules and of other environments go with the chat (п. 9a.5-9a.6). Links of other objects pointing at it stay and show the
 * stone by the reader's level.
 */
function co_obj_tombstone_chat(mysqli $db, string $chatId, string $mode, string $by): ?string
{
    $c = co_obj_q($db, 'SELECT c.project_id, c.title, c.created_utc, p.env FROM chats c JOIN projects p ON p.project_id = c.project_id WHERE c.chat_id = ?', [$chatId])[0] ?? null;
    if (!$c || (string)$c['env'] === '') return null;
    $env = (string)$c['env'];
    $addr = co_obj_chat_addr($env, $chatId);
    $hash = co_obj_hash($addr);
    $erase = $mode === 'erase';
    // readers by the way they could read: a share of the chat itself goes with the chat, a share of the project is
    // checked again on every read (a later revocation takes the plate away, SPEC §3.4a п. 9a.2)
    $readers = [$env];
    $viaProject = [];
    foreach (co_obj_q($db, "SELECT kind, env, role FROM shares WHERE (kind = 'chat' AND target_id = ?) OR (kind = 'project' AND target_id = ?)
        ORDER BY kind = 'project'", [$chatId, $c['project_id']]) as $s) {
        if (!share_can((string)$s['role'], 'read') || in_array($s['env'], $readers, true)) continue;
        $readers[] = (string)$s['env'];
        if ($s['kind'] === 'project') $viaProject[] = (string)$s['env'];
    }
    $old = co_obj_q($db, 'SELECT secret, card_json FROM objects WHERE addr_hash = ? FOR UPDATE', [$hash])[0] ?? null;
    $proj = co_obj_q($db, 'SELECT secret FROM objects WHERE addr_hash = ?', [co_obj_hash(co_obj_project_addr($env, (string)$c['project_id']))])[0] ?? null;
    $secret = ($old && (int)$old['secret'] === 1) || ($proj && (int)$proj['secret'] === 1) ? 1 : 0;
    $state = $erase ? 'erased' : 'tombstone';
    $stoneCard = ['readers' => $readers, 'viaProject' => $viaProject, 'project' => (string)$c['project_id']];
    $raise = co_obj_card_json($old)['raise'] ?? null;
    if (is_array($raise) && $raise) $stoneCard['raise'] = $raise;
    $card = $erase ? '{}' : json_encode($stoneCard, JSON_UNESCAPED_UNICODE);
    $fn = $erase ? '' : mb_substr((string)$c['title'], 0, 300);
    co_obj_q($db, "INSERT INTO objects (addr_hash, addr, env, kind, fn, state, class, secret, rev, born_utc, died_utc, died_by, reason, redirect_to, card_json, change_seq, updated_utc)
        VALUES (?, ?, ?, 'chat', ?, ?, 'private', ?, 1, ?, UTC_TIMESTAMP(3), ?, 'deleted', NULL, ?, ?, UTC_TIMESTAMP(3))
        ON DUPLICATE KEY UPDATE fn = VALUES(fn), state = VALUES(state), secret = VALUES(secret), rev = rev + 1, born_utc = VALUES(born_utc),
        died_utc = VALUES(died_utc), died_by = VALUES(died_by), reason = 'deleted', redirect_to = NULL, card_json = VALUES(card_json),
        change_seq = VALUES(change_seq), updated_utc = VALUES(updated_utc)",
        [$hash, $addr, $env, $fn, $state, $secret, $c['created_utc'], mb_substr($by, 0, 200), $card, co_obj_next_seq($db)]);
    $p = co_obj_like($addr);
    foreach (co_obj_q($db, "SELECT id, env, from_hash, type, base, by_who, state FROM links WHERE deleted = 0 AND (from_hash = ? OR from_addr LIKE ? OR from_addr LIKE ? OR from_addr LIKE ?) FOR UPDATE",
        [$hash, $p . '/%', $p . '@%', $p . '#%']) as $l) {
        if (!$erase && $l['from_hash'] === $hash && isset(CO_OBJ_POSTHUMOUS[(string)$l['type']]) && (string)$l['env'] === $env
            && $l['state'] === 'confirmed' && $l['by_who'] === 'person:' . $env) {
            // a posthumous link of the chat stays with the stone, its base set by its type (п. 9a.4)
            if ($l['base'] !== CO_OBJ_POSTHUMOUS[(string)$l['type']]) {
                co_obj_q($db, 'UPDATE links SET base = ?, rev = rev + 1, change_seq = ?, updated_utc = UTC_TIMESTAMP(3) WHERE id = ?',
                    [CO_OBJ_POSTHUMOUS[(string)$l['type']], co_obj_next_seq($db), $l['id']]);
            }
            continue;
        }
        co_obj_q($db, 'UPDATE links SET deleted = 1, rev = rev + 1, change_seq = ?, updated_utc = UTC_TIMESTAMP(3) WHERE id = ?', [co_obj_next_seq($db), $l['id']]);
    }
    if (!$erase) co_obj_stone_sync($db, ['base' => $addr]);
    // links of others pointing at it now show the stone (or nothing): their indexers learn it from the change list
    co_obj_touch_links($db, [$addr]);
    return $state;
}

/** SPEC §3.4a п. 9a.9: chat ids whose address has a tombstone (or only the ban) - a re-import does not bring them back. */
function co_obj_dead_chats(mysqli $db, array $envByChat): array
{
    if (!$envByChat) return [];
    $hashes = [];
    foreach ($envByChat as $chatId => $env) $hashes[co_obj_hash(co_obj_chat_addr((string)$env, (string)$chatId))] = (string)$chatId;
    $rows = co_obj_q($db, "SELECT addr_hash FROM objects WHERE state <> 'live' AND addr_hash IN (" . implode(',', array_fill(0, count($hashes), '?')) . ')', array_keys($hashes));
    return array_values(array_map(static fn(array $r): string => $hashes[$r['addr_hash']], $rows));
}

/** An event's chat that is not in the database but has a stone (the events of a chat deleted for good stay out). */
function co_obj_dead_chat_id(mysqli $db, string $chatId): bool
{
    static $seen = [];
    if (array_key_exists($chatId, $seen)) return $seen[$chatId];
    if (co_obj_q($db, 'SELECT 1 FROM chats WHERE chat_id = ?', [$chatId])) return $seen[$chatId] = false;
    return $seen[$chatId] = (bool)co_obj_q($db, "SELECT 1 FROM objects WHERE kind = 'chat' AND state <> 'live' AND addr LIKE ? LIMIT 1",
        ['aiwb://%/co/chat/' . co_obj_like($chatId)]);
}
