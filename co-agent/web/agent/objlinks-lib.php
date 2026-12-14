<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// F16c.4 / schema 32: secretary proposals, power-law decay, human events and ranked links.
// Reads never reinforce links. The existing watcher cron performs the nightly budget/deletion pass.
declare(strict_types=1);
require_once __DIR__ . '/objstore-lib.php';

const CO_OBJ_W_PROPOSED = 0.55;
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
    $cands = co_obj_secretary_candidates($db, $from);
    if (!$cands) return ['added' => [], 'skipped' => null];
    return co_obj_write($db, static function () use ($db, $acc, $env, $from, $cands, $count): array {
        $have = $count();
        $added = [];
        foreach ($cands as $c) {
            $to = co_obj_resolve($db, $c['to']);
            if ($to === null || $to['addr'] === $from['addr'] || (string)$to['env'] !== $env
                || !co_obj_secretary_private($db, $to)
                || co_obj_level($db, $acc, $to, false) < CO_OBJ_FULL) continue;
            // Only literal mentions in distinct messages qualify; summary regeneration alone is not evidence.
            $evidence=co_obj_q($db,"SELECT seq FROM events WHERE chat_id=? AND seq>0 AND type IN ('user_message','assistant_message')
                AND text LIKE ? AND COALESCE(JSON_EXTRACT(data,'$.deleted'),0)=0 ORDER BY seq",
                [$from['chatId'],'%'.co_obj_like($to['addr']).'%']);
            foreach ($evidence as $ev) co_decay_mention_pair($db,$env,$from['addr'],$to['addr'],co_obj_msg_addr($env,$from['chatId'],(int)$ev['seq']),null,$c['rule']);
            if (co_obj_q($db, 'SELECT 1 FROM links WHERE (from_hash = ? AND to_hash = ?) OR (from_hash = ? AND to_hash = ?) LIMIT 1',
                [$from['hash'], $to['hash'], $to['hash'], $from['hash']])) continue;
            if ($have >= CO_OBJ_SECRETARY_MAX_PER_CHAT || count($added) >= CO_OBJ_SECRETARY_MAX_PER_RUN) continue;
            $id = 'lnk_' . co_obj_ulid();
            co_obj_q($db, "INSERT INTO links (id, env, from_hash, from_addr, to_hash, to_addr, type, base, by_who, rule, state, rev, deleted,
                at_utc, change_seq, updated_utc, w, w_utc, p0, stability, last_event_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'secretary', ?, 'proposed', 1, 0,
                UTC_TIMESTAMP(3), ?, UTC_TIMESTAMP(3), ?, UTC_TIMESTAMP(3), ?, 7, UTC_TIMESTAMP(3))",
                [$id, $env, $from['hash'], $from['addr'], $to['hash'], $to['addr'], $c['type'], $c['base'], $c['rule'], co_obj_next_seq($db), CO_OBJ_W_PROPOSED, CO_OBJ_W_PROPOSED]);
            foreach ($evidence as $ev) co_obj_q($db,'INSERT IGNORE INTO link_evidence(link_id,evidence,at_utc) VALUES (?,?,UTC_TIMESTAMP(3))',[$id,hash('sha256',co_obj_msg_addr($env,$from['chatId'],(int)$ev['seq']))]);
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
 * reader's own environment and visible to them, receive a daily-capped human_follow event (confirmed and rejected
 * links are not changed). User op only - an agent's use never comes here. Returns {raised: n}.
 */
function co_obj_link_use(mysqli $db, array $acc, string $a, string $b): array
{
    $ra = co_obj_resolve($db, $a); $rb = co_obj_resolve($db, $b);
    if ($ra === null || $rb === null) throw new CoObjNotFound('not_found');
    return co_obj_write($db, static function () use ($db,$acc,$ra,$rb): array {
        $raised = 0;
        foreach (co_obj_q($db, "SELECT * FROM links WHERE env=? AND state='proposed' AND deleted=0
            AND ((from_hash=? AND to_hash=?) OR (from_hash=? AND to_hash=?)) FOR UPDATE",
            [$acc['myEnv'],$ra['hash'],$rb['hash'],$rb['hash'],$ra['hash']]) as $l) {
            if (co_obj_link_visible($db,$acc,$l,true) !== null && co_decay_event($db,$l['id'],'human_follow')) $raised++;
        }
        return ['raised'=>$raised];
    });
}

/** Existing watcher cron, once per UTC night. The throttle is committed WITH the sweep. */
function co_obj_links_fade(mysqli $db, bool $force = false, ?int $now = null): int
{
    $now ??= time();
    if (!$force && (int)gmdate('G',$now) >= 7) return 0;
    return co_obj_write($db, static function () use ($db,$force,$now): int {
        co_obj_q($db, "INSERT IGNORE INTO meta(k,v) VALUES('obj_links_decay_day','1970-01-01')");
        $day = gmdate('Y-m-d',$now);
        $old = co_obj_q($db, "SELECT v FROM meta WHERE k='obj_links_decay_day' FOR UPDATE")[0]['v'];
        if (!$force && $old >= $day) return 0;
        $rows = co_obj_q($db,"SELECT * FROM links WHERE state='proposed' AND deleted=0 FOR UPDATE");
        foreach (co_decay_sweep($rows,$now) as $l) {
            $v = co_decay_values($l,$now);
            co_obj_q($db,'UPDATE links SET p0=COALESCE(p0,?), stability=COALESCE(stability,?),
                last_event_at=COALESCE(last_event_at,w_utc,at_utc), w=?, hidden_since=?, budget_hidden=?, deleted=?,
                decay_deleted=IF(deleted=1,1,decay_deleted), updated_utc=IF(deleted=1,?,updated_utc), rev=rev+?, change_seq=IF(?=1,?,change_seq) WHERE id=?',
                [$v['p0'],$v['S'],$l['w'],$l['hidden_since'],$l['budget_hidden'],$l['deleted'],
                gmdate('Y-m-d H:i:s',$now),(int)$l['deleted'],(int)$l['deleted'], $l['deleted'] ? co_obj_next_seq($db) : 0,$l['id']]);
        }
        co_obj_q($db,"UPDATE meta SET v=? WHERE k='obj_links_decay_day'",[$day]);
        return count($rows);
    });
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
