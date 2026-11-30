<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// desk-lib.php (Freedom F17a.1, SPEC §3.6c п. 1.2, 1.5, 9): the desk of an environment and the addresses of what it holds.
//   1. Cards of the core's own objects of kinds app, setting and folder (obj_get): aiwb://<env>/<module>/app/<pageId>
//      (the core's own: co/app/explorer, co/app/family, co/app/settings), aiwb://<env>/co/setting/<id>,
//      aiwb://<env>/co/folder/<id>. They belong to one environment and are for it alone: another environment, a
//      restricted job outside the chat and an object that is not there (a module switched off for the person) all give
//      level 0, the same not_found as a missing address. They carry no links and no tombstone before F17a.3.
//   2. User ops desk_get / desk_put: kv env/<env> desk = {pins[], taskbar[], layout: {phone[], pc[]}, rev}. A pin is
//      {addr, title?, icon?} - not an object, no address of its own. One set per environment, the order per device class;
//      rev is the etag: a put with another expected revision is refused with 409 and the current copy (the client merges
//      by address). Only the session of the person's own environment reaches it (user ops; never the host key, never an
//      agent), and a put pins only what the person reads in full (level 4).
declare(strict_types=1);

const CO_DESK_PINS_MAX = 60;
const CO_DESK_TASKBAR_MAX = 12;
const CO_DESK_TITLE_MAX = 40;
const CO_DESK_ICON_MAX = 8;
const CO_DESK_BYTES_MAX = 65536;
const CO_DESK_CLASSES = ['phone', 'pc'];

/** Core apps: id => [label, icon]. (CO Browser, co/app/browser, comes with F17a.4.) */
const CO_DESK_CORE_APPS = ['explorer' => ['Explorer', '🗂'], 'family' => ['Family', '👪'], 'settings' => ['Settings', '⚙️']];
/** Fixed Settings tiles of the core; module.<id> tiles come from the modules. */
const CO_DESK_CORE_SETTINGS = ['system' => ['System', '🖥'], 'modules' => ['Modules', '🧩']];
/** Service folders that exist now (watchers, schedule and system come with their own stages of F15 / F17a.4). */
const CO_DESK_CORE_FOLDERS = ['waiting' => ['Waiting for you', '⏳']];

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
        if ($row === null && $kind === 'setting' && str_starts_with($id, 'module.')) {
            $m = function_exists('co_modules') ? (co_modules($db)[substr($id, 7)] ?? null) : null;
            if ($m && co_desk_module_on($db, $m, $env) && co_desk_module_has_settings($m)) {
                return ['setting', (string)($m['manifest']['title'] ?? $m['id']), co_desk_module_icon($m), $m['id']];
            }
            return null;
        }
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
    $ui = co_module_ui($m);
    foreach ($ui as $u) if ($u['slot'] === 'ui.page' && ($u['app'] ?? false) === true && isset($u['icon'])) return $u['icon'];
    foreach ($ui as $u) if (isset($u['icon'])) return $u['icon'];
    return '';
}

/**
 * obj_get for an app / setting / folder address: the live card at level 4 (fn = the label, photo = the icon, prodid = the
 * module - SPEC §3.6c п. 1.2), or null when the address is none of these (the caller goes on) - level 0 and a missing
 * object throw CoObjNotFound alike.
 */
function co_desk_card(mysqli $db, array $acc, string $addr): ?array
{
    try {
        $kind = co_obj_parse($addr)['path'][0]['type'] ?? '';
    } catch (InvalidArgumentException) {
        return null;
    }
    if (!in_array($kind, ['app', 'setting', 'folder'], true) || count(co_obj_parse($addr)['path']) !== 1) return null;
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
            if (preg_match('/[\x00-\x1f<>]/u', $s)) throw new InvalidArgumentException($k . ' has forbidden characters');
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
    return ['pins' => array_values($pins), 'taskbar' => $taskbar, 'layout' => $layout];
}

/**
 * desk_put {desk, expectRev}: the whole desk replaces the stored one when expectRev is the stored revision (0 = there is
 * none), else CoDeskConflict with the stored copy. Pins that were not in the stored desk must be objects the person
 * reads in full (level 4: co_obj_get), the others stay as they are (an object that closed since shows as a plate).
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
        $had = [];
        foreach ($cur['pins'] ?? [] as $p) $had[(string)$p['addr']] = true;
        foreach ($cur['taskbar'] ?? [] as $a) $had[(string)$a] = true;
        foreach (array_merge(array_column($desk['pins'], 'addr'), $desk['taskbar']) as $addr) {
            if (isset($had[$addr])) continue;
            try {
                $c = co_obj_get($db, $acc, $addr);
            } catch (CoObjNotFound) {
                $c = null;
            }
            if ($c === null || (int)($c['level'] ?? 0) < CO_OBJ_FULL) throw new InvalidArgumentException('cannot pin ' . $addr . ': no full access, or no such object');
        }
        $desk['rev'] = $rev + 1;
        $data = co_db_json($desk);
        co_obj_q($db, "UPDATE kv SET data = ?, sha = ?, updated_utc = UTC_TIMESTAMP(3) WHERE scope = ? AND name = 'desk'", [$data, hash('sha256', $data), 'env/' . $env]);
        $db->commit();
        return ['ok' => true, 'desk' => $desk, 'rev' => $desk['rev']];
    } catch (Throwable $e) {
        $db->rollback();
        throw $e;
    }
}
