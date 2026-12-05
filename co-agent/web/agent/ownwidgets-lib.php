<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// ownwidgets-lib.php (CO Web 0.171.0): the person's own desk widgets and the desk through their own agent - personal
// customisation without a release of shared code and without the installation owner.
//   1. kv env/<env> widgets = {items[≤20], rev}: an own widget is {id: w-<12 hex>, title ≤ 40, icon ≤ 8, description ≤ 200,
//      html ≤ 32 KB, size {min, max, default} in cells}. On the desk its type is "own/<id>" (deskPages TYPE_RE; the module
//      id `own` is reserved for it). CO Web draws it in a sandboxed frame without the origin of the site (sandbox
//      allow-scripts only, CSP default-src 'none': no network, no cookies, no storage of CO, no other widget); what it
//      may keep is the cfg of its own desk item (≤ 8 short values), through the parent page (OwnWidget.tsx). Its frame sits
//      in a holder frame with frame-src 'none', so even a navigation of the widget sends nothing out.
//   2. user op own_widgets (read): the person's own widgets for their pages; only the session's environment.
//   3. actions of the core app `appearance` (look-lib.php co_look_app_actions): desk_get / desk_put (the whole desk with
//      its revision, checked by desk-lib.php co_desk_put exactly as the person's page, with the rights of the job's
//      environment) and widget_list / widget_save / widget_delete. Never another person's desk or widgets.
declare(strict_types=1);

require_once __DIR__ . '/objstore-lib.php';
require_once __DIR__ . '/desk-lib.php';

const CO_OWNW_MAX = 20;
const CO_OWNW_HTML_MAX = 32768;
const CO_OWNW_ID_RE = '/^w-[0-9a-f]{12}$/D';

function co_ownw_blank(): array
{
    return ['items' => [], 'rev' => 0];
}

/** The stored own widgets of the environment (rev 0 when none yet). */
function co_ownw_read(mysqli $db, string $env, bool $lock = false): array
{
    $row = co_obj_q($db, "SELECT data FROM kv WHERE scope = ? AND name = 'widgets'" . ($lock ? ' FOR UPDATE' : ''), ['env/' . $env])[0] ?? null;
    $d = $row ? json_decode((string)$row['data'], true) : null;
    if (!is_array($d) || !is_array($d['items'] ?? null)) return co_ownw_blank();
    return ['items' => array_values($d['items']), 'rev' => (int)($d['rev'] ?? 0)];
}

/** A short line of text (title, icon, description): trimmed, no control, markup or format characters (as desk pins). */
function co_ownw_line(mixed $v, string $what, int $max, bool $required): string
{
    if ($v === null || $v === '') {
        if ($required) throw new InvalidArgumentException("$what is required");
        return '';
    }
    if (!is_string($v)) throw new InvalidArgumentException("$what must be a string");
    $s = trim($v);
    if (mb_strlen($s) > $max) throw new InvalidArgumentException("$what is longer than $max");
    if (preg_match('/[\x00-\x1f<>]|(?!\x{200D})\p{Cf}/u', $s)) throw new InvalidArgumentException("$what has forbidden characters");
    if ($required && $s === '') throw new InvalidArgumentException("$what is required");
    return $s;
}

/** One own widget as sent, checked; a missing or unknown id gets a new one. Throws InvalidArgumentException. */
function co_ownw_clean(mixed $v): array
{
    if (!is_array($v) || array_is_list($v)) throw new InvalidArgumentException('a widget must be an object');
    $extra = array_diff(array_keys($v), ['id', 'title', 'icon', 'description', 'html', 'size']);
    if ($extra) throw new InvalidArgumentException('unknown widget field: ' . implode(', ', array_slice($extra, 0, 3)));
    $html = $v['html'] ?? null;
    if (!is_string($html) || trim($html) === '') throw new InvalidArgumentException('html is required');
    if (strlen($html) > CO_OWNW_HTML_MAX) throw new InvalidArgumentException('html is at most 32 KB');
    if (!mb_check_encoding($html, 'UTF-8')) throw new InvalidArgumentException('html must be UTF-8');
    $size = $v['size'] ?? ['min' => [2, 2], 'max' => [8, 6], 'default' => [3, 2]];
    if (!is_array($size)) throw new InvalidArgumentException('size must be an object');
    $pair = static function (mixed $p, string $k): array {
        if (!is_array($p) || !array_is_list($p) || count($p) !== 2 || !is_int($p[0]) || !is_int($p[1])
            || $p[0] < 1 || $p[0] > 8 || $p[1] < 1 || $p[1] > 6) throw new InvalidArgumentException("size.$k: [w 1-8, h 1-6]");
        return $p;
    };
    $min = $pair($size['min'] ?? null, 'min');
    $max = $pair($size['max'] ?? null, 'max');
    $def = $pair($size['default'] ?? $min, 'default');
    if ($min[0] > $max[0] || $min[1] > $max[1] || $def[0] < $min[0] || $def[1] < $min[1] || $def[0] > $max[0] || $def[1] > $max[1]) {
        throw new InvalidArgumentException('size: min ≤ default ≤ max');
    }
    $id = is_string($v['id'] ?? null) && preg_match(CO_OWNW_ID_RE, $v['id']) ? $v['id'] : '';
    return ['id' => $id, 'title' => co_ownw_line($v['title'] ?? null, 'title', 40, true),
        'icon' => co_ownw_line($v['icon'] ?? null, 'icon', 8, false) ?: '🧩',
        'description' => co_ownw_line($v['description'] ?? null, 'description', 200, false),
        'html' => $html, 'size' => ['min' => $min, 'max' => $max, 'default' => $def]];
}

/** Changes the own widgets of $env with $f (items → items) under a row lock. Returns the stored copy. */
function co_ownw_change(mysqli $db, string $env, callable $f): array
{
    $db->begin_transaction();
    try {
        co_obj_q($db, "INSERT IGNORE INTO kv (scope, name, data, sha, updated_utc) VALUES (?, 'widgets', '{}', '', UTC_TIMESTAMP(3))", ['env/' . $env]);
        $cur = co_ownw_read($db, $env, true);
        $next = ['items' => array_values($f($cur['items'])), 'rev' => $cur['rev'] + 1];
        if (count($next['items']) > CO_OWNW_MAX) throw new InvalidArgumentException(CO_OWNW_MAX . ' own widgets are saved: delete one first');
        $data = co_db_json($next);
        co_obj_q($db, "UPDATE kv SET data = ?, sha = ?, updated_utc = UTC_TIMESTAMP(3) WHERE scope = ? AND name = 'widgets'", [$data, hash('sha256', $data), 'env/' . $env]);
        $db->commit();
        return $next;
    } catch (Throwable $e) {
        $db->rollback();
        throw $e;
    }
}

/** Own widgets as desk limits: "own/<id>" => [min, max] (desk-lib.php co_desk_check_widgets). */
function co_ownw_limits(mysqli $db, string $env): array
{
    $out = [];
    foreach (co_ownw_read($db, $env)['items'] as $w) {
        if (is_string($w['id'] ?? null) && isset($w['size']['min'], $w['size']['max'])) $out['own/' . $w['id']] = [$w['size']['min'], $w['size']['max']];
    }
    return $out;
}

/** user op own_widgets: the person's own widgets for their pages. */
function co_ownw_get(mysqli $db, string $env): array
{
    return ['ok' => true] + co_ownw_read($db, $env);
}

/** The widgets a desk of $env may hold, for the agent: the core's, the modules' that are on for the person, the own ones. */
function co_ownw_catalogue(mysqli $db, string $env): array
{
    $out = [];
    foreach (CO_DESK_CORE_WIDGETS as $type => [$min, $max]) $out[] = ['type' => $type, 'min' => $min, 'max' => $max, 'core' => true];
    foreach (co_desk_module_widgets($db, $env) as $type => [$min, $max]) {
        if (!str_starts_with($type, 'own/')) $out[] = ['type' => $type, 'min' => $min, 'max' => $max];
    }
    foreach (co_ownw_read($db, $env)['items'] as $w) {
        $out[] = ['type' => 'own/' . $w['id'], 'title' => $w['title'], 'min' => $w['size']['min'], 'max' => $w['size']['max'], 'own' => true];
    }
    return $out;
}

/** Desk items "<class>:<id>" of $type whose size is outside $size {min, max} (widget_save of new limits). */
function co_ownw_misfit(mysqli $db, string $env, string $type, array $size): array
{
    $out = [];
    foreach (co_desk_read($db, $env)['pages'] ?? [] as $cls => $pages) {
        $cols = CO_DESK_GRID[$cls][0] ?? 8;
        foreach (is_array($pages) ? $pages : [] as $p) {
            foreach ($p['items'] ?? [] as $it) {
                if (($it['type'] ?? '') !== $type) continue;
                $w = (int)($it['w'] ?? 0);
                $h = (int)($it['h'] ?? 0);
                if ($w < min($size['min'][0], $cols) || $h < $size['min'][1] || $w > $size['max'][0] || $h > $size['max'][1]) $out[] = $cls . ':' . ($it['id'] ?? '');
            }
        }
    }
    return $out;
}

/** The desk with every item of an own widget $type taken off (widget_delete). */
function co_ownw_off_desk(mysqli $db, array $acc, string $type): ?int
{
    for ($try = 0; $try < 3; $try++) {
        $cur = co_desk_read($db, (string)$acc['myEnv']);
        if (!$cur || !is_array($cur['pages'] ?? null)) return null;
        $pages = co_desk_pages_filter($cur['pages'], static fn(array $it): bool => ($it['type'] ?? '') !== $type);
        if ($pages === co_desk_pages_filter($cur['pages'], static fn(): bool => true)) return null;
        try {
            return (int)co_desk_put($db, $acc, ['desk' => ['pages' => $pages] + $cur, 'expectRev' => (int)$cur['rev']])['rev'];
        } catch (CoDeskConflict) {
            continue;
        }
    }
    throw new InvalidArgumentException('the desk changed at the same time; try again');
}

/** The account of a job's environment for desk-lib.php (co_obj_get checks pins with the person's own rights). */
function co_ownw_acc(mysqli $db, array $job): array
{
    return ['db' => $db, 'myEnv' => (string)$job['env'], 'admin' => (bool)($job['owner'] ?? false), 'email' => (string)($job['email'] ?? ''), 'lang' => 'en'];
}

/**
 * Actions desk_get / desk_put / widget_list / widget_save / widget_delete of the app `appearance` for the person of the job.
 * Returns the result or ['error' => …, 'message' => …].
 */
function co_ownw_app_run(mysqli $db, array $acc, string $op, array $args): array
{
    $env = (string)$acc['myEnv'];
    $json = static function (string $text): array {
        if (str_starts_with($text, "\u{FEFF}")) $text = substr($text, 3);
        $v = json_decode($text, true);
        if (!is_array($v)) throw new InvalidArgumentException('json: not a JSON object');
        return $v;
    };
    try {
        switch ($op) {
            case 'desk_get':
                $d = co_desk_read($db, $env);
                return ['ok' => true, 'desk' => $d, 'rev' => $d ? (int)$d['rev'] : 0, 'grid' => CO_DESK_GRID, 'widgets' => co_ownw_catalogue($db, $env),
                    'note' => 'Edit the desk as returned and give it back whole to desk_put with expectRev = rev. Items stay inside the grid and never overlap.'];
            case 'desk_put':
                $r = co_desk_put($db, $acc, ['desk' => $json((string)$args['json']), 'expectRev' => (int)$args['expectRev']]);
                return ['ok' => true, 'rev' => $r['rev']] + (isset($r['dropped']) ? ['dropped' => $r['dropped']] : []);
            case 'widget_list':
                return ['ok' => true] + co_ownw_read($db, $env);
            case 'widget_save':
                $w = co_ownw_clean($json((string)$args['json']));
                // new size limits must still fit every item of the widget on the desk, else the person's next desk save fails
                if ($w['id'] !== '' && ($bad = co_ownw_misfit($db, $env, 'own/' . $w['id'], $w['size']))) {
                    throw new InvalidArgumentException('items ' . implode(', ', $bad) . ' of this widget are outside the new size limits: resize them first (desk_put)');
                }
                $saved = co_ownw_change($db, $env, static function (array $items) use (&$w): array {
                    foreach ($items as $i => $x) {
                        if ($w['id'] !== '' && ($x['id'] ?? '') === $w['id']) {
                            $items[$i] = $w;
                            return $items;
                        }
                    }
                    $w['id'] = 'w-' . bin2hex(random_bytes(6));
                    $items[] = $w;
                    return $items;
                });
                return ['ok' => true, 'saved' => $w['id'], 'type' => 'own/' . $w['id'], 'rev' => $saved['rev'],
                    'note' => 'Put it on the desk with desk_put (an item {id, type: "own/' . $w['id'] . '", x, y, w, h}) or let the person add it in the desk\'s edit mode.'];
            case 'widget_delete':
                $id = (string)$args['id'];
                if (!in_array($id, array_column(co_ownw_read($db, $env)['items'], 'id'), true)) throw new InvalidArgumentException('no own widget ' . $id);
                // the desk first: if its write fails nothing is deleted and the same call can be repeated
                $deskRev = co_ownw_off_desk($db, $acc, 'own/' . $id);
                $saved = co_ownw_change($db, $env, static function (array $items) use ($id): array {
                    $keep = array_values(array_filter($items, static fn($x): bool => ($x['id'] ?? '') !== $id));
                    if (count($keep) === count($items)) throw new InvalidArgumentException('no own widget ' . $id);
                    return $keep;
                });
                return ['ok' => true, 'deleted' => $id, 'rev' => $saved['rev']] + ($deskRev !== null ? ['deskRev' => $deskRev] : []);
        }
        return ['error' => 'unknown_action'];
    } catch (CoDeskConflict $e) {
        return ['error' => 'conflict', 'message' => 'The desk changed meanwhile (rev ' . (int)$e->desk['rev'] . '); read it again (desk_get) and retry.'];
    } catch (CoDeskRejected $e) {
        return ['error' => 'bad_request', 'message' => $e->getMessage(), 'rejected' => $e->rejected];
    } catch (InvalidArgumentException $e) {
        return ['error' => 'bad_request', 'message' => $e->getMessage()];
    }
}
