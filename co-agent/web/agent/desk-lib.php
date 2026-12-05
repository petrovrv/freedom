<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// desk-lib.php (Freedom F17a.1, SPEC §3.6c п. 1.2, 1.5, 9): the desk of an environment and the addresses of what it holds.
//   1. Cards of the core's own objects of kinds app, setting and folder (obj_get): aiwb://<env>/<module>/app/<pageId>
//      (the core's own: co/app/explorer, co/app/family, co/app/settings), aiwb://<env>/co/setting/<id>,
//      aiwb://<env>/co/folder/<id>. They belong to one environment and are for it alone: another environment, a
//      restricted job outside the chat and an object that is not there (a module switched off for the person) all give
//      level 0, the same not_found as a missing address. They carry no links and no tombstone before F17a.3.
//      10e: user op folder_get {id} - what a service folder holds, a query to the data (end of the file).
//   2. User ops desk_get / desk_put: kv env/<env> desk = {pins[], taskbar[], layout: {phone[], pc[]}, rev}. A pin is
//      {addr, title?, icon?} - not an object, no address of its own. One set per environment, the order per device class;
//      rev is the etag: a put with another expected revision is refused with 409 and the current copy (the client merges
//      by address). Only the session of the person's own environment reaches it (user ops; never the host key), and a put
//      pins only what the person reads in full (level 4). CO Web 0.171.0: the person's own agent reaches the same put with
//      the same checks through the core app `appearance` (ownwidgets-lib.php: desk_get / desk_put, the job's environment).
//   3. CO Web 0.170.0: the desk has pages per device class (pages: {phone: [...], pc: [...]}, at most 12 each, turned round
//      like a cylinder): a grid of 4×6 cells on a phone and 8×6 on a computer. An item is a pin (1×1, the address of one of
//      pins[]) or a widget {id, type, x, y, w, h, cfg?}: the core's own (recent, search, projects, note, clock) or a module's
//      "<module>/<widget>" (manifest provides.ui slot ui.widget, its size min/max). Items stay inside the grid and never
//      overlap, at most 40 per page. A widget type new to the desk must be one the person has (the module is on for them); a
//      widget that was on the stored desk stays when its module is switched off (CO Web does not show it then). A put without
//      pages (an older CO Web) keeps the stored pages.
declare(strict_types=1);

const CO_DESK_PINS_MAX = 60;
const CO_DESK_TASKBAR_MAX = 12;
const CO_DESK_TITLE_MAX = 40;
const CO_DESK_ICON_MAX = 8;
const CO_DESK_BYTES_MAX = 65536;
const CO_DESK_CLASSES = ['phone', 'pc'];
/** CO Web 0.170.0: pages of the desk per device class, the grid of a page [columns, rows], items on a page. */
const CO_DESK_PAGES_MAX = 12;
const CO_DESK_ITEMS_MAX = 40;
const CO_DESK_GRID = ['phone' => [4, 6], 'pc' => [8, 6]];
/** The core's widgets: type => [min [w, h], max [w, h]] (co-web/src/deskWidgets.ts CORE_WIDGETS). */
const CO_DESK_CORE_WIDGETS = [
    'todos' => [[2, 2], [8, 6]],
    'recent' => [[2, 2], [8, 6]], 'search' => [[2, 1], [8, 6]], 'projects' => [[2, 2], [8, 6]],
    'note' => [[1, 1], [8, 6]], 'clock' => [[1, 1], [4, 3]],
];
const CO_DESK_CFG_KEYS = 8;
const CO_DESK_CFG_TEXT = 2000;

/** Core apps: id => [label, icon]. (CO Browser, co/app/browser, comes with F17a.4.) */
const CO_DESK_CORE_APPS = ['explorer' => ['Explorer', '🗂'], 'family' => ['Family', '👪'], 'settings' => ['Settings', '⚙️']];
/** Fixed Settings tiles of the core; module.<id> tiles come from the modules. */
const CO_DESK_CORE_SETTINGS = ['system' => ['System', '🖥'], 'modules' => ['Modules', '🧩']];
/** F17a.6 (SPEC §3.6c п. 11): the sections of Settings → System, co/setting/system.<id> (co-web/src/systemSections.ts). */
const CO_DESK_SYSTEM_SECTIONS = ['executors' => ['Executors', '🚦'], 'this-pc' => ['This computer', '💻'], 'desktop' => ['CO Desktop', '🖥'],
    'web-device' => ['This browser', '🌐'], 'drive' => ['Google Drive', '☁️'], 'host' => ['Host', '🏠'], 'notifications' => ['Notifications', '🔔'],
    'agents' => ['Agents', '🤖'], 'models' => ['Models', '🧠'], 'data' => ['Data', '🗄'], 'limits' => ['Usage limits', '📊'],
    'usage' => ['Usage by project', '📈'], 'health' => ['Health', '❤️'], 'jobs' => ['Jobs', '⚙️'], 'connectors' => ['Account connectors', '🔌']];
/** Service folders (SPEC §3.6b, 10e): queries to the data, never copies. */
const CO_DESK_CORE_FOLDERS = ['waiting' => ['Waiting for you', '⏳'], 'recent' => ['Recent', '🕘'], 'incoming' => ['Inbox', '📥'], 'schedule' => ['Schedule', '⏰'], 'watchers' => ['Watchers', '🛡'], 'system' => ['System', '⚙️']];

/** A put with pins the person may not pin (not an object they read in full): the list goes back with the 400. */
final class CoDeskRejected extends InvalidArgumentException
{
    /** @param string[] $rejected */
    public function __construct(public readonly array $rejected)
    {
        parent::__construct('cannot pin ' . implode(', ', array_slice($rejected, 0, 5)) . ': no full access, or no such object');
    }
}

/** The conflict of a put: the copy kept now goes with the 409. */
final class CoDeskConflict extends RuntimeException
{
    public function __construct(public readonly array $desk)
    {
        parent::__construct('conflict');
    }
}

/**
 * What an app / setting / folder address points at for the card: [kind, label, icon, prodid] or null (not ours, not
 * there, not for this reader). Reader = the person's own environment only.
 */
function co_desk_target(mysqli $db, array $acc, string $addr): ?array
{
    try {
        $norm = co_obj_normalize($addr);
        $a = co_obj_parse($norm);
    } catch (InvalidArgumentException) {
        return null;
    }
    if (isset($a['installation']) || isset($a['version']) || isset($a['fragment']) || count($a['path']) !== 1) return null;
    $kind = $a['path'][0]['type'];
    $id = $a['path'][0]['id'];
    if (!in_array($kind, ['app', 'setting', 'folder'], true)) return null;
    $env = (string)$a['env'];
    // one environment's own: nothing for another one, for the owner of the installation looking at it, or for a restricted job
    if ($env !== (string)$acc['myEnv'] || ($acc['scopeChat'] ?? null) !== null || !co_obj_member($db, $env)) return null;
    $mod = (string)$a['module'];
    if ($mod === 'co') {
        $row = match ($kind) {
            'app' => CO_DESK_CORE_APPS[$id] ?? null,
            'setting' => CO_DESK_CORE_SETTINGS[$id] ?? null,
            'folder' => CO_DESK_CORE_FOLDERS[$id] ?? null,
        };
        if ($row === null && $kind === 'setting' && str_starts_with($id, 'system.')) $row = CO_DESK_SYSTEM_SECTIONS[substr($id, 7)] ?? null;
        // F17a.6: the window of a module (Settings → Modules → its icon): the modules the reader sees in that folder -
        // the owner of the installation every installed one (also off), a member the enabled ones for them
        if ($row === null && $kind === 'setting' && str_starts_with($id, 'module.')) {
            $m = function_exists('co_modules') ? (co_modules($db)[substr($id, 7)] ?? null) : null;
            if ($m && (!empty($acc['admin']) || ($m['enabled'] && co_module_for_env($m, $env)))) {
                return ['setting', (string)($m['manifest']['title'] ?? $m['id']), co_desk_module_icon($m), $m['id']];
            }
            return null;
        }
        // the family room is for a household of more than one person (SPEC §3.6c п. 2.1)
        if ($kind === 'app' && $id === 'family' && (int)(co_obj_q($db, 'SELECT COUNT(*) AS n FROM members WHERE retired_utc IS NULL')[0]['n'] ?? 0) < 2) return null;
        return $row === null ? null : [$kind, $row[0], $row[1], 'co'];
    }
    if ($kind !== 'app' || !function_exists('co_modules')) return null;
    $m = co_modules($db)[$mod] ?? null;
    if (!$m || !co_desk_module_on($db, $m, $env)) return null;
    foreach (co_module_ui($m) as $u) {
        if ($u['slot'] === 'ui.page' && ($u['app'] ?? false) === true && $u['id'] === $id) {
            $label = (string)($u['label'] ?? '') !== '' ? $u['label'] : ((string)$u['title'] !== '' ? $u['title'] : (string)($m['manifest']['title'] ?? $m['id']));
            return ['app', $label, (string)($u['icon'] ?? ''), $m['id']];
        }
    }
    return null;
}

/** The module is on and for this person (no envs = everybody; the person's own switch is not "off"). */
function co_desk_module_on(mysqli $db, array $m, string $env): bool
{
    return $m['enabled'] && co_module_for_env($m, $env) && co_module_person_mode($db, $m, $env) !== 'off';
}

function co_desk_module_has_settings(array $m): bool
{
    if (co_module_personal($m) || (function_exists('co_app_notify_allowed') && co_app_notify_allowed($m))) return true;
    foreach (co_module_ui($m) as $u) if ($u['slot'] === 'ui.settings') return true;
    return false;
}

/** The icon of a module's tile in Settings: its app's, else any page's. */
function co_desk_module_icon(array $m): string
{
    return co_module_icon($m);
}

/**
 * obj_get for an app / setting / folder address: the live card at level 4 (fn = the label, photo = the icon, prodid = the
 * module - SPEC §3.6c п. 1.2), or null when the address is none of these (the caller goes on) - level 0 and a missing
 * object throw CoObjNotFound alike.
 */
function co_desk_card(mysqli $db, array $acc, string $addr): ?array
{
    try {
        $a = co_obj_parse($addr);
    } catch (InvalidArgumentException) {
        return null;
    }
    $kind = $a['path'][0]['type'] ?? '';
    // ours: the core's app / setting / folder and the apps of modules; a module's own kind "folder" or "setting" is not (it goes on)
    if (count($a['path']) !== 1 || !($kind === 'app' || ($a['module'] === 'co' && in_array($kind, ['setting', 'folder'], true)))) return null;
    $t = co_desk_target($db, $acc, $addr);
    if ($t === null) throw new CoObjNotFound('not_found');
    $note = ['app' => 'app', 'setting' => 'tile of Settings', 'folder' => 'service folder'][$t[0]];
    $c = ['addr' => co_obj_normalize($addr), 'kind' => $t[0], 'fn' => $t[1], 'status' => 'live', 'level' => CO_OBJ_FULL, 'rev' => 0, 'prodid' => $t[3], 'note' => $note];
    if ($t[2] !== '') $c['photo'] = $t[2];
    return $c;
}

// ---------- the stored desk ----------

function co_desk_blank(): array
{
    return ['pins' => [], 'taskbar' => [], 'layout' => ['phone' => [], 'pc' => []], 'rev' => 0];
}

/** The stored desk of the environment (rev ≥ 1), or null when it has none yet (the client builds the default or migrates). */
function co_desk_read(mysqli $db, string $env, bool $lock = false): ?array
{
    $row = co_obj_q($db, "SELECT data FROM kv WHERE scope = ? AND name = 'desk'" . ($lock ? ' FOR UPDATE' : ''), ['env/' . $env])[0] ?? null;
    $d = $row ? json_decode((string)$row['data'], true) : null;
    return is_array($d) && isset($d['pins']) ? $d + co_desk_blank() : null;
}

function co_desk_get(mysqli $db, array $acc): array
{
    $d = co_desk_read($db, (string)$acc['myEnv']);
    return ['ok' => true, 'desk' => $d, 'rev' => $d ? (int)$d['rev'] : 0];
}

/** A list of addresses: strings, valid, normalized, no repeats, at most $max. */
function co_desk_addr_list(mixed $v, int $max, string $what): array
{
    if ($v === null) return [];
    if (!is_array($v) || !array_is_list($v)) throw new InvalidArgumentException($what . ' must be a list');
    $out = [];
    foreach ($v as $a) {
        if (!is_string($a)) throw new InvalidArgumentException($what . ': an address is a string');
        $n = co_obj_normalize($a);
        if (!isset($out[$n])) $out[$n] = true;
    }
    if (count($out) > $max) throw new InvalidArgumentException($what . ': at most ' . $max);
    return array_keys($out);
}

/**
 * The desk as the client sent it, checked and put in order: pins unique by normalized address with title ≤ 40 and icon ≤ 8
 * characters (no markup), the taskbar (≤ 12 addresses) its own list, each device class lists every pin once (the missing ones
 * at the end).
 * Throws InvalidArgumentException.
 */
function co_desk_clean(mixed $in): array
{
    if (!is_array($in) || array_is_list($in) && $in) throw new InvalidArgumentException('desk must be an object');
    $pins = [];
    $rows = $in['pins'] ?? [];
    if (!is_array($rows) || !array_is_list($rows)) throw new InvalidArgumentException('pins must be a list');
    foreach ($rows as $p) {
        if (!is_array($p) || !is_string($p['addr'] ?? null)) throw new InvalidArgumentException('a pin needs an addr');
        $addr = co_obj_normalize($p['addr']);
        if (isset($pins[$addr])) continue;
        $pin = ['addr' => $addr];
        foreach (['title' => CO_DESK_TITLE_MAX, 'icon' => CO_DESK_ICON_MAX] as $k => $max) {
            if (!isset($p[$k]) || $p[$k] === '') continue;
            if (!is_string($p[$k])) throw new InvalidArgumentException($k . ' must be a string');
            $s = trim($p[$k]);
            if (mb_strlen($s) > $max) throw new InvalidArgumentException($k . ' is longer than ' . $max);
            // control, markup and format characters (bidi overrides, zero width); the zero width joiner of emoji stays
            if (preg_match('/[\x00-\x1f<>]|(?!\x{200D})\p{Cf}/u', $s)) throw new InvalidArgumentException($k . ' has forbidden characters');
            if ($s !== '') $pin[$k] = $s;
        }
        $pins[$addr] = $pin;
    }
    if (count($pins) > CO_DESK_PINS_MAX) throw new InvalidArgumentException('at most ' . CO_DESK_PINS_MAX . ' pins');
    $have = array_keys($pins);
    $keep = static fn(array $l): array => array_values(array_filter($l, static fn(string $a): bool => isset($pins[$a])));
    $taskbar = co_desk_addr_list($in['taskbar'] ?? null, CO_DESK_TASKBAR_MAX, 'taskbar');
    $lay = $in['layout'] ?? [];
    if (!is_array($lay)) throw new InvalidArgumentException('layout must be an object');
    $layout = [];
    foreach (CO_DESK_CLASSES as $cls) {
        $l = $keep(co_desk_addr_list($lay[$cls] ?? null, CO_DESK_PINS_MAX, 'layout.' . $cls));
        $layout[$cls] = array_merge($l, array_values(array_diff($have, $l)));
    }
    $out = ['pins' => array_values($pins), 'taskbar' => $taskbar, 'layout' => $layout];
    if (array_key_exists('pages', $in) && $in['pages'] !== null) $out['pages'] = co_desk_clean_pages($in['pages'], $pins);
    return $out;
}

/** cfg of a widget: an object of at most 8 short keys with strings (≤ 2000 characters), numbers or booleans. */
function co_desk_clean_cfg(mixed $v): array
{
    if (!is_array($v) || (array_is_list($v) && $v)) throw new InvalidArgumentException('cfg must be an object');
    if (count($v) > CO_DESK_CFG_KEYS) throw new InvalidArgumentException('cfg: at most ' . CO_DESK_CFG_KEYS . ' keys');
    $out = [];
    foreach ($v as $k => $x) {
        if (!is_string($k) || !preg_match('/^[A-Za-z][A-Za-z0-9_]{0,23}$/D', $k)) throw new InvalidArgumentException('cfg: bad key');
        if (is_string($x)) {
            if (mb_strlen($x) > CO_DESK_CFG_TEXT) throw new InvalidArgumentException('cfg.' . $k . ' is longer than ' . CO_DESK_CFG_TEXT);
            // line breaks and tabs of a note stay; other control and format characters do not
            if (preg_match('/[\x00-\x08\x0b-\x1f\x7f]|(?!\x{200D})\p{Cf}/u', $x)) throw new InvalidArgumentException('cfg.' . $k . ' has forbidden characters');
        } elseif (!is_bool($x) && !is_int($x) && !(is_float($x) && is_finite($x))) {
            throw new InvalidArgumentException('cfg.' . $k . ' must be a string, a number or a boolean');
        }
        $out[$k] = $x;
    }
    return $out;
}

/**
 * The pages of both device classes, checked: shapes, the grid, no overlaps, pins only of pins[] (each once per class),
 * the size of a core widget within its limits. Which module widgets the person has is checked by co_desk_put.
 */
function co_desk_clean_pages(mixed $in, array $pins): array
{
    if (!is_array($in) || (array_is_list($in) && $in)) throw new InvalidArgumentException('pages must be an object');
    $out = [];
    foreach (CO_DESK_CLASSES as $cls) {
        [$cols, $rows] = CO_DESK_GRID[$cls];
        $list = $in[$cls] ?? [];
        if (!is_array($list) || !array_is_list($list)) throw new InvalidArgumentException("pages.$cls must be a list");
        if (count($list) > CO_DESK_PAGES_MAX) throw new InvalidArgumentException("pages.$cls: at most " . CO_DESK_PAGES_MAX . ' pages');
        $ids = $pinned = $pageIds = [];
        $pages = [];
        foreach ($list as $pi => $page) {
            if (!is_array($page) || (array_is_list($page) && $page)) throw new InvalidArgumentException("pages.$cls[$pi] must be an object");
            $pid = $page['id'] ?? '';
            if (!is_string($pid) || !preg_match('/^[a-z0-9-]{1,24}$/D', $pid) || isset($pageIds[$pid])) throw new InvalidArgumentException("pages.$cls[$pi]: bad or repeated id");
            $pageIds[$pid] = true;
            $items = $page['items'] ?? [];
            if (!is_array($items) || !array_is_list($items)) throw new InvalidArgumentException("pages.$cls[$pi].items must be a list");
            if (count($items) > CO_DESK_ITEMS_MAX) throw new InvalidArgumentException("pages.$cls[$pi]: at most " . CO_DESK_ITEMS_MAX . ' items');
            $cells = [];
            $clean = [];
            foreach ($items as $it) {
                if (!is_array($it)) throw new InvalidArgumentException('an item must be an object');
                $id = $it['id'] ?? '';
                $type = $it['type'] ?? '';
                if (!is_string($id) || !preg_match('/^[a-z0-9-]{1,24}$/D', $id) || isset($ids[$id])) throw new InvalidArgumentException("pages.$cls: bad or repeated item id");
                $ids[$id] = true;
                if (!is_string($type) || !($type === 'pin' || isset(CO_DESK_CORE_WIDGETS[$type]) || preg_match('#^[a-z0-9][a-z0-9-]{0,62}/[A-Za-z0-9_-]{1,40}$#D', $type))) {
                    throw new InvalidArgumentException("item $id: unknown type");
                }
                $n = [];
                foreach (['x', 'y', 'w', 'h'] as $k) {
                    if (!is_int($it[$k] ?? null)) throw new InvalidArgumentException("item $id: $k must be a whole number");
                    $n[$k] = $it[$k];
                }
                if ($n['x'] < 0 || $n['y'] < 0 || $n['w'] < 1 || $n['h'] < 1 || $n['x'] + $n['w'] > $cols || $n['y'] + $n['h'] > $rows) {
                    throw new InvalidArgumentException("item $id is outside the grid of {$cols}×{$rows}");
                }
                $row = ['id' => $id, 'type' => $type] + $n;
                if ($type === 'pin') {
                    $addr = is_string($it['addr'] ?? null) ? co_obj_normalize($it['addr']) : '';
                    if ($addr === '' || !isset($pins[$addr])) throw new InvalidArgumentException("item $id: a pin item needs the address of a pin");
                    if (isset($pinned[$addr])) throw new InvalidArgumentException("item $id: the pin is on the desk twice");
                    if ($n['w'] !== 1 || $n['h'] !== 1) throw new InvalidArgumentException("item $id: a pin is one cell");
                    $pinned[$addr] = true;
                    $row['addr'] = $addr;
                } elseif (isset(CO_DESK_CORE_WIDGETS[$type])) {
                    [$min, $max] = CO_DESK_CORE_WIDGETS[$type];
                    if ($n['w'] < min($min[0], $cols) || $n['h'] < $min[1] || $n['w'] > $max[0] || $n['h'] > $max[1]) {
                        throw new InvalidArgumentException("item $id: size out of the limits of $type");
                    }
                }
                if (array_key_exists('cfg', $it) && $it['cfg'] !== null) {
                    $cfg = co_desk_clean_cfg($it['cfg']);
                    if ($cfg) $row['cfg'] = $cfg;
                }
                for ($x = $n['x']; $x < $n['x'] + $n['w']; $x++) {
                    for ($y = $n['y']; $y < $n['y'] + $n['h']; $y++) {
                        if (isset($cells["$x,$y"])) throw new InvalidArgumentException("item $id overlaps " . $cells["$x,$y"]);
                        $cells["$x,$y"] = $id;
                    }
                }
                $clean[] = $row;
            }
            $pages[] = ['id' => $pid, 'items' => $clean];
        }
        $out[$cls] = $pages;
    }
    return $out;
}

/**
 * Widgets of the modules the person has now: "<module>/<widget>" => [min [w, h], max [w, h]]; CO Web 0.171.0 also the
 * person's own widgets "own/<id>" (ownwidgets-lib.php; the module id `own` is reserved for them).
 */
function co_desk_module_widgets(mysqli $db, string $env): array
{
    $out = function_exists('co_ownw_limits') ? co_ownw_limits($db, $env) : [];
    if (!function_exists('co_modules')) return $out;
    foreach (co_modules($db) as $m) {
        if ($m['id'] === 'own' || !co_desk_module_on($db, $m, $env)) continue;
        foreach (co_module_ui($m) as $u) {
            if ($u['slot'] === 'ui.widget' && isset($u['size'])) $out[$m['id'] . '/' . $u['id']] = [$u['size']['min'], $u['size']['max']];
        }
    }
    return $out;
}

/**
 * Module widgets of a put: a type new to its item (not on the stored desk under the same id) must be a widget of a module
 * that is on for the person, its size within the limits of its manifest. Throws InvalidArgumentException.
 */
function co_desk_check_widgets(mysqli $db, string $env, array $pages, ?array $stored): void
{
    $had = [];
    foreach (CO_DESK_CLASSES as $cls) {
        foreach ($stored['pages'][$cls] ?? [] as $p) foreach ($p['items'] ?? [] as $it) $had[$cls . ':' . ($it['id'] ?? '')] = $it['type'] ?? '';
    }
    $have = null;
    foreach (CO_DESK_CLASSES as $cls) {
        foreach ($pages[$cls] as $p) {
            foreach ($p['items'] as $it) {
                if ($it['type'] === 'pin' || isset(CO_DESK_CORE_WIDGETS[$it['type']])) continue;
                $have ??= co_desk_module_widgets($db, $env);
                $spec = $have[$it['type']] ?? null;
                if ($spec === null) {
                    if (($had[$cls . ':' . $it['id']] ?? null) === $it['type']) continue;
                    throw new InvalidArgumentException('widget ' . $it['type'] . ': no such widget of a module that is on for you');
                }
                [$min, $max] = $spec;
                $cols = CO_DESK_GRID[$cls][0];
                if ($it['w'] < min($min[0], $cols) || $it['h'] < $min[1] || $it['w'] > $max[0] || $it['h'] > $max[1]) {
                    throw new InvalidArgumentException('widget ' . $it['type'] . ': size out of its limits');
                }
            }
        }
    }
}

/** The stored pages without the pin items of pins that are gone (for a put of an older CO Web that sends no pages). */
function co_desk_keep_pages(?array $stored, array $pins): ?array
{
    if (!is_array($stored['pages'] ?? null)) return null;
    $have = array_flip(array_column($pins, 'addr'));
    return co_desk_pages_filter($stored['pages'], static fn(array $it): bool => ($it['type'] ?? '') !== 'pin' || isset($have[$it['addr'] ?? '']));
}

/** Pages of both classes with only the items $keep says yes to. */
function co_desk_pages_filter(array $pages, callable $keep): array
{
    $out = [];
    foreach (CO_DESK_CLASSES as $cls) {
        $out[$cls] = array_map(static fn(array $p): array => ['id' => (string)($p['id'] ?? ''), 'items' => array_values(array_filter($p['items'] ?? [], $keep))],
            is_array($pages[$cls] ?? null) ? $pages[$cls] : []);
    }
    return $out;
}

/**
 * desk_put {desk, expectRev}: the whole desk replaces the stored one when expectRev is the stored revision (0 = there is
 * none), else CoDeskConflict with the stored copy (also when the lock was lost to a concurrent first put: deadlock /
 * lock wait). Addresses that were not on the stored desk must be objects the person reads in full (level 4: co_obj_get;
 * an object of another environment is pinned by its own address when shared with them), the others stay as they are (an
 * object that closed since shows as a plate). Not pinnable ones: on the first put (expectRev 0, the default desk or the
 * migration) they are left out and listed as `dropped` - one lost share must not leave a person with no desk; on any
 * later put the whole put is refused with CoDeskRejected carrying the list, and the client sends the rest again.
 */
function co_desk_put(mysqli $db, array $acc, array $in): array
{
    $env = (string)$acc['myEnv'];
    if (!array_key_exists('expectRev', $in) || !is_int($in['expectRev']) && !(is_string($in['expectRev']) && ctype_digit($in['expectRev']))) {
        throw new InvalidArgumentException('expectRev is required');
    }
    $expect = (int)$in['expectRev'];
    $desk = co_desk_clean($in['desk'] ?? null);
    if (strlen(co_db_json($desk)) > CO_DESK_BYTES_MAX) throw new InvalidArgumentException('desk is too big');
    $db->begin_transaction();
    try {
        co_obj_q($db, "INSERT IGNORE INTO kv (scope, name, data, sha, updated_utc) VALUES (?, 'desk', '{}', '', UTC_TIMESTAMP(3))", ['env/' . $env]);
        $cur = co_desk_read($db, $env, true);
        $rev = $cur ? (int)$cur['rev'] : 0;
        if ($rev !== $expect) throw new CoDeskConflict($cur ?? co_desk_blank());
        if (isset($desk['pages'])) co_desk_check_widgets($db, $env, $desk['pages'], $cur);
        $had = [];
        foreach ($cur['pins'] ?? [] as $p) $had[(string)$p['addr']] = true;
        foreach ($cur['taskbar'] ?? [] as $a) $had[(string)$a] = true;
        $bad = [];
        foreach (array_unique(array_merge(array_column($desk['pins'], 'addr'), $desk['taskbar'])) as $addr) {
            if (isset($had[$addr])) continue;
            try {
                $c = co_obj_get($db, $acc, $addr);
            } catch (CoObjNotFound) {
                $c = null;
            }
            if ($c === null || (int)($c['level'] ?? 0) < CO_OBJ_FULL) $bad[] = $addr;
        }
        $dropped = [];
        if ($bad) {
            if ($expect !== 0) throw new CoDeskRejected($bad);
            $dropped = $bad;
            $out = static fn(array $l): array => array_values(array_diff($l, $bad));
            $desk['pins'] = array_values(array_filter($desk['pins'], static fn(array $p): bool => !in_array($p['addr'], $bad, true)));
            $desk['taskbar'] = $out($desk['taskbar']);
            $desk['layout'] = ['phone' => $out($desk['layout']['phone']), 'pc' => $out($desk['layout']['pc'])];
            if (isset($desk['pages'])) {
                $desk['pages'] = co_desk_pages_filter($desk['pages'], static fn(array $it): bool => $it['type'] !== 'pin' || !in_array($it['addr'], $bad, true));
            }
        }
        if (!isset($desk['pages'])) {
            $kept = co_desk_keep_pages($cur, $desk['pins']);
            if ($kept !== null) $desk['pages'] = $kept;
        }
        $desk['rev'] = $rev + 1;
        $data = co_db_json($desk);
        co_obj_q($db, "UPDATE kv SET data = ?, sha = ?, updated_utc = UTC_TIMESTAMP(3) WHERE scope = ? AND name = 'desk'", [$data, hash('sha256', $data), 'env/' . $env]);
        $db->commit();
        return ['ok' => true, 'desk' => $desk, 'rev' => $desk['rev']] + ($dropped ? ['dropped' => $dropped] : []);
    } catch (mysqli_sql_exception $e) {
        $db->rollback();
        // a deadlock (1213) or a lock wait timeout (1205) between concurrent puts: the stored copy decides, the client merges
        if (in_array((int)$e->getCode(), [1213, 1205], true)) throw new CoDeskConflict(co_desk_read($db, $env) ?? co_desk_blank());
        throw $e;
    } catch (Throwable $e) {
        $db->rollback();
        throw $e;
    }
}

/**
 * recent_chats {limit ≤ 30} (CO Web 0.170.0, the widget Recent chats of the desk): the newest chats of the person's own
 * projects in one query - not of archived or family projects, not archived or deleted chats. Own environment only.
 */
function co_desk_recent_chats(mysqli $db, array $acc, array $in): array
{
    $env = (string)($acc['myEnv'] ?? '');
    if ($env === '' || ($acc['scopeChat'] ?? null) !== null) throw new CoObjNotFound('not_found');
    $limit = max(1, min(30, (int)($in['limit'] ?? 10)));
    $titles = [];
    foreach (co_obj_q($db, 'SELECT project_id, title, data FROM projects WHERE env = ? AND archived = 0', [$env]) as $p) {
        $d = json_decode((string)$p['data'], true);
        if (is_array($d) && (!empty($d['family']) || !empty($d['archived']))) continue;
        $titles[(string)$p['project_id']] = (string)($p['title'] ?? '');
    }
    if (!$titles) return ['ok' => true, 'chats' => []];
    $ids = array_keys($titles);
    $marks = implode(',', array_fill(0, count($ids), '?'));
    $out = [];
    // archived, deleted and draft chats are known only from their data: read in batches until there are enough
    $batch = max(40, $limit * 4);
    for ($offset = 0; count($out) < $limit; $offset += $batch) {
        $rows = co_obj_q($db, "SELECT chat_id, project_id, title, updated_utc, data FROM chats WHERE project_id IN ($marks)
                               ORDER BY updated_utc DESC, chat_id DESC LIMIT $batch OFFSET $offset", $ids);
        foreach ($rows as $c) {
            $d = json_decode((string)$c['data'], true);
            if (is_array($d) && (!empty($d['archived']) || !empty($d['deletedUtc']) || !empty($d['draft']))) continue;
            $pid = (string)$c['project_id'];
            $out[] = ['chatId' => (string)$c['chat_id'], 'projectId' => $pid, 'projectTitle' => $titles[$pid],
                'title' => (string)($c['title'] ?? ''), 'updatedUtc' => co_db_iso($c['updated_utc'] ?? null)];
            if (count($out) >= $limit) break;
        }
        if (count($rows) < $batch) break;
    }
    return ['ok' => true, 'chats' => $out];
}

// ---------- service folders (10e, SPEC §3.6b): schedule, watchers, system ----------

/** Lines the site's own cron leaves in the meta table: id => [title, every, meta key, shape of the value]. */
const CO_FOLDER_SITE_TASKS = [
    'drive-sync' => ['Drive → database sync', 'every minute', 'drive_sync_ok', 'utc'],
    'files-sync' => ['Chat files sync', 'every minute', 'files_sync_utc', 'utc'],
    'db-backup' => ['Database backup', 'daily after 03:00', 'db_backup_day', 'day'],
];

/** Is the person of this environment the owner of the installation? (the owner's switch decides the rights below) */
function co_folder_is_owner(array $acc): bool
{
    $env = (string)$acc['myEnv'];
    return function_exists('co_is_owner_env') ? co_is_owner_env($env) : !empty($acc['admin']);
}

/** The scheduled services and daemons of the modules that are on for this person (manifest provides.services). */
function co_folder_services(mysqli $db, string $env): array
{
    $out = [];
    if (!function_exists('co_modules')) return $out;
    foreach (co_modules($db) as $m) {
        if (!co_desk_module_on($db, $m, $env)) continue;
        foreach (is_array($m['manifest']['provides']['services'] ?? null) ? $m['manifest']['provides']['services'] : [] as $sv) {
            if (!is_array($sv) || !is_string($sv['id'] ?? null)) continue;
            $kind = ($sv['kind'] ?? '') === 'daemon' ? 'daemon' : 'schedule';
            $mt = (string)($m['manifest']['title'] ?? $m['id']);
            $row = ['kind' => 'service', 'id' => $m['id'] . '/' . $sv['id'], 'module' => $m['id'], 'moduleTitle' => $mt,
                'title' => $mt . ': ' . $sv['id'], 'serviceKind' => $kind, 'state' => 'on'];
            foreach (['cron', 'every'] as $k) if (is_string($sv[$k] ?? null) && $sv[$k] !== '') $row[$k] = mb_substr($sv[$k], 0, 60);
            if (is_string($sv['windowsTask'] ?? null)) $row['windowsTask'] = mb_substr($sv['windowsTask'], 0, 80);
            $out[] = $row;
        }
    }
    return $out;
}

/**
 * The Watchers folder (F15.3, watchers-lib.php): the watchers of the person's modules and the watcher schedules of their
 * projects, with their state. A service that no watcher stands for has no state to report: it is a scheduled job of the
 * Schedule folder only.
 */
function co_folder_watchers(mysqli $db, array $acc): array
{
    $real = function_exists('co_watchers_list') ? co_watchers_list($db, $acc)['watchers'] : [];
    return array_map(static fn(array $w): array => ['kind' => 'watcher', 'id' => $w['module'] . '/' . $w['id'], 'state' => $w['status'], 'mark' => 'watcher',
        'watcherKind' => $w['kind'] ?? 'module'] + $w, $real);
}

/** The services of the person's modules a watcher stands for ("<module>/<service>" => true): the Schedule folder marks them. */
function co_folder_watched(mysqli $db, string $env): array
{
    $covered = [];
    foreach (function_exists('co_modules') && function_exists('co_watchers_declared') ? co_modules($db) : [] as $m) {
        if (!co_desk_module_on($db, $m, $env)) continue;
        foreach (co_watchers_declared($m) as $w) if (co_watcher_for_env($w, $env)) $covered[$m['id'] . '/' . $w['service']] = true;
    }
    return $covered;
}

/** The site's own scheduled tasks with the last run the database knows (meta); the crontab itself is not readable here. */
function co_folder_site_tasks(mysqli $db): array
{
    $out = [];
    foreach (CO_FOLDER_SITE_TASKS as $id => [$title, $every, $key, $shape]) {
        $v = (string)(co_obj_q($db, 'SELECT v FROM meta WHERE k = ?', [$key])[0]['v'] ?? '');
        $last = null;
        if ($v !== '') {
            if ($shape === 'day') $last = $v . 'T00:00:00Z';
            elseif (preg_match('/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d/', $v)) $last = str_replace(' ', 'T', substr($v, 0, 19)) . 'Z';
        }
        $out[] = ['kind' => 'site', 'id' => 'site/' . $id, 'title' => $title, 'serviceKind' => 'schedule', 'every' => $every, 'state' => 'on', 'last' => $last];
    }
    return $out;
}

/** Rows of the System folder with what this person may do to each: view always, edit by the level of rights (SPEC §3.4a п. 9a). */
function co_folder_system(mysqli $db, array $acc): array
{
    $env = (string)$acc['myEnv'];
    $owner = co_folder_is_owner($acc);
    $profile = co_obj_q($db, "SELECT data FROM kv WHERE scope = ? AND name = 'profile'", ['env/' . $env])[0]['data'] ?? null;
    $pd = $profile ? json_decode((string)$profile, true) : null;
    $reflex = is_array($pd) && is_string($pd['text'] ?? null) ? mb_strlen($pd['text']) : 0;
    $rules = (int)(co_obj_q($db, "SELECT COUNT(*) AS n FROM memory_candidates WHERE kind = 'rule' AND status = 'pending' AND target_env = ?", [$env])[0]['n'] ?? 0);
    $dossier = (int)(co_obj_q($db, "SELECT COUNT(*) AS n FROM dossier WHERE env = ? AND status = 'active'", [$env])[0]['n'] ?? 0);
    $projects = (int)(co_obj_q($db, 'SELECT COUNT(*) AS n FROM projects WHERE env = ?', [$env])[0]['n'] ?? 0);
    $modRules = 0;
    if (function_exists('co_modules') && function_exists('co_module_context')) {
        foreach (co_modules($db) as $m) {
            if (co_desk_module_on($db, $m, $env)) $modRules += count(co_module_context($m)) + (function_exists('co_module_modes') ? count(co_module_modes($m)) : 0);
        }
    }
    // no secret is listed: texts of the rules and files only; the General context is the owner's own file
    $rows = [];
    if ($owner) $rows[] = ['id' => 'context', 'title' => 'General context (CONTEXT.md)', 'icon' => '📄', 'edit' => 'owner', 'canEdit' => true, 'count' => null];
    $rows[] = ['id' => 'instincts', 'title' => 'Instincts', 'icon' => '🧬', 'edit' => 'owner', 'canEdit' => $owner, 'count' => null,
        'note' => 'Part of the program: changed in a release by the owner, the same for everybody'];
    $rows[] = ['id' => 'reflexes', 'title' => 'Reflexes of the environment', 'icon' => '⚡', 'edit' => 'self', 'canEdit' => true, 'count' => $reflex, 'unit' => 'characters'];
    $rows[] = ['id' => 'corrections', 'title' => 'Corrections', 'icon' => '✏️', 'edit' => 'self', 'canEdit' => true, 'count' => $rules, 'unit' => 'waiting'];
    $rows[] = ['id' => 'dossier', 'title' => 'Dossier', 'icon' => '📇', 'edit' => 'self', 'canEdit' => true, 'count' => $dossier, 'unit' => 'rows'];
    $rows[] = ['id' => 'memory', 'title' => 'Memory of the projects', 'icon' => '🧠', 'edit' => 'project', 'canEdit' => true, 'count' => $projects, 'unit' => 'projects'];
    $rows[] = ['id' => 'module-rules', 'title' => 'Rules of the modules', 'icon' => '🧩', 'edit' => 'owner', 'canEdit' => $owner, 'count' => $modRules, 'unit' => 'rules'];
    return $rows;
}

/** The counter of the System folder: corrections waiting for the person. */
function co_folder_system_count(array $rows): int
{
    $n = 0;
    foreach ($rows as $r) if ($r['id'] === 'corrections') $n += (int)$r['count'];
    return $n;
}

/**
 * folder_get {id}: what a service folder of the person's own environment holds - a query to the data each time, nothing is
 * copied. id = * gives only the counters of all folders (the badges). waiting (the inbox), recent (this browser) and incoming (the Inbox project, F15.4) are lists of the shell itself, here
 * only their name. A restricted job, another environment and an unknown folder are the same not_found as a missing object.
 * @throws CoObjNotFound
 */
function co_folder_get(mysqli $db, array $acc, array $in): array
{
    $env = (string)($acc['myEnv'] ?? '');
    if ($env === '' || ($acc['scopeChat'] ?? null) !== null || !co_obj_member($db, $env)) throw new CoObjNotFound('not_found');
    $id = is_string($in['id'] ?? null) ? $in['id'] : '';
    if ($id !== '*' && !isset(CO_DESK_CORE_FOLDERS[$id])) throw new CoObjNotFound('not_found');
    $svc = co_folder_services($db, $env);
    $watched = co_folder_watched($db, $env);
    $schedule = array_merge(array_values(array_map(static fn(array $r): array => $r + (isset($watched[$r['id']]) ? ['watcher' => true] : []),
        array_filter($svc, static fn(array $r): bool => $r['serviceKind'] === 'schedule'))), co_folder_site_tasks($db));
    if ($id === '*') {
        return ['ok' => true, 'counts' => ['schedule' => count($schedule), 'watchers' => count(co_folder_watchers($db, $acc)), 'system' => co_folder_system_count(co_folder_system($db, $acc))]];
    }
    [$title, $icon] = CO_DESK_CORE_FOLDERS[$id];
    $out = ['ok' => true, 'id' => $id, 'title' => $title, 'icon' => $icon, 'items' => []];
    if ($id === 'schedule') {
        $out['items'] = $schedule;
        $out['hint'] = 'Schedules of projects are listed from their schedules.json. The tasks of Windows Task Scheduler are not reported by Bridge yet: a module names its task.';
    } elseif ($id === 'watchers') {
        $out['items'] = co_folder_watchers($db, $acc);
        $out['hint'] = 'Watchers of your modules and the schedules of your projects marked "watcher": true (state, schedule, reports, pause: the Watchers page). Jobs that only run on time are in the Schedule folder.';
    } elseif ($id === 'system') {
        $out['items'] = co_folder_system($db, $acc);
    }
    $out['count'] = $id === 'system' ? co_folder_system_count($out['items']) : count($out['items']);
    return $out;
}
