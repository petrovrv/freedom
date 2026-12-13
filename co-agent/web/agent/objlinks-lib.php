<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// objlinks-lib.php (schema 30, Freedom F16c, SPEC §3.4a п. 3.6-3.7, 4.4, 9a): the secretary proposes links, the weight of a
// link, and "everything about X" along the links.
//  - co_obj_secretary_chat: after the protocol of a chat the secretary writes proposed links (by = secretary, state proposed,
//    w 0.5) from what the server knows: the parent chat of a subtask (job_stats.parent_chat_id) and chats of the same project
//    that share rare words with this chat's summary. Only objects the chat's own environment sees in full, never "secret"
//    ones, never a chat or project somebody else can read (a family room, any share), never a pair that already has a link in
//    any state (a person's "no" stays: no row is ever revived). Nothing of the home (mail) is known here: those links live
//    at the home keeper (п. 4.2).
//  - weight w: a person's confirmation lifts it to 1, a click through the link by the person who owns it adds CO_OBJ_W_STEP
//    (co_obj_link_use, a user op - never an agent), cron fades proposed links nobody used (co_obj_links_fade); confirmed ones
//    stay. The weight never bumps change_seq.
//  - co_obj_search (host op obj_job_search): the card, the links of this keeper the reader may see (rejected ones left out,
//    heaviest first) and the home keepers the agent asks itself (п. 4.4: the digest is the agent's, not the server's).
declare(strict_types=1);
require_once __DIR__ . '/objstore-lib.php';

const CO_OBJ_W_PROPOSED = 0.5;
const CO_OBJ_W_STEP = 0.15;
const CO_OBJ_W_FADE_DAYS = 7;
const CO_OBJ_W_FADE_STEP = 0.1;
const CO_OBJ_W_FLOOR = 0.1;
const CO_OBJ_SECRETARY_RULES = ['secretary.subtask', 'secretary.related-chat'];
const CO_OBJ_SECRETARY_MAX_PER_CHAT = 10;   // proposed links of the secretary that start at one chat
const CO_OBJ_SECRETARY_MAX_PER_RUN = 4;

/** Is the object (or the folder it lives in) marked "secret"? */
function co_obj_secret_marked(mysqli $db, array $r): bool
{
    $row = co_obj_row($db, $r['base']);
    if ($row !== null && (int)$row['secret'] === 1) return true;
    if ($r['kind'] !== 'project' && ($r['projectId'] ?? '') !== '') {
        $prow = co_obj_row($db, co_obj_project_addr((string)$r['env'], (string)$r['projectId']));
        if ($prow !== null && (int)$prow['secret'] === 1) return true;
    }
    return false;
}

/** May the secretary touch this chat at all: a live chat of one person, not secret, not shared, not a family room. */
function co_obj_secretary_private(mysqli $db, ?array $r): bool
{
    if ($r === null || !$r['live'] || $r['kind'] !== 'chat' || co_obj_is_stone($db, $r)) return false;
    if (co_obj_secret_marked($db, $r)) return false;
    require_once __DIR__ . '/dossier-lib.php';
    require_once __DIR__ . '/family-lib.php';
    return !co_dossier_shared($db, (string)$r['projectId'], (string)$r['chatId']) && co_family_chat($db, (string)$r['chatId']) === null;
}

/**
 * The links the secretary would propose from $chatId: [{to, type, rule}] (addresses of chats of the same environment).
 * Facts only: the subtask parent, then chats of the same project that share at least three rare words (or two entries of
 * the protocol) with the summary and title of this one.
 */
function co_obj_secretary_candidates(mysqli $db, array $from): array
{
    $env = (string)$from['env'];
    $chatId = (string)$from['chatId'];
    $out = [];
    $parents = co_obj_q($db, 'SELECT DISTINCT parent_chat_id FROM job_stats WHERE chat_id = ? AND parent_chat_id IS NOT NULL AND parent_chat_id <> ? LIMIT 3', [$chatId, $chatId]);
    foreach ($parents as $p) {
        if (co_db_id_ok((string)$p['parent_chat_id'])) {
            $out[] = ['to' => co_obj_chat_addr($env, (string)$p['parent_chat_id']), 'type' => 'co.subtask-of', 'base' => 'part-of', 'rule' => 'secretary.subtask'];
        }
    }
    require_once __DIR__ . '/dossier-lib.php';
    $c = co_obj_q($db, 'SELECT title, summary FROM chats WHERE chat_id = ?', [$chatId])[0] ?? null;
    $q = trim((string)($c['title'] ?? '') . ' ' . (string)($c['summary'] ?? ''));
    if ($q !== '' && (string)$from['projectId'] !== '') {
        $hits = co_related($db, $env, $q, $chatId, false, 12, (string)$from['projectId'], $env)['hits'] ?? [];
        $by = [];
        foreach ($hits as $h) {
            $b = &$by[(string)$h['chatId']];
            $b = ['n' => ($b['n'] ?? 0) + 1, 'rare' => max((int)($b['rare'] ?? 0), (int)$h['rare']), 'score' => ($b['score'] ?? 0) + (float)$h['score']];
            unset($b);
        }
        uasort($by, static fn(array $a, array $b): int => $b['score'] <=> $a['score']);
        foreach ($by as $id => $b) {
            if ($b['rare'] >= 3 || ($b['n'] >= 2 && $b['rare'] >= 2)) {
                $out[] = ['to' => co_obj_chat_addr($env, (string)$id), 'type' => 'related', 'base' => 'related', 'rule' => 'secretary.related-chat'];
            }
            if (count($out) >= 2 * CO_OBJ_SECRETARY_MAX_PER_RUN) break;
        }
    }
    return $out;
}

/**
 * The secretary's proposals for one chat (SPEC §3.4a п. 3.6, F16c). Idempotent: a pair of chats that has any link row
 * (either direction, any type or state, deleted too) is left alone, so a rejected link never comes back and the same
 * proposal is never written twice. Returns {added: [link ids], skipped: reason|null}.
 */
function co_obj_secretary_chat(mysqli $db, string $chatId): array
{
    $row = co_obj_q($db, 'SELECT p.env FROM chats c JOIN projects p ON p.project_id = c.project_id WHERE c.chat_id = ?', [$chatId])[0] ?? null;
    if ($row === null) return ['added' => [], 'skipped' => 'no chat'];
    $env = (string)$row['env'];
    $acc = ['myEnv' => $env, 'admin' => false];
    $from = co_obj_resolve($db, co_obj_chat_addr($env, $chatId));
    if (!co_obj_secretary_private($db, $from) || co_obj_level($db, $acc, $from, false) < CO_OBJ_FULL) return ['added' => [], 'skipped' => 'chat is not private to its person'];
    $count = static fn(): int => (int)(co_obj_q($db, "SELECT COUNT(*) AS n FROM links WHERE from_hash = ? AND by_who = 'secretary' AND state = 'proposed' AND deleted = 0", [$from['hash']])[0]['n'] ?? 0);
    if ($count() >= CO_OBJ_SECRETARY_MAX_PER_CHAT) return ['added' => [], 'skipped' => 'limit'];   // before the expensive search for candidates
    $cands = co_obj_secretary_candidates($db, $from);
    if (!$cands) return ['added' => [], 'skipped' => null];
    return co_obj_write($db, static function () use ($db, $acc, $env, $from, $cands, $count): array {
        $have = $count();
        $added = [];
        foreach ($cands as $c) {
            if ($have >= CO_OBJ_SECRETARY_MAX_PER_CHAT || count($added) >= CO_OBJ_SECRETARY_MAX_PER_RUN) break;
            $to = co_obj_resolve($db, $c['to']);
            if ($to === null || $to['addr'] === $from['addr'] || (string)$to['env'] !== $env
                || !co_obj_secretary_private($db, $to)
                || co_obj_level($db, $acc, $to, false) < CO_OBJ_FULL) continue;
            if (co_obj_q($db, 'SELECT 1 FROM links WHERE (from_hash = ? AND to_hash = ?) OR (from_hash = ? AND to_hash = ?) LIMIT 1',
                [$from['hash'], $to['hash'], $to['hash'], $from['hash']])) continue;
            $id = 'lnk_' . co_obj_ulid();
            co_obj_q($db, "INSERT INTO links (id, env, from_hash, from_addr, to_hash, to_addr, type, base, by_who, rule, state, rev, deleted,
                at_utc, change_seq, updated_utc, w, w_utc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'secretary', ?, 'proposed', 1, 0,
                UTC_TIMESTAMP(3), ?, UTC_TIMESTAMP(3), ?, UTC_TIMESTAMP(3))",
                [$id, $env, $from['hash'], $from['addr'], $to['hash'], $to['addr'], $c['type'], $c['base'], $c['rule'], co_obj_next_seq($db), CO_OBJ_W_PROPOSED]);
            $added[] = $id;
            $have++;
        }
        return ['added' => $added, 'skipped' => null];
    });
}

/**
 * The secretary for the cron: a failure is logged and swallowed (the cursor of the protocol has already moved, a chat's
 * batch must not fail because of a proposal). Returns the result of co_obj_secretary_chat or {added: [], skipped: 'error: ...'}.
 */
function co_obj_secretary_safe(mysqli $db, string $chatId): array
{
    try {
        return co_obj_secretary_chat($db, $chatId);
    } catch (Throwable $e) {
        fwrite(STDERR, 'secretary links ' . $chatId . ': ' . $e->getMessage() . "\n");
        return ['added' => [], 'skipped' => 'error: ' . $e->getMessage()];
    }
}

/**
 * A click through a link by the person who owns it (SPEC §3.4a п. 3.7): proposed links between the two objects, set by the
 * reader's own environment and visible to them, gain CO_OBJ_W_STEP (up to 1; a confirmed link already weighs 1, a rejected
 * one is not touched). User op only - an agent's use never comes here. Returns {raised: n}.
 */
function co_obj_link_use(mysqli $db, array $acc, string $a, string $b): array
{
    $ra = co_obj_resolve($db, $a);
    $rb = co_obj_resolve($db, $b);
    if ($ra === null || $rb === null) throw new CoObjNotFound('not_found');
    $raised = 0;
    foreach (co_obj_q($db, "SELECT * FROM links WHERE env = ? AND state = 'proposed' AND deleted = 0 AND w < 1
        AND ((from_hash = ? AND to_hash = ?) OR (from_hash = ? AND to_hash = ?))", [(string)$acc['myEnv'], $ra['hash'], $rb['hash'], $rb['hash'], $ra['hash']]) as $l) {
        if (co_obj_link_visible($db, $acc, $l) === null) continue;
        co_obj_q($db, "UPDATE links SET w = LEAST(1, w + ?), w_utc = UTC_TIMESTAMP(3) WHERE id = ? AND state = 'proposed'", [CO_OBJ_W_STEP, $l['id']]);
        $raised++;
    }
    return ['raised' => $raised];
}

/**
 * Cron, softly: a proposed link whose weight has not moved for CO_OBJ_W_FADE_DAYS loses CO_OBJ_W_FADE_STEP (not below
 * CO_OBJ_W_FLOOR); nothing is deleted, confirmed and rejected links keep their weight. Throttled to once a day by meta.
 */
function co_obj_links_fade(mysqli $db, bool $force = false): int
{
    // the day is taken atomically: of two runs at once only the one whose UPDATE changes the row fades the links
    $db->query("INSERT IGNORE INTO meta (k, v) VALUES ('obj_links_fade_utc', '1970-01-01 00:00:00')");
    $now = gmdate('Y-m-d H:i:s');
    $st = $db->prepare("UPDATE meta SET v = ? WHERE k = 'obj_links_fade_utc' AND v < ?");
    $cut = gmdate('Y-m-d H:i:s', time() - 86400);
    $st->bind_param('ss', $now, $cut);
    $st->execute();
    $took = $st->affected_rows === 1;
    $st->close();
    if (!$took && !$force) return 0;
    $st = $db->prepare("UPDATE links SET w = GREATEST(?, w - ?), w_utc = UTC_TIMESTAMP(3) WHERE state = 'proposed' AND deleted = 0 AND w > ?
        AND COALESCE(w_utc, at_utc) < UTC_TIMESTAMP(3) - INTERVAL " . (int)CO_OBJ_W_FADE_DAYS . " DAY");
    $floor = CO_OBJ_W_FLOOR;
    $step = CO_OBJ_W_FADE_STEP;
    $st->bind_param('ddd', $floor, $step, $floor);
    $st->execute();
    $n = $st->affected_rows;
    $st->close();
    return max(0, $n);
}

/**
 * The home keepers the reader's environment can reach: one entry per enabled module with provides.objects.keeper whose
 * carrier module is on for them (co_obj_keeper decides). The agent asks them itself and puts the answers together (п. 4.4).
 */
function co_obj_home_keepers(mysqli $db, array $acc): array
{
    $out = [];
    $env = (string)$acc['myEnv'];
    foreach (array_keys(co_modules($db)) as $id) {
        try {
            $k = co_obj_keeper($db, $acc, 'aiwb://' . $env . '/' . $id . '/x/x');
        } catch (InvalidArgumentException) {
            continue;
        }
        if ($k['keeper'] === 'home' && $k['reach']) {
            // TODO 10b-3: the agent -> home-relay path for obj_links of a module (the module's own op through its carrier); until it
            // is in main the agent asks through the actions of the module (app_list / app_action), if it offers one
            $out[] = ['module' => $k['module'], 'env' => $env, 'keeper' => 'home', 'via' => $k['via'], 'prefix' => 'aiwb://' . $env . '/' . $k['module'] . '/'];
        }
    }
    return $out;
}

/**
 * Links of an object for "everything about X": visible to the reader, not rejected, heaviest first (w, then newest), the
 * limit applied after the visibility check, more = a further visible link exists. A stone lists only its posthumous links.
 */
function co_obj_links_ranked(mysqli $db, array $acc, string $addr, int $limit): array
{
    $r = co_obj_resolve($db, $addr);
    if (co_obj_level($db, $acc, $r) < CO_OBJ_LINKS) throw new CoObjNotFound('not_found');
    $limit = max(1, min(100, $limit));
    if (co_obj_is_stone($db, $r)) {
        $p = co_obj_links($db, $acc, $addr, 'out', null, $limit);
        return ['links' => array_values(array_filter($p['links'], static fn(array $l): bool => $l['state'] !== 'rejected')), 'more' => $p['more']];
    }
    $out = [];
    $offset = 0;
    $scanned = 0;
    while (true) {
        $rows = co_obj_q($db, "SELECT * FROM links WHERE (from_hash = ? OR to_hash = ?) AND deleted = 0 AND state <> 'rejected'
            ORDER BY w DESC, change_seq DESC LIMIT 200 OFFSET $offset", [$r['hash'], $r['hash']]);
        foreach ($rows as $l) {
            $scanned++;
            $v = co_obj_link_visible($db, $acc, $l);
            if ($v === null) continue;
            if (count($out) >= $limit) return ['links' => $out, 'more' => true];
            $out[] = co_obj_link_view($l) + ['dir' => $l['from_hash'] === $r['hash'] ? 'out' : 'in',
                'other' => $l['from_hash'] === $r['hash'] ? $v['to'] : $v['from']];
        }
        if (count($rows) < 200) return ['links' => $out, 'more' => false];
        if ($scanned >= CO_OBJ_SCAN_MAX) return ['links' => $out, 'more' => true];
        $offset += 200;
    }
}

/**
 * obj_job_search (F16c, SPEC §3.4a п. 4.4): "everything about X" for an agent job. X of this keeper (module co): the card,
 * the links the reader may see (not rejected, heaviest first, co_obj_links_ranked) with the other ends as cards (depth 2:
 * also the neighbours' links, as co_obj_about), more. X of a home module: nothing is read here and the object part of the
 * address is neither looked at nor kept - only env and module are, as obj_resolve does - the answer is the keepers to ask.
 * keepers: the home keepers the agent asks itself; the server does not combine their answers and keeps none of them.
 * A restricted job (shared chat, SPEC §9.4) gets no keepers and every home address answers as an unknown module, as does
 * a home address of another environment (a job never learns what another environment has switched on).
 */
function co_obj_search(mysqli $db, array $acc, string $addr, int $depth = 1, int $limit = 30): array
{
    $addr = co_obj_normalize($addr);
    if (($remote = co_obj_remote($addr)) !== null) return $remote;
    $k = co_obj_keeper($db, $acc, $addr);   // InvalidArgumentException on a bad address
    $restricted = ($acc['scopeChat'] ?? null) !== null;
    $keepers = $restricted ? [] : co_obj_home_keepers($db, $acc);
    // an app of a module (aiwb://<env>/<module>/app/<id>) is kept by the server (desk-lib.php), like in get/about: it takes
    // this path when the reader sees it (own environment, module on, not restricted); otherwise it is answered as before
    $r0 = $k['keeper'] !== 'co' ? co_obj_resolve($db, $addr) : null;
    $serverApp = $r0 !== null && ($r0['kind'] ?? '') === 'app' && co_obj_level($db, $acc, $r0) >= CO_OBJ_FULL;
    if ($k['keeper'] !== 'co' && !$serverApp) {
        $own = !$restricted && $k['env'] === (string)$acc['myEnv'];
        return ['x' => ['env' => $k['env'], 'module' => $k['module'], 'keeper' => $own ? $k['keeper'] : null, 'reach' => $own && $k['reach']]
            + ($own && isset($k['via']) ? ['via' => $k['via']] : []),
            'card' => null, 'links' => [], 'more' => false, 'keepers' => $keepers];
    }
    $depth = max(1, min(2, $depth));
    $limit = max(1, min(100, $limit));
    $card = co_obj_describe($db, $acc, co_obj_resolve($db, $addr));
    $first = $card['level'] >= CO_OBJ_LINKS ? co_obj_links_ranked($db, $acc, $card['addr'], $limit) : ['links' => [], 'more' => false];
    $res = ['card' => $card, 'links' => array_map('co_obj_about_link', $first['links']), 'more' => $first['more']];
    if ($depth === 2) {
        $seen = [$card['addr'] => true];
        foreach ($first['links'] as $l) $seen[$l['other']['addr']] = true;
        $next = [];
        foreach ($first['links'] as $l) {
            $o = $l['other'];
            if (count($next) >= CO_OBJ_ABOUT_NEXT || $o['level'] < CO_OBJ_FULL || isset($next[$o['addr']])) continue;
            try {
                $page = co_obj_links_ranked($db, $acc, $o['addr'], $limit);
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
    }
    return $res + ['types' => co_obj_types_for($db, $res), 'x' => ['env' => $k['env'], 'module' => $serverApp ? $k['module'] : 'co', 'keeper' => 'co', 'reach' => true], 'keepers' => $keepers];
}
