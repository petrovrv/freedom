<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// applink-lib.php (Freedom F17a.3, SPEC §3.6c п. 5): project <-> app. The mechanism is a link of §3.4a п. 3, nothing new:
// from = the app (aiwb://<env>/<module>/app/<pageId>), to = the project (or a chat), type "<module>.app-for" (a module's own,
// declared in provides.objects.linkTypes) or "co.app-for" (set by the person), base related. A module that names a project in
// its ui.page (project: {fn: {en, ru…}, match: [...]}) gets a PROPOSED link (by module:<id>) to the project of this
// environment whose title is one of those names; the person confirms or refuses it in the Properties ("Links"). A refusal or
// a removal is kept, so the same link is not offered again. A link gives no access (§3.4a п. 9a): both ends are read at the
// reader's level on every show, an app is level 4 only for its own environment (objstore-lib.php, co_desk_target).
declare(strict_types=1);
require_once __DIR__ . '/objstore-lib.php';
require_once __DIR__ . '/desk-lib.php';
require_once __DIR__ . '/objlinks-lib.php';   // CO_OBJ_W_PROPOSED

const CO_APPLINK_RULE = 'app-hint';

/** A name to compare: lower case, one space between words. */
function co_applink_norm(string $s): string
{
    return mb_strtolower(trim((string)preg_replace('/\s+/u', ' ', $s)));
}

/** The names a project hint of an app answers to (its fn in every language and its match list), normalized. */
function co_applink_names(array $hint): array
{
    $out = [];
    foreach ((array)($hint['fn'] ?? []) as $s) if (is_string($s) && trim($s) !== '') $out[co_applink_norm($s)] = true;
    foreach ((array)($hint['match'] ?? []) as $s) if (is_string($s) && trim($s) !== '') $out[co_applink_norm($s)] = true;
    return array_keys($out);
}

/**
 * Proposes the links of the apps of the person's enabled modules to the projects of the person's environment (once per
 * pair: whatever state a link of that pair had, even deleted or refused, it is not made again; an app that already has a
 * live link of its type is left alone). Returns how many were proposed. Only for the person's own environment, never for a
 * restricted job.
 */
function co_applink_sync(mysqli $db, array $acc): array
{
    $env = (string)$acc['myEnv'];
    if (($acc['scopeChat'] ?? null) !== null || !co_obj_member($db, $env) || !function_exists('co_modules')) return ['proposed' => 0];
    $projects = co_obj_q($db, 'SELECT project_id, title FROM projects WHERE env = ? AND archived = 0 ORDER BY created_utc, project_id', [$env]);
    $plan = [];
    foreach (co_modules($db) as $m) {
        if (!co_desk_module_on($db, $m, $env)) continue;
        $type = $m['id'] . '.app-for';
        if (!isset(co_module_object_types($m)['linkTypes'][$type])) continue;
        foreach (co_module_ui($m) as $u) {
            if ($u['slot'] !== 'ui.page' || ($u['app'] ?? false) !== true || !isset($u['project'])) continue;
            $names = co_applink_names($u['project']);
            foreach ($projects as $p) {
                if (!in_array(co_applink_norm((string)$p['title']), $names, true)) continue;
                try {
                    $plan[] = [co_obj_normalize("aiwb://$env/{$m['id']}/app/{$u['id']}"), co_obj_project_addr($env, (string)$p['project_id']), $type, (string)$m['id']];
                } catch (InvalidArgumentException) {
                    continue;
                }
                break;
            }
        }
    }
    // a pair that has a link of the module's type or the person's own (co.app-for) in any state is not offered again; an app that
    // has a live one is left alone. Looked at before the lock (most loads find nothing to do), once more under it.
    $left = static fn(array $plan): array => array_values(array_filter($plan, static fn(array $x): bool => !co_obj_q($db,
        'SELECT 1 FROM links WHERE from_hash = ? AND type IN (?, \'co.app-for\') AND (to_hash = ? OR deleted = 0) LIMIT 1', [hash('sha256', $x[0]), $x[2], hash('sha256', $x[1])])));
    $plan = $left($plan);
    if (!$plan) return ['proposed' => 0];
    return co_obj_write($db, static function () use ($db, $env, $plan, $left): array {
        $n = 0;
        foreach ($left($plan) as [$from, $to, $type, $mod]) {
            $fh = hash('sha256', $from);
            $th = hash('sha256', $to);
            co_obj_q($db, "INSERT INTO links (id, env, from_hash, from_addr, to_hash, to_addr, type, base, by_who, rule, state, rev,
                deleted, at_utc, change_seq, updated_utc, w, w_utc, p0, stability, last_event_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'related', ?, ?, 'proposed', 1, 0, UTC_TIMESTAMP(3), ?, UTC_TIMESTAMP(3), ?, UTC_TIMESTAMP(3), ?, 7, UTC_TIMESTAMP(3))",
                ['lnk_' . co_obj_ulid(), $env, $fh, $from, $th, $to, $type, 'module:' . $mod, CO_APPLINK_RULE, co_obj_next_seq($db), CO_OBJ_W_PROPOSED, CO_OBJ_W_PROPOSED]);
            $n++;
        }
        return ['proposed' => $n];
    });
}
