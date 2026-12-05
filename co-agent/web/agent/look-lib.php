<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// look-lib.php (CO Web 0.169.0): the personal appearance of a person, kept on the server so it follows them to every device
// and their own agent can change it.
//   1. kv env/<env> look = {selected, custom[≤30], rev}: `selected` is 'system' (the standard look), a built-in skin id or the
//      id of one of the person's own skins (custom-…). A skin is data only (colours, radius, a few names from fixed lists),
//      checked here by the same rules as parseSkin in co-web/src/skins.ts. rev is the etag of the copy: a put with another
//      expected revision is refused with 409 and the stored copy (the client merges).
//   2. user ops look_get / look_put {look, expectRev}: only the session of the person's own environment.
//   3. user op skin_gallery (read only): the skins every person of the installation saved and did not hide from the family
//      (shared !== false), with the author's name; nothing else of another environment. To wear one is to copy it into
//      the own skins (the author's copy never changes).
//   4. the core app `appearance` of app_list / app_action (apps-lib.php): the agent of a job changes the look of the job's
//      own environment (never anyone else's), with the same checks as the person's page. CO Web 0.171.0: also the desk
//      (pages, widgets and their places) and the person's own widgets (ownwidgets-lib.php), so a household member's own
//      session customises their interface without a handoff to the installation owner.
declare(strict_types=1);

require_once __DIR__ . '/members-lib.php';
require_once __DIR__ . '/ownwidgets-lib.php';

const CO_LOOK_CUSTOM_MAX = 30;
const CO_LOOK_SKIN_BYTES_MAX = 16384;
const CO_LOOK_BYTES_MAX = 262144;
const CO_LOOK_COLOR_KEYS = ['bg', 'panel', 'panel-2', 'fg', 'muted', 'line', 'accent', 'accent-fg', 'ok', 'warn', 'bad', 'user', 'code'];
/** Built-in skins of co-web/src/skins.ts (SKINS): `selected` may name them. */
const CO_LOOK_BUILTIN = ['amber', 'amber-light', 'chrome', 'amber-calm', 'amber-calm-light', 'midnight', 'lavender', 'forest', 'grunge'];
/** Format v2: optional names from fixed lists (skins.ts SKIN_FONTS, …). */
const CO_LOOK_FONTS = ['system', 'grenze', 'serif', 'rounded', 'mono', 'handwritten'];
const CO_LOOK_ICONS = ['standard', 'drawn'];
const CO_LOOK_WALLPAPERS = ['none', 'stars', 'grain', 'paper', 'grid'];
const CO_LOOK_DENSITY = ['compact', 'normal'];
const CO_LOOK_ACCENTS_MAX = 6;
const CO_LOOK_KEYS = ['id', 'name', 'scheme', 'radius', 'colors', 'style', 'font', 'icons', 'accents', 'wallpaper', 'density', 'shared'];

/** The conflict of a put: the copy kept now goes with the 409. */
final class CoLookConflict extends RuntimeException
{
    public function __construct(public readonly array $look)
    {
        parent::__construct('conflict');
    }
}

/**
 * One skin as data, checked (parseSkin of skins.ts): name ≤ 60, scheme light|dark, radius 0..24, every colour #RRGGBB,
 * optional style grunge and the v2 fields; unknown fields and values are refused. The id is kept when it is a custom id,
 * else 'custom'. Throws InvalidArgumentException.
 */
function co_look_skin(mixed $v): array
{
    if (!is_array($v) || array_is_list($v)) throw new InvalidArgumentException('a skin must be an object');
    if (strlen(co_db_json($v)) > CO_LOOK_SKIN_BYTES_MAX) throw new InvalidArgumentException('a skin is at most 16 KB');
    $extra = array_diff(array_keys($v), CO_LOOK_KEYS);
    if ($extra) throw new InvalidArgumentException('unknown skin field: ' . implode(', ', array_slice($extra, 0, 3)));
    $name = is_string($v['name'] ?? null) ? trim($v['name']) : '';
    if ($name === '' || mb_strlen((string)$v['name']) > 60) throw new InvalidArgumentException('skin name: 1-60 characters');
    if (!in_array($v['scheme'] ?? null, ['light', 'dark'], true)) throw new InvalidArgumentException('scheme: light or dark');
    if (!is_int($v['radius'] ?? null) || $v['radius'] < 0 || $v['radius'] > 24) throw new InvalidArgumentException('radius: 0-24');
    if (!is_array($v['colors'] ?? null)) throw new InvalidArgumentException('colors missing');
    $colors = [];
    foreach (CO_LOOK_COLOR_KEYS as $k) {
        $c = $v['colors'][$k] ?? null;
        if (!is_string($c) || !preg_match('/^#[0-9a-f]{6}$/i', $c)) throw new InvalidArgumentException('invalid color: ' . $k);
        $colors[$k] = $c;
    }
    $out = ['id' => is_string($v['id'] ?? null) && preg_match('/^[a-z0-9-]{1,60}$/', $v['id']) ? $v['id'] : 'custom',
        'name' => $name, 'scheme' => $v['scheme'], 'radius' => $v['radius'], 'colors' => $colors];
    foreach (['style' => ['grunge'], 'font' => CO_LOOK_FONTS, 'icons' => CO_LOOK_ICONS, 'wallpaper' => CO_LOOK_WALLPAPERS, 'density' => CO_LOOK_DENSITY] as $k => $allowed) {
        if (!array_key_exists($k, $v)) continue;
        if (!in_array($v[$k], $allowed, true)) throw new InvalidArgumentException("$k: one of " . implode(', ', $allowed));
        $out[$k] = $v[$k];
    }
    if (array_key_exists('accents', $v)) {
        $a = $v['accents'];
        if (!is_array($a) || !array_is_list($a) || count($a) > CO_LOOK_ACCENTS_MAX) throw new InvalidArgumentException('accents: a list of at most 6 colors');
        foreach ($a as $c) if (!is_string($c) || !preg_match('/^#[0-9a-f]{6}$/i', $c)) throw new InvalidArgumentException('accents: #RRGGBB');
        $out['accents'] = $a;
    }
    if (array_key_exists('shared', $v)) {
        if (!is_bool($v['shared'])) throw new InvalidArgumentException('shared: true or false');
        $out['shared'] = $v['shared'];
    }
    return $out;
}

function co_look_blank(): array
{
    return ['selected' => 'system', 'custom' => [], 'rev' => 0];
}

/** The stored look of the environment (rev ≥ 1), or null when it has none yet (the client moves its local skins up). */
function co_look_read(mysqli $db, string $env, bool $lock = false): ?array
{
    $st = $db->prepare("SELECT data FROM kv WHERE scope = ? AND name = 'look'" . ($lock ? ' FOR UPDATE' : ''));
    $scope = 'env/' . $env;
    $st->bind_param('s', $scope);
    $st->execute();
    $row = $st->get_result()->fetch_row();
    $st->close();
    $d = $row ? json_decode((string)$row[0], true) : null;
    if (!is_array($d) || !is_string($d['selected'] ?? null) || !is_array($d['custom'] ?? null)) return null;
    return ['selected' => $d['selected'], 'custom' => array_values($d['custom']), 'rev' => (int)($d['rev'] ?? 0)];
}

/** The look as the client (or the agent) sent it, checked: own skins are custom-… with unique ids, `selected` exists. */
function co_look_clean(mixed $in): array
{
    if (!is_array($in) || array_is_list($in) && $in) throw new InvalidArgumentException('look must be an object');
    $rows = $in['custom'] ?? [];
    if (!is_array($rows) || !array_is_list($rows)) throw new InvalidArgumentException('custom must be a list');
    if (count($rows) > CO_LOOK_CUSTOM_MAX) throw new InvalidArgumentException('at most ' . CO_LOOK_CUSTOM_MAX . ' own skins');
    $custom = [];
    foreach ($rows as $r) {
        $s = co_look_skin($r);
        if (!str_starts_with($s['id'], 'custom-')) throw new InvalidArgumentException('an own skin id starts with custom-');
        if (isset($custom[$s['id']])) throw new InvalidArgumentException('repeated skin id ' . $s['id']);
        $custom[$s['id']] = $s;
    }
    $sel = $in['selected'] ?? 'system';
    if (!is_string($sel) || ($sel !== 'system' && !in_array($sel, CO_LOOK_BUILTIN, true) && !isset($custom[$sel]))) {
        throw new InvalidArgumentException('selected: system, a built-in skin or one of the own skins');
    }
    return ['selected' => $sel, 'custom' => array_values($custom)];
}

function co_look_get(mysqli $db, string $env): array
{
    $l = co_look_read($db, $env);
    return ['ok' => true, 'look' => $l, 'rev' => $l ? $l['rev'] : 0];
}

/**
 * look_put {look, expectRev}: the whole look replaces the stored one when expectRev is the stored revision (0 = none yet),
 * else CoLookConflict with the stored copy (also on a deadlock / lock wait between concurrent puts).
 */
function co_look_put(mysqli $db, string $env, array $in): array
{
    if (!array_key_exists('expectRev', $in) || !is_int($in['expectRev']) && !(is_string($in['expectRev']) && ctype_digit($in['expectRev']))) {
        throw new InvalidArgumentException('expectRev is required');
    }
    $expect = (int)$in['expectRev'];
    $look = co_look_clean($in['look'] ?? null);
    if (strlen(co_db_json($look)) > CO_LOOK_BYTES_MAX) throw new InvalidArgumentException('look is too big');
    $scope = 'env/' . $env;
    $db->begin_transaction();
    try {
        $st = $db->prepare("INSERT IGNORE INTO kv (scope, name, data, sha, updated_utc) VALUES (?, 'look', '{}', '', UTC_TIMESTAMP(3))");
        $st->bind_param('s', $scope);
        $st->execute();
        $st->close();
        $cur = co_look_read($db, $env, true);
        $rev = $cur ? $cur['rev'] : 0;
        if ($rev !== $expect) throw new CoLookConflict($cur ?? co_look_blank());
        $look['rev'] = $rev + 1;
        $data = co_db_json($look);
        $sha = hash('sha256', $data);
        $st = $db->prepare("UPDATE kv SET data = ?, sha = ?, updated_utc = UTC_TIMESTAMP(3) WHERE scope = ? AND name = 'look'");
        $st->bind_param('sss', $data, $sha, $scope);
        $st->execute();
        $st->close();
        $db->commit();
        return ['ok' => true, 'look' => $look, 'rev' => $look['rev']];
    } catch (mysqli_sql_exception $e) {
        $db->rollback();
        if (in_array((int)$e->getCode(), [1213, 1205], true)) throw new CoLookConflict(co_look_read($db, $env) ?? co_look_blank());
        throw $e;
    } catch (Throwable $e) {
        $db->rollback();
        throw $e;
    }
}

/** The opaque id of a skin in the gallery (the environment of its author stays unnamed). */
function co_look_gallery_id(string $env, string $skinId): string
{
    return 'g-' . substr(hash('sha256', $env . "\n" . $skinId), 0, 20);
}

/**
 * skin_gallery: the shared skins of every person of the installation, the reader's own marked `mine`. Each item is the skin
 * (without `shared`) with its gallery id, the author's display name; nothing else of another environment.
 */
function co_look_gallery(mysqli $db, string $myEnv): array
{
    $items = [];
    foreach (co_members() as $m) {
        $l = co_look_read($db, (string)$m['env']);
        foreach ($l['custom'] ?? [] as $s) {
            if (!is_array($s) || ($s['shared'] ?? true) === false) continue;
            try {
                $s = co_look_skin($s);
            } catch (InvalidArgumentException) {
                continue;
            }
            unset($s['shared']);
            $items[] = ['id' => co_look_gallery_id((string)$m['env'], $s['id']), 'author' => (string)$m['name'], 'mine' => $m['env'] === $myEnv,
                'skin' => $s];
        }
    }
    return ['ok' => true, 'skins' => $items];
}

/** A new own skin id (custom-<uuid v4>), as crypto.randomUUID() of the page makes it. */
function co_look_new_id(): string
{
    $b = random_bytes(16);
    $b[6] = chr(ord($b[6]) & 0x0f | 0x40);
    $b[8] = chr(ord($b[8]) & 0x3f | 0x80);
    return 'custom-' . vsprintf('%s%s-%s-%s-%s-%s%s%s', str_split(bin2hex($b), 4));
}

/**
 * Changes the look of $env with $f (stored look → new look without rev), retrying once on a concurrent change.
 * Returns the stored result of co_look_put.
 */
function co_look_change(mysqli $db, string $env, callable $f): array
{
    for ($try = 0; ; $try++) {
        $cur = co_look_read($db, $env) ?? co_look_blank();
        $next = $f($cur);
        try {
            return co_look_put($db, $env, ['look' => $next, 'expectRev' => $cur['rev']]);
        } catch (CoLookConflict $e) {
            if ($try >= 2) throw $e;
        }
    }
}

/** Wears gallery skin $gid for $env: a copy among the own skins (not shared further unless the person ticks it), selected. */
function co_look_wear(mysqli $db, string $env, string $gid): array
{
    $found = null;
    foreach (co_look_gallery($db, $env)['skins'] as $g) if ($g['id'] === $gid) $found = $g;
    if ($found === null) throw new InvalidArgumentException('no such skin in the gallery');
    $copy = ['id' => co_look_new_id(), 'shared' => false] + $found['skin'];
    $r = co_look_change($db, $env, static function (array $l) use ($copy): array {
        if (count($l['custom']) >= CO_LOOK_CUSTOM_MAX) throw new InvalidArgumentException('30 own skins are saved: delete one first');
        return ['selected' => $copy['id'], 'custom' => array_merge($l['custom'], [$copy])];
    });
    return $r + ['worn' => $copy['id']];
}

/** The actions of the core app `appearance` for app_list (none outward: they change only the person's own look). */
function co_look_app_actions(): array
{
    $obj = static fn(array $props, array $req): array => ['type' => 'object', 'properties' => $props, 'required' => $req, 'additionalProperties' => false];
    $id = ['type' => 'string', 'maxLength' => 80];
    return [
        'look_get' => ['op' => 'look_get', 'description' => 'The person\'s look: selected skin id (system = standard), own skins (format v2), built-in skin ids.', 'args' => $obj([], []), 'outward' => false],
        'skin_save' => ['op' => 'skin_save', 'description' => 'Save a skin (JSON text, format of docs/interface-skins.md) among the person\'s own skins and select it; with the id of an own skin it replaces that skin.', 'args' => $obj(['json' => ['type' => 'string', 'maxLength' => CO_LOOK_SKIN_BYTES_MAX], 'select' => ['type' => 'boolean']], ['json']), 'outward' => false],
        'skin_select' => ['op' => 'skin_select', 'description' => 'Select a skin: system (standard), a built-in id or an own custom-… id.', 'args' => $obj(['id' => $id], ['id']), 'outward' => false],
        'skin_delete' => ['op' => 'skin_delete', 'description' => 'Delete one of the person\'s own skins (the standard look is selected if it was the selected one).', 'args' => $obj(['id' => $id], ['id']), 'outward' => false],
        'look_reset' => ['op' => 'look_reset', 'description' => 'Back to the standard look (own skins stay saved).', 'args' => $obj([], []), 'outward' => false],
        'gallery_list' => ['op' => 'gallery_list', 'description' => 'Skins the people of this installation share with the family: gallery id, author name, the skin.', 'args' => $obj([], []), 'outward' => false],
        'gallery_wear' => ['op' => 'gallery_wear', 'description' => 'Wear a gallery skin: a copy among the person\'s own skins, selected (the author\'s skin does not change).', 'args' => $obj(['id' => $id], ['id']), 'outward' => false],
        'desk_get' => ['op' => 'desk_get', 'description' => 'The person\'s Home desk: pins, taskbar, pages per device class (grid pc 8×6, phone 4×6; items {id, type, x, y, w, h, cfg?}), its rev, and the widget types it may hold with their size limits.', 'args' => $obj([], []), 'outward' => false],
        'desk_put' => ['op' => 'desk_put', 'description' => 'Replace the person\'s whole desk (JSON text of the desk from desk_get, changed) when expectRev is its current rev: rearrange, resize, add or remove widgets and pages. Same checks as the person\'s page (grid, no overlaps, widget limits).', 'args' => $obj(['json' => ['type' => 'string', 'maxLength' => CO_DESK_BYTES_MAX], 'expectRev' => ['type' => 'integer', 'minimum' => 0]], ['json', 'expectRev']), 'outward' => false],
        'widget_list' => ['op' => 'widget_list', 'description' => 'The person\'s own desk widgets (id, title, icon, description, html, size).', 'args' => $obj([], []), 'outward' => false],
        'widget_save' => ['op' => 'widget_save', 'description' => 'Save an own desk widget (JSON {id?, title, icon?, description?, html ≤ 32 KB, size {min, max, default} as [w, h]}); with the id of an own widget it replaces that widget. It runs in a sandbox without network: inline HTML/CSS/JS only; window.co.ctx is {w, h, cls, cfg, colors}, co.onContext(fn) follows changes, co.save(cfg) keeps ≤ 8 short values. Desk type: own/<id>.', 'args' => $obj(['json' => ['type' => 'string', 'maxLength' => CO_OWNW_HTML_MAX + 4096]], ['json']), 'outward' => false],
        'widget_delete' => ['op' => 'widget_delete', 'description' => 'Delete an own desk widget; its items leave the desk.', 'args' => $obj(['id' => $id], ['id']), 'outward' => false],
    ];
}

/**
 * Runs action $op of the core app `appearance` for the person of $env (the job's environment). Returns the result, or
 * ['error' => …, 'message' => …]. The pages of $env pick the change up through app_events (apps-lib.php).
 */
function co_look_app_run(mysqli $db, string $env, string $op, array $args, ?array $acc = null): array
{
    if (in_array($op, ['desk_get', 'desk_put', 'widget_list', 'widget_save', 'widget_delete'], true)) {
        return co_ownw_app_run($db, $acc ?? ['db' => $db, 'myEnv' => $env, 'admin' => false, 'email' => '', 'lang' => 'en'], $op, $args);
    }
    try {
        switch ($op) {
            case 'look_get':
                $l = co_look_read($db, $env) ?? co_look_blank();
                return ['ok' => true, 'look' => $l, 'builtin' => CO_LOOK_BUILTIN];
            case 'gallery_list':
                return co_look_gallery($db, $env);
            case 'look_reset':
                return co_look_change($db, $env, static fn(array $l): array => ['selected' => 'system', 'custom' => $l['custom']]);
            case 'skin_select':
                return co_look_change($db, $env, static fn(array $l): array => ['selected' => (string)$args['id'], 'custom' => $l['custom']]);
            case 'skin_delete':
                $id = (string)$args['id'];
                return co_look_change($db, $env, static function (array $l) use ($id): array {
                    $keep = array_values(array_filter($l['custom'], static fn($s): bool => ($s['id'] ?? '') !== $id));
                    if (count($keep) === count($l['custom'])) throw new InvalidArgumentException('no own skin ' . $id);
                    return ['selected' => $l['selected'] === $id ? 'system' : $l['selected'], 'custom' => $keep];
                });
            case 'skin_save':
                $text = (string)$args['json'];
                if (str_starts_with($text, "\u{FEFF}")) $text = substr($text, 3);
                $v = json_decode($text, true);
                if (!is_array($v)) throw new InvalidArgumentException('json: not a JSON object');
                $skin = co_look_skin($v);
                $select = ($args['select'] ?? true) !== false;
                $r = co_look_change($db, $env, static function (array $l) use (&$skin, $select): array {
                    $ids = array_column($l['custom'], 'id');
                    if (!in_array($skin['id'], $ids, true)) {
                        if (count($l['custom']) >= CO_LOOK_CUSTOM_MAX) throw new InvalidArgumentException('30 own skins are saved: delete one first');
                        $skin['id'] = co_look_new_id();
                        $custom = array_merge($l['custom'], [$skin]);
                    } else {
                        $custom = array_map(static fn(array $s): array => $s['id'] === $skin['id'] ? $skin : $s, $l['custom']);
                    }
                    return ['selected' => $select ? $skin['id'] : $l['selected'], 'custom' => $custom];
                });
                return $r + ['saved' => $skin['id']];
            case 'gallery_wear':
                return co_look_wear($db, $env, (string)$args['id']);
        }
        return ['error' => 'unknown_action'];
    } catch (InvalidArgumentException $e) {
        return ['error' => 'bad_request', 'message' => $e->getMessage()];
    } catch (CoLookConflict) {
        return ['error' => 'conflict', 'message' => 'The look changed at the same time; read it again (look_get) and retry.'];
    }
}
