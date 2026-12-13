<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// modules-lib.php (schema 27, Freedom F10, SPEC §3.6): the server side of modules. The core knows no module by name:
// it reads the rows of `modules`, and a module comes in through extension points only.
//
// Server code of a module (SPEC §3.6 principle 4, decision 0.9.1): only a standard module (signed by the maintainers,
// checked at home by install/freedom_modules.py) may bring PHP. Its files live in ~/co-agent/modules/<id>/ and are
// included only while the module is enabled and every file matches the sha256 registered at install. The entry file
// (manifest server.entry) returns ['user' => [op => fn], 'push' => [...], 'host' => [...], 'routes' => [...],
// 'install' => fn, 'remove' => fn]; a handler gets the context of the call (co_module_ctx) and the request.
//   user  - db.php ops of signed-in members (session or bearer); CO Web calls them for the module's interface
//   push  - push.php ops with the push key (home PC services of a module, e.g. a status put)
//   host  - db.php ops with the host key
//   routes - agent/module.php?m=<id>&r=<route> (GET endpoints such as map tiles; the handler checks access itself)
//   uploads - agent/module.php?m=<id>&u=<name> (POST multipart from CO Web for the module's page, ext/1 coExt.upload;
//            the core admits only signed-in members and hands the handler their env, manifest server.uploads)
//   search - search.provider hooks (search-lib.php): 'expand' (other names of query words), 'chats' (one more ranked
//            list of chats, merged by rank with the core's full-text lists), 'items' (more results such as documents),
//            'text' (indexed text of a project file); manifest provides.search [{id, hooks}]
//   notify - copies of pushes (push-lib.php co_push_mirror): hook 'push' gets {envs, title, body, url, tag} of every push
//            the server sends, e.g. to write it to the person in a messenger; manifest provides.notify [{id, hooks}]
// Modules of one environment (F14c, apps made on the fly, SPEC §3.6a item 6): manifest `envs` names the environments a
// module is for (an own app: the env of the person it was made for). Other people get none of its pages, ops, actions
// or data; the owner still sees it in Settings to switch or remove it.
// A handler's context has $ctx['notify']({title, body?, tag?, open?, env?}) (F14b-3, apps-lib.php co_app_notify): a push
// of the module to its person, with the permission notify.push.
// Core op names always win: a module cannot take over an op of the core.
declare(strict_types=1);

require_once __DIR__ . '/lib.php';
require_once __DIR__ . '/db-lib.php';
require_once __DIR__ . '/members-lib.php';
require_once __DIR__ . '/push-lib.php';

const CO_EXT_VERSION = 1;
const CO_MODULE_ID_RE = '/^[a-z0-9][a-z0-9-]{0,62}$/D';
const CO_MODULE_OP_RE = '/^[a-z][a-z0-9_]{2,40}$/';
const CO_MODULE_PERSON_MODES = ['auto', 'ask', 'off'];
// ui.composer: a small page in the chat composer row (an input action such as voice input) that may put text into the
// message box (ext/1 coExt.input, permission composer.input); ui.page: a page in the centre with a button in the sidebar;
// ui.hint: a hidden page that reads the composer text (permission composer.read) and answers with a hint
// ui.messageCard (CO Web 0.138.0): a card page in a finished agent answer of the person's own chat ([[card <module>/<id> id=…]])
// ui.widget (CO Web 0.170.0): a widget of the desk (pages of a grid), size {min, max, default: [w, h]} in cells
const CO_MODULE_SLOTS = ['ui.header', 'ui.page', 'ui.panel', 'ui.settings', 'ui.composer', 'ui.hint', 'ui.chatPart', 'ui.messageCard', 'ui.widget'];
/** The largest widget: the width of the desk of a computer and its height (desk-lib.php CO_DESK_GRID). */
const CO_MODULE_WIDGET_MAX = [8, 6];
// ext/1 ui.chatPart (CO Web 0.131.0): the parts of a chat folder a module page may fill (SPEC §3.6b п. 1)
const CO_MODULE_CHAT_PARTS = ['context', 'correspondence', 'events', 'watchers'];
const CO_MODULE_NAME_RE = '/^[a-z][a-z0-9_-]{0,31}$/';

function co_module_home(string $id): string
{
    if (!preg_match(CO_MODULE_ID_RE, $id)) throw new InvalidArgumentException('bad module id');
    return co_agent_home() . '/co-agent/modules/' . $id;
}

/** Data folder of a module on the server (created 0700); kept when the module is disabled. */
function co_module_state_dir(string $id): string
{
    if (!preg_match(CO_MODULE_ID_RE, $id)) throw new InvalidArgumentException('bad module id');
    $d = co_push_state_dir() . '/modules/' . $id;
    if (!is_dir($d)) @mkdir($d, 0700, true);
    return $d;
}

function co_module_row(array $r): array
{
    $man = json_decode((string)$r['manifest_json'], true);
    $files = json_decode((string)$r['files_json'], true);
    return ['id' => (string)$r['id'], 'version' => (string)$r['version'], 'enabled' => (int)$r['enabled'] === 1,
        'standard' => (int)$r['standard'] === 1, 'publisher' => (string)$r['publisher'],
        'manifest' => is_array($man) ? $man : [], 'files' => is_array($files) ? $files : [],
        'installedUtc' => co_db_iso($r['installed_utc'] ?? null), 'updatedUtc' => co_db_iso($r['updated_utc'] ?? null)];
}

/** All installed modules by id (cached per request; $fresh after a change). Empty before schema 27. */
function co_modules(mysqli $db, bool $fresh = false): array
{
    static $cache = null;
    if ($cache !== null && !$fresh) return $cache;
    $cache = [];
    try {
        $res = $db->query('SELECT * FROM modules ORDER BY id');
        while ($r = $res->fetch_assoc()) $cache[(string)$r['id']] = co_module_row($r);
        $res->free();
    } catch (mysqli_sql_exception) {
        $cache = []; // schema < 27
    }
    return $cache;
}

function co_module_log(mysqli $db, string $id, string $action, string $version, string $by, array $detail = []): void
{
    $st = $db->prepare('INSERT INTO module_log (module_id, action, version, by_env, detail_json, utc) VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(3))');
    $json = json_encode((object)$detail, JSON_UNESCAPED_UNICODE);
    $st->bind_param('sssss', $id, $action, $version, $by, $json);
    $st->execute();
    $st->close();
}

/** Ops a module declares for one channel (user|push|host), checked against the name rule. */
function co_module_ops(array $m, string $via): array
{
    $ops = $m['manifest']['server']['ops'][$via] ?? [];
    return array_values(array_filter(is_array($ops) ? $ops : [], static fn($o): bool => is_string($o) && preg_match(CO_MODULE_OP_RE, $o) === 1));
}

/** Upload names a module declares (manifest server.uploads), checked against the name rule. */
function co_module_uploads(array $m): array
{
    $u = $m['manifest']['server']['uploads'] ?? [];
    return array_values(array_filter(is_array($u) ? $u : [], static fn($x): bool => is_string($x) && preg_match(CO_MODULE_NAME_RE, $x) === 1));
}

/**
 * Handlers of one hook group ('search', ...) of every enabled standard module that declares it (manifest
 * provides.<group>: [{id, hooks: [...]}]), in the order of the module list: [['module' => row, 'id' => provider id,
 * 'hooks' => [name => callable]]]. A module whose files fail the check is left out (logged), never breaks the core.
 */
function co_module_hooks(mysqli $db, string $group): array
{
    $out = [];
    foreach (co_modules($db) as $m) {
        $decl = $m['manifest']['provides'][$group] ?? null;
        if (!$m['enabled'] || !$m['standard'] || !is_array($decl) || !$decl) continue;
        try {
            $h = co_module_load($m)[$group] ?? null;
        } catch (Throwable $e) {
            error_log("module {$m['id']} $group: " . $e->getMessage());
            continue;
        }
        if (!is_array($h)) continue;
        foreach ($decl as $d) {
            $pid = is_array($d) ? (string)($d['id'] ?? '') : '';
            if (!preg_match(CO_MODULE_NAME_RE, $pid)) continue;
            $hooks = [];
            foreach (is_array($d['hooks'] ?? null) ? $d['hooks'] : [] as $name) {
                $fn = is_string($name) ? ($h[$pid][$name] ?? null) : null;
                if (is_callable($fn)) $hooks[$name] = $fn;
            }
            if ($hooks) $out[] = ['module' => $m, 'id' => $pid, 'hooks' => $hooks];
        }
    }
    return $out;
}

/** The enabled module that declares $op on channel $via, or null. */
function co_module_for_op(mysqli $db, string $via, string $op): ?array
{
    foreach (co_modules($db) as $m) {
        if ($m['enabled'] && in_array($op, co_module_ops($m, $via), true)) return $m;
    }
    return null;
}

/** Environments a module is for (manifest envs); [] = every member. */
function co_module_envs(array $m): array
{
    $e = $m['manifest']['envs'] ?? null;
    return is_array($e) ? array_values(array_filter($e, static fn($x): bool => is_string($x) && $x !== '')) : [];
}

/** Whether the module works for $env (no envs = everybody; a module of other environments never). */
function co_module_for_env(array $m, string $env): bool
{
    $e = co_module_envs($m);
    return !$e || in_array($env, $e, true);
}

/**
 * F14c: the key a person needs to load the files of a module of some environments (module.php ?k=): HMAC of the module
 * and the env with a secret of this server (created once, 0600). It never changes, so an open app is never reloaded
 * for a new key; modules_list hands it only to a person the module is for.
 */
function co_module_file_key(string $id, string $env): string
{
    static $secret = null;
    if ($secret === null) {
        $f = dirname(co_module_state_dir('x')) . '/.file-key';
        if (!is_file($f) && ($h = @fopen($f, 'x')) !== false) {
            fwrite($h, bin2hex(random_bytes(32)));
            fclose($h);
            @chmod($f, 0600);
        }
        $secret = trim((string)@file_get_contents($f));
        if (strlen($secret) < 64) throw new RuntimeException('module file key missing');
    }
    return substr(hash_hmac('sha256', "module-file|$id|$env", $secret), 0, 32);
}

/** Whether $key opens the files of module $m (a module without envs needs none). */
function co_module_file_key_ok(array $m, string $key): bool
{
    $envs = co_module_envs($m);
    if (!$envs) return true;
    if (!preg_match('/^[0-9a-f]{32}$/', $key)) return false;
    foreach ($envs as $e) if (hash_equals(co_module_file_key($m['id'], $e), $key)) return true;
    return false;
}

/** Includes the server entry of an enabled standard module after checking every registered file; returns its handlers. */
function co_module_load(array $m): array
{
    static $loaded = [];
    $id = $m['id'];
    if (isset($loaded[$id])) return $loaded[$id];
    if (!$m['enabled']) throw new RuntimeException("module $id is disabled");
    if (!$m['standard']) throw new RuntimeException("module $id is not signed by the maintainers: no server code");
    $entry = (string)($m['manifest']['server']['entry'] ?? '');
    if (!preg_match('#^server/[A-Za-z0-9._/-]+\.php$#', $entry) || str_contains($entry, '..') || !isset($m['files'][$entry])) {
        throw new RuntimeException("module $id has no valid server entry");
    }
    $home = co_module_home($id);
    foreach ($m['files'] as $rel => $sha) {
        if (!is_string($rel) || !preg_match('#^server/[A-Za-z0-9._/-]+\.php$#', $rel) || str_contains($rel, '..')) continue;
        $f = "$home/$rel";
        if (!is_file($f) || !hash_equals((string)$sha, (string)hash_file('sha256', $f))) {
            throw new RuntimeException("module $id: $rel does not match its install");
        }
    }
    $h = (static fn(string $file): mixed => include $file)("$home/$entry");
    if (!is_array($h)) throw new RuntimeException("module $id: entry returned no handlers");
    return $loaded[$id] = $h;
}

/** Context handed to a module handler. */
function co_module_ctx(mysqli $db, array $m, string $myEnv = '', bool $owner = false, string $email = ''): array
{
    $id = $m['id'];
    return ['db' => $db, 'module' => $id, 'version' => $m['version'], 'myEnv' => $myEnv, 'owner' => $owner, 'email' => $email,
        'stateDir' => co_module_state_dir($id), 'home' => co_module_home($id), 'config' => co_module_config($id),
        'person' => static fn(string $env): string => co_module_person_mode($db, $m, $env),
        // F14b-3 (apps-lib.php co_app_notify): a push to the person, permission notify.push; a user op only to its caller
        'notify' => static function (array $n) use ($db, $id, $myEnv): array {
            require_once __DIR__ . '/apps-lib.php';
            return co_app_notify_ctx($db, $id, $myEnv)($n);
        }];
}

/**
 * Settings of a module from the owner's install.json (manifest installConfig {key: [install.json paths]}); the installer
 * sends the values with op module_install and they live in the module's data folder (config.json). Never secrets.
 */
function co_module_config(string $id): array
{
    $c = json_decode((string)@file_get_contents(co_module_state_dir($id) . '/config.json'), true);
    return is_array($c) ? $c : [];
}

function co_module_config_put(string $id, array $man, mixed $in): void
{
    if (!is_array($in)) return;
    $decl = is_array($man['installConfig'] ?? null) ? $man['installConfig'] : [];
    $cfg = co_module_config($id);
    foreach ($in as $k => $v) {
        if (!is_string($k) || !array_key_exists($k, $decl) || !preg_match('/^[A-Za-z][A-Za-z0-9_]{0,40}$/', $k)) continue;
        if (is_string($v) && mb_strlen($v) <= 500 && !preg_match('/[\x00-\x1f]/', $v)) $cfg[$k] = $v;
    }
    co_push_write_atomic(co_module_state_dir($id) . '/config.json', json_encode((object)$cfg, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE));
}

/** Runs op $op of channel $via; null when no enabled module declares it. */
function co_module_call(mysqli $db, string $via, string $op, array $in, string $myEnv = '', bool $owner = false, string $email = ''): ?array
{
    $m = co_module_for_op($db, $via, $op);
    if ($m === null) return null;
    if ($via === 'user' && !co_module_for_env($m, $myEnv)) return ['error' => 'not_your_app'];
    $h = co_module_load($m)[$via][$op] ?? null;
    if (!is_callable($h)) throw new RuntimeException("module {$m['id']} declares $op but has no handler");
    $r = $h(co_module_ctx($db, $m, $myEnv, $owner, $email), $in);
    return is_array($r) ? $r : ['ok' => true];
}

// ---------- the person's own switch (SPEC §3.6 personal, decision 0.9.1) ----------

function co_module_personal(array $m): bool
{
    return is_array($m['manifest']['personal'] ?? null);
}

/** auto | ask | off for $env: the own row, else the owner's default row, else the manifest default (ask). */
function co_module_person_mode(mysqli $db, array $m, string $env): string
{
    if (!co_module_personal($m)) return 'auto';
    $st = $db->prepare('SELECT mode FROM module_people WHERE module_id = ? AND env = ?');
    $st->bind_param('ss', $m['id'], $env);
    $st->execute();
    $mode = (string)($st->get_result()->fetch_row()[0] ?? '');
    $st->close();
    if (in_array($mode, CO_MODULE_PERSON_MODES, true)) return $mode;
    $def = (string)($m['manifest']['personal']['default'] ?? 'ask');
    return in_array($def, CO_MODULE_PERSON_MODES, true) ? $def : 'ask';
}

/** Rows of a module: [env => [mode, own]] (own = the person chose it). */
function co_module_people(mysqli $db, string $id): array
{
    $st = $db->prepare('SELECT env, mode, set_by FROM module_people WHERE module_id = ?');
    $st->bind_param('s', $id);
    $st->execute();
    $out = [];
    foreach ($st->get_result()->fetch_all(MYSQLI_NUM) as $r) $out[(string)$r[0]] = ['mode' => (string)$r[1], 'own' => $r[0] === $r[2]];
    $st->close();
    return $out;
}

/**
 * Sets the switch of $env. The person sets the own one any time; the owner (or the installer, $by = '') sets only a
 * default, and never over a choice the person made.
 */
function co_module_person_set(mysqli $db, string $id, string $env, string $mode, string $by): array
{
    try {
    $m = co_modules($db)[$id] ?? null;
    if ($m === null) return ['ok' => false, 'error' => 'not_found'];
    if (!co_module_personal($m)) return ['ok' => false, 'error' => 'not_personal'];
    if (!in_array($mode, CO_MODULE_PERSON_MODES, true)) return ['ok' => false, 'error' => 'bad_mode'];
    if (!in_array($env, co_member_envs(), true)) return ['ok' => false, 'error' => 'bad_env'];
    $people = co_module_people($db, $id);
    if ($by !== $env && !empty($people[$env]['own'])) return ['ok' => false, 'error' => 'person_decides'];
    $setBy = $by === '' ? 'installer' : $by;
    if ($by === $env) {
        $st = $db->prepare('INSERT INTO module_people (module_id, env, mode, set_by, updated_utc) VALUES (?, ?, ?, ?, UTC_TIMESTAMP(3))
            ON DUPLICATE KEY UPDATE mode = VALUES(mode), set_by = VALUES(set_by), updated_utc = VALUES(updated_utc)');
    } else {
        // a default never overwrites the person's own choice, also one saved a moment ago (the check is in the update;
        // the assignments see the old set_by, as mode and set_by come before updated_utc)
        $st = $db->prepare('INSERT INTO module_people (module_id, env, mode, set_by, updated_utc) VALUES (?, ?, ?, ?, UTC_TIMESTAMP(3))
            ON DUPLICATE KEY UPDATE mode = IF(set_by = env, mode, VALUES(mode)),
            updated_utc = IF(set_by = env, updated_utc, VALUES(updated_utc)), set_by = IF(set_by = env, set_by, VALUES(set_by))');
    }
    $st->bind_param('ssss', $id, $env, $mode, $setBy);
    $st->execute();
    $st->close();
    if ($by !== $env && !empty(co_module_people($db, $id)[$env]['own'])) return ['ok' => false, 'error' => 'person_decides'];
    co_module_log($db, $id, 'person', $m['version'], $setBy, ['env' => $env, 'mode' => $mode]);
    return ['ok' => true, 'mode' => $mode];
    } finally { co_module_cache_invalidate(); }
}

// ---------- what CO Web sees ----------

/** Interface entries of a module for CO Web (only declared slots, paths inside ui/). */
function co_module_ui(array $m): array
{
    $out = [];
    foreach (is_array($m['manifest']['provides']['ui'] ?? null) ? $m['manifest']['provides']['ui'] : [] as $u) {
        if (!is_array($u)) continue;
        $slot = (string)($u['slot'] ?? '');
        $entry = (string)($u['entry'] ?? '');
        if (!in_array($slot, CO_MODULE_SLOTS, true) || !preg_match('#^ui/[A-Za-z0-9._/-]+\.html$#', $entry) || str_contains($entry, '..')) continue;
        $row = ['slot' => $slot, 'id' => (string)($u['id'] ?? $slot), 'entry' => $entry, 'title' => mb_substr((string)($u['title'] ?? ''), 0, 120)];
        if (is_string($u['label'] ?? null) && $u['label'] !== '') $row['label'] = mb_substr($u['label'], 0, 40);
        // ui.page: an extra top-level address of CO Web (e.g. a link that existed before the feature became a module);
        // CO Web never lets it shadow one of its own routes
        $path = (string)($u['path'] ?? '');
        if ($slot === 'ui.page' && preg_match(CO_MODULE_PATH_RE, $path) && !in_array(explode('/', $path)[1], CO_MODULE_CORE_PATHS, true)) $row['path'] = $path;
        // ext/1 ui.window: a desktop app (CO Desktop, CO Resident) opens this page in its own window when CO Web opens it
        // in a new tab; windowKey = the query parameter that names one window (one window per value, e.g. per file)
        if ($slot === 'ui.page' && ($u['window'] ?? false) === true) {
            $row['window'] = true;
            if (is_string($u['windowKey'] ?? null) && preg_match('#^[A-Za-z][A-Za-z0-9_-]{0,30}$#', $u['windowKey'])) $row['windowKey'] = $u['windowKey'];
        }
        if ($slot === 'ui.page' && ($u['app'] ?? false) === true) {
            if (($u['quickAccess'] ?? false) === true) $row['quickAccess'] = true;
            if (($u['role'] ?? '') === 'assistant') $row['role'] = 'assistant';
            $launch = $u['launchOp'] ?? '';
            if (is_string($launch) && $launch !== '' && in_array($launch, $m['manifest']['provides']['deviceOps'] ?? [], true)) $row['launchOp'] = $launch;
        }
        // ext/1 shell: an app (a ui.page with app: true) is listed in the launcher of the header with its icon (a short
        // emoji or text); pages without it stay buttons of the sidebar. Other slots may carry an icon too: a module
        // without an app (e.g. only a tray indicator) shows it on its tile in Settings
        if ($slot === 'ui.page' && ($u['app'] ?? false) === true) {
            $row['app'] = true;
            // F17a.3 (SPEC §3.6c п. 5.2): the project this app is for - the core proposes a link to the project of the environment
            // that has one of these names
            $hint = co_module_project_hint($u['project'] ?? null);
            if ($hint !== null) $row['project'] = $hint;
        }
        if ($slot === 'ui.widget') {
            $size = co_module_widget_size($u['size'] ?? null);
            if ($size === null) continue;
            $row['size'] = $size;
            if (($u['default'] ?? false) === true) $row['default'] = true;
        }
        if ($slot === 'ui.chatPart') {
            $part = (string)($u['part'] ?? '');
            if (!in_array($part, CO_MODULE_CHAT_PARTS, true)) continue;
            $row['part'] = $part;
        }
        $icon = is_string($u['icon'] ?? null) ? trim($u['icon']) : '';
        if ($icon !== '' && mb_strlen($icon) <= 8 && !preg_match('/[\x00-\x1f<>"\'&]/u', $icon)) $row['icon'] = $icon;
        $out[] = $row;
    }
    return $out;
}

/**
 * CO Web 0.170.0 ui.widget size: {min: [w, h], max: [w, h], default: [w, h]} in cells of the desk, 1 ≤ w ≤ 8, 1 ≤ h ≤ 6,
 * min ≤ default ≤ max; null when it is not that (the widget is left out).
 */
function co_module_widget_size(mixed $v): ?array
{
    if (!is_array($v)) return null;
    $out = [];
    foreach (['min', 'max', 'default'] as $k) {
        $p = $v[$k] ?? null;
        if (!is_array($p) || !array_is_list($p) || count($p) !== 2 || !is_int($p[0]) || !is_int($p[1])) return null;
        if ($p[0] < 1 || $p[1] < 1 || $p[0] > CO_MODULE_WIDGET_MAX[0] || $p[1] > CO_MODULE_WIDGET_MAX[1]) return null;
        $out[$k] = $p;
    }
    foreach ([0, 1] as $i) {
        if ($out['min'][$i] > $out['default'][$i] || $out['default'][$i] > $out['max'][$i]) return null;
    }
    return $out;
}

/**
 * ext/1 provides.client {kind: "browser-extension", id}: origins of the browser extensions of enabled modules. Their
 * panel frames CO Web, so module pages (agent/module.php) allow them as frame ancestors; CO Web's own page gets the same
 * list at build time from the modules of its tree (co-web/vite.config.ts, .htaccess).
 */
function co_module_ext_origins(mysqli $db): array
{
    $out = [];
    foreach (co_modules($db) as $m) {
        $c = $m['manifest']['provides']['client'] ?? null;
        if ($m['enabled'] && is_array($c) && ($c['kind'] ?? '') === 'browser-extension' && preg_match('#^[a-p]{32}$#', (string)($c['id'] ?? ''))) {
            $out[] = 'chrome-extension://' . $c['id'];
        }
    }
    return array_values(array_unique($out));
}

/** Outside services a module imports from (manifest provides.import): CO Web labels imported chats with them. */
function co_module_imports(array $m): array
{
    $out = [];
    foreach (is_array($m['manifest']['provides']['import'] ?? null) ? $m['manifest']['provides']['import'] : [] as $x) {
        if (!is_array($x) || !preg_match('/^[a-z0-9][a-z0-9-]{0,31}$/', (string)($x['source'] ?? ''))) continue;
        $out[] = ['source' => (string)$x['source'], 'label' => mb_substr((string)($x['label'] ?? $x['source']), 0, 40),
            'speaker' => mb_substr((string)($x['speaker'] ?? $x['label'] ?? $x['source']), 0, 60)];
    }
    return $out;
}

const CO_MODULE_TOOL_RE = '/^[a-z][a-z0-9_]{2,63}$/';
const CO_MODULE_DEVICE_FILE_RE = '#^device/[A-Za-z0-9._/-]+$#';

/**
 * What a device (CO Desktop, CO Resident) needs of an enabled module (ext/1 device.tools): the tools it declares with
 * their risk class (manifest provides.deviceTools [{name, class (or risk), description, input, run, platforms, untrusted}]), the
 * device ops its settings page may call on the device it is shown on (provides.deviceOps; handled by the module's
 * native part in the app or by the device/ file manifest device.ops), the sha256 of its device/ files (the device
 * downloads them from module.php and checks them) and the per-device default (manifest device {default: on|off,
 * warning, ops}). The device decides what it loads; the server only lists.
 */
function co_module_device(array $m): array
{
    $man = $m['manifest'];
    $tools = [];
    foreach (is_array($man['provides']['deviceTools'] ?? null) ? $man['provides']['deviceTools'] : [] as $t) {
        if (!is_array($t)) continue;
        $name = (string)($t['name'] ?? '');
        $class = (string)($t['class'] ?? $t['risk'] ?? '');   // "risk" is accepted as another name of the class
        if (!preg_match(CO_MODULE_TOOL_RE, $name) || !in_array($class, ['R', 'W', 'X', 'N', 'E', 'D'], true)) continue;
        $run = (string)($t['run'] ?? '');
        if ($run !== '' && (!preg_match(CO_MODULE_DEVICE_FILE_RE, $run) || str_contains($run, '..') || !isset($m['files'][$run]))) continue;
        $tools[] = ['name' => $name, 'class' => $class, 'description' => mb_substr((string)($t['description'] ?? ''), 0, 2000),
            'input' => is_array($t['input'] ?? null) ? $t['input'] : null, 'run' => $run,
            'platforms' => array_values(array_filter(is_array($t['platforms'] ?? null) ? $t['platforms'] : [], 'is_string')),
            'untrusted' => ($t['untrusted'] ?? true) !== false];
    }
    $ops = array_values(array_filter(is_array($man['provides']['deviceOps'] ?? null) ? $man['provides']['deviceOps'] : [],
        static fn($o): bool => is_string($o) && preg_match(CO_MODULE_OP_RE, $o) === 1));
    $files = [];
    foreach ($m['files'] as $rel => $sha) {
        if (is_string($rel) && preg_match(CO_MODULE_DEVICE_FILE_RE, $rel) && !str_contains($rel, '..')) $files[$rel] = (string)$sha;
    }
    // the owner saw the permission device.tools when the module was enabled; without it a device gets nothing
    if (!in_array('device.tools', is_array($man['permissions'] ?? null) ? $man['permissions'] : [], true)) {
        $tools = $ops = $files = [];
    }
    $dev = is_array($man['device'] ?? null) ? $man['device'] : [];
    $opsRun = (string)($dev['ops'] ?? '');
    if (!isset($files[$opsRun])) $opsRun = '';
    return ['tools' => $tools, 'ops' => $ops, 'opsRun' => $opsRun, 'files' => (object)$files,
        'default' => ($dev['default'] ?? 'on') === 'off' ? 'off' : 'on', 'warning' => mb_substr((string)($dev['warning'] ?? ''), 0, 1000),
        // K10b: device ops only for the verified owner of the installation (the host checks it before anything runs)
        'ownerOnly' => ($dev['ownerOnly'] ?? false) === true];
}

// ---------- ext/1 declarations read by CO Web (chat.mode, context, file actions, message views, side jobs) ----------

const CO_MODULE_PATH_RE = '#^/[a-z0-9][a-z0-9-]{1,40}$#';
const CO_MODULE_CORE_PATHS = ['e', 'm', 'agent', 'auth', 'ext', 'assets', 'api', 'desktop', 'mac'];
const CO_MODULE_KEY_RE = '/^[a-z][A-Za-z0-9]{2,30}$/';
// fields of chats, projects and events of the core: a mode or a side job of a module cannot take them
const CO_MODULE_CORE_KEYS = ['schemaVersion', 'eventId', 'sequence', 'createdUtc', 'chatId', 'branchId', 'jobId', 'hostId', 'agent',
    'author', 'text', 'type', 'status', 'error', 'attachments', 'returnFiles', 'conversation', 'mode', 'model', 'effort', 'title',
    'moduleChat', 'titleAuto', 'projectId', 'environmentId', 'archived', 'parent', 'permissions', 'contextMode', 'autoSwitch', 'browser',
    'family', 'folderId', 'description', 'defaultAgentId', 'defaultMode', 'updatedUtc', 'movedUtc', 'draft', 'legacy', 'shareRole',
    'artifacts', 'sessionId', 'usage', 'imported', 'followupOf', 'request', 'result', 'instruction', 'output',
    'rootBranchId', 'createdUtc', 'importedFrom', 'summary', 'shareVia', 'sharedChatIds', 'kind', 'contextFolders',
    'returnFiles', 'modelReported', 'exportSkipped', 'workbenchNote',
    'contextPack', 'contextReason', 'queue', 'autoSwitchFrom', 'missingArtifacts', 'completedUtc', 'hints',
    'autoTitle', 'emoji', 'target', 'remove', 'replyTo', 'coPending', 'coFor', 'chatId', 'schemaVersion'];

/** Text of a registered file of the module (context/*.md|txt, up to 32 KB) whose sha256 still matches; '' otherwise. */
function co_module_text(array $m, string $rel): string
{
    if (!preg_match('#^context/[A-Za-z0-9._/-]+\.(md|txt)$#', $rel) || str_contains($rel, '..') || !isset($m['files'][$rel])) return '';
    $f = co_module_home($m['id']) . "/$rel";
    if (!is_file($f) || filesize($f) > 32768) return '';
    $t = (string)file_get_contents($f);
    if (!hash_equals((string)$m['files'][$rel], hash('sha256', $t))) return '';
    return rtrim(str_replace("\r\n", "\n", $t));
}

/** A short single-line string of a declaration ('' when missing or too long). */
function co_module_decl_str(mixed $v, int $max = 300): string
{
    return is_string($v) && mb_strlen($v) <= $max && !preg_match('/[\x00-\x08\x0b-\x1f\x7f]/', $v) ? $v : '';
}

/**
 * ext/1 chat.mode: modes a chat can switch on (the agent gets the module's rules while it is on, a short note once it
 * was switched off). State lives in the chat document under the mode key: <key> (bool), <key>Log (switches), and the
 * project default <key>Default; a viewer (ui.panel) opens with ?<param>=<path> next to the chat (<key>Doc of the chat).
 */
function co_module_modes(array $m): array
{
    $out = [];
    foreach (is_array($m['manifest']['provides']['modes'] ?? null) ? $m['manifest']['provides']['modes'] : [] as $d) {
        if (!is_array($d)) continue;
        $key = (string)($d['key'] ?? '');
        if (!preg_match(CO_MODULE_KEY_RE, $key) || in_array($key, CO_MODULE_CORE_KEYS, true)) continue;
        $rules = co_module_text($m, (string)($d['rules'] ?? ''));
        if ($rules === '') continue;
        $row = ['key' => $key, 'label' => co_module_decl_str($d['label'] ?? $key, 60), 'short' => co_module_decl_str($d['short'] ?? '', 30),
            'icon' => co_module_decl_str($d['icon'] ?? '', 8), 'rules' => $rules, 'offNote' => co_module_text($m, (string)($d['offNote'] ?? '')),
            'hintOn' => co_module_decl_str($d['hintOn'] ?? ''), 'hintOff' => co_module_decl_str($d['hintOff'] ?? ''),
            'projectLabel' => co_module_decl_str($d['projectLabel'] ?? '', 80), 'newProjectHint' => co_module_decl_str($d['newProjectHint'] ?? ''),
            'inherit' => !empty($d['inherit'])];
        $v = $d['viewer'] ?? null;
        if (is_array($v) && preg_match('/^[a-z][a-z0-9]{1,20}$/', (string)($v['param'] ?? '')) && is_string($v['panel'] ?? null)) {
            $row['viewer'] = ['panel' => (string)$v['panel'], 'param' => (string)$v['param'], 'titlePrefix' => co_module_decl_str($v['titlePrefix'] ?? '', 12)];
        }
        $out[] = $row;
    }
    return $out;
}

/** ext/1 context: fragments of instructions every job of the environment gets while the module is enabled. */
function co_module_context(array $m): array
{
    $out = [];
    foreach (is_array($m['manifest']['provides']['context'] ?? null) ? $m['manifest']['provides']['context'] : [] as $c) {
        $rel = is_string($c) ? $c : (string)($c['entry'] ?? '');
        $t = co_module_text($m, $rel);
        if ($t !== '') $out[] = $t;
    }
    return $out;
}

/** ext/1 ui.command for files: items of the file menu (open a module page or a mode viewer for some extensions). */
function co_module_file_actions(array $m): array
{
    $out = [];
    foreach (is_array($m['manifest']['provides']['fileActions'] ?? null) ? $m['manifest']['provides']['fileActions'] : [] as $a) {
        if (!is_array($a) || !is_array($a['exts'] ?? null) || !is_array($a['open'] ?? null)) continue;
        $exts = array_values(array_filter($a['exts'], static fn($e): bool => is_string($e) && preg_match('/^[a-z0-9]{1,10}$/', $e) === 1));
        $open = $a['open'];
        $o = isset($open['page']) ? ['page' => co_module_decl_str($open['page'], 40), 'param' => co_module_decl_str($open['param'] ?? 'path', 20),
            'target' => ($open['target'] ?? '') === 'blank' ? 'blank' : 'self'] : (isset($open['mode']) ? ['mode' => co_module_decl_str($open['mode'], 31)] : null);
        if (!$exts || $o === null) continue;
        // 0.130.0 (plan 10g): default = this action opens the file by one click (true: all its exts; a list: those of them)
        $def = $a['default'] ?? false;
        $def = $def === true ? true : (is_array($def) ? array_values(array_intersect($exts, array_filter($def, 'is_string'))) : false);
        $out[] = ['id' => co_module_decl_str($a['id'] ?? '', 40), 'label' => co_module_decl_str($a['label'] ?? '', 60),
            'title' => co_module_decl_str($a['title'] ?? ''), 'exts' => $exts, 'exclude' => co_module_decl_str($a['exclude'] ?? '', 120), 'open' => $o,
            'default' => $def];
    }
    return $out;
}

/** ext/1 message views: how a person sees messages a module page wrote (a short label instead of a technical tag). */
function co_module_message_views(array $m): array
{
    $out = [];
    foreach (is_array($m['manifest']['provides']['messageViews'] ?? null) ? $m['manifest']['provides']['messageViews'] : [] as $v) {
        if (!is_array($v) || co_module_decl_str($v['match'] ?? '', 400) === '') continue;
        $out[] = ['match' => $v['match'], 'label' => co_module_decl_str($v['label'] ?? '', 120),
            'strip' => array_values(array_filter((array)($v['strip'] ?? []), static fn($s): bool => co_module_decl_str($s, 400) !== '')),
            'replace' => array_values(array_filter((array)($v['replace'] ?? []), static fn($p): bool => is_array($p) && count($p) === 2
                && co_module_decl_str($p[0], 1000) !== '' && is_string($p[1]) && mb_strlen($p[1]) <= 400))];
    }
    return $out;
}

/** ext/1 side jobs: jobs a module queues into a chat under its own event key; CO Web collapses each into one row. */
function co_module_side_jobs(array $m): array
{
    $out = [];
    foreach (is_array($m['manifest']['provides']['sideJobs'] ?? null) ? $m['manifest']['provides']['sideJobs'] : [] as $s) {
        $key = is_array($s) ? (string)($s['key'] ?? '') : '';
        if (!preg_match(CO_MODULE_KEY_RE, $key) || in_array($key, CO_MODULE_CORE_KEYS, true)) continue;
        $out[] = ['key' => $key, 'label' => co_module_decl_str($s['label'] ?? $key, 40), 'list' => co_module_decl_str($s['list'] ?? '', 30),
            'item' => co_module_decl_str($s['item'] ?? '', 30), 'count' => co_module_decl_str($s['count'] ?? '', 30),
            'countNoun' => co_module_decl_str($s['countNoun'] ?? '', 30)];
    }
    return $out;
}

/**
 * ext/1 navigate: where a page of the module may send the whole window (an https origin, a path of this site, or the
 * origin of a value of the module's install config). CO Web refuses every other target.
 */
function co_module_navigate(array $m): array
{
    $out = [];
    foreach (is_array($m['manifest']['provides']['navigate'] ?? null) ? $m['manifest']['provides']['navigate'] : [] as $n) {
        if (is_array($n) && is_string($n['config'] ?? null)) $n = (string)(co_module_config($m['id'])[$n['config']] ?? '');
        if (!is_string($n)) continue;
        if (preg_match('#^/[A-Za-z0-9._/-]{1,80}$#', $n) && !str_contains($n, '..') && !str_starts_with($n, '//')) {
            $out[] = $n;
        } elseif (preg_match('#^(https://[a-z0-9.-]+(?::\d{1,5})?)(?:/.*)?$#i', $n, $mm)) {
            $out[] = strtolower($mm[1]);
        }
    }
    return array_values(array_unique($out));
}

/** Event keys of side jobs of every installed module (also disabled ones: their old rows stay out of the inbox). */
function co_module_side_keys(mysqli $db): array
{
    $keys = [];
    foreach (co_modules($db) as $m) foreach (co_module_side_jobs($m) as $s) $keys[$s['key']] = true;
    return array_keys($keys);
}

/**
 * db.php op modules_list: enabled modules for everybody (interface + own switch); the owner also sees disabled ones and
 * every switch. uiOps never contains an op of the core ($coreOps): CO Web lets a module page call only these, so a
 * manifest cannot hand its page the core's chats or dossier.
 */
function co_modules_list(mysqli $db, string $myEnv, bool $owner, array $coreOps = []): array
{
    $out = [];
    $labels = [];
    $notifyOff = null;
    foreach (co_modules($db) as $m) {
        // names of import sources of every installed module: chats imported earlier keep their label while it is off
        foreach (co_module_imports($m) as $x) $labels[$x['source']] ??= $x;
        $mine = co_module_for_env($m, $myEnv);
        if ((!$m['enabled'] || !$mine) && !$owner) continue;
        $man = $m['manifest'];
        // the owner manages a module of another environment (Settings) but gets none of its pages, modes or context
        $on = $m['enabled'] && $mine;
        $row = ['id' => $m['id'], 'version' => $m['version'], 'title' => (string)($man['title'] ?? $m['id']),
            'description' => (string)($man['description'] ?? ''), 'enabled' => $m['enabled'], 'standard' => $m['standard'],
            'permissions' => array_values(array_filter(is_array($man['permissions'] ?? null) ? $man['permissions'] : [], 'is_string')),
            'ui' => $on ? co_module_ui($m) : [], 'imports' => $m['enabled'] ? co_module_imports($m) : [],
            'uiOps' => $mine ? array_values(array_diff(co_module_ops($m, 'user'), $coreOps)) : [],
            'uploads' => $mine ? co_module_uploads($m) : [],
            'batchReads' => $on ? array_values(array_diff(co_module_batch_ops($m), $coreOps)) : [],
            'device' => $on ? co_module_device($m) : null,
            'personal' => co_module_personal($m) ? ['about' => (string)($man['personal']['about'] ?? 'members'), 'mode' => co_module_person_mode($db, $m, $myEnv),
                'question' => (string)($man['personal']['question'] ?? '')] : null];
        // what CO Web weaves into its own screens (only while enabled: a disabled module leaves no trace there)
        $row += ['moduleChat' => $on ? co_module_chat_decl($m) : null, 'modes' => $on ? co_module_modes($m) : [], 'context' => $on ? co_module_context($m) : [],
            'fileActions' => $on ? co_module_file_actions($m) : [], 'messageViews' => $on ? co_module_message_views($m) : [],
            // side-job rows of a switched-off module stay collapsed (old turns), so these come always
            'sideJobs' => co_module_side_jobs($m), 'navigate' => $on ? co_module_navigate($m) : [],
            // F15.3: CO Web polls the watchers (watchers-lib.php) only while some enabled module declares one
            // (a watcher "for": "owner" only for the owner)
            'watchers' => $on && function_exists('co_watchers_declared')
                ? array_column(array_filter(co_watchers_declared($m), static fn(array $w): bool => co_watcher_for_env($w, $myEnv)), 'id') : [],
            // F14b-2: ops agents may call (apps-lib.php); CO Web listens for their refresh while the module's tray is shown
            'actions' => $on && function_exists('co_app_all_actions') ? array_keys(co_app_all_actions($m)) : []];
        // F17a.6 (SPEC §3.6c п. 11): the icon of the module in Settings -> Modules, also while it is off (the app's first),
        // and the installed modules that need it (it cannot be removed while they are there)
        $icon = co_module_icon($m);
        if ($icon !== '') $row['icon'] = $icon;
        // F17a.7: its picture (an svg of the module), drawn instead of the emoji on icons; text keeps the emoji
        $img = co_module_icon_image($m);
        if ($img !== '') $row['iconImg'] = $img;
        if ($owner) $row['requiredBy'] = co_module_required_by($db, $m['id']);
        if (co_module_envs($m)) {
            $row['envs'] = co_module_envs($m);
            // the key of its files (module.php ?k=) only for a person it is for
            if ($on) $row['fileKey'] = co_module_file_key($m['id'], $myEnv);
        }
        // F14b-3: the person's switch of the module's notifications (only modules that may notify)
        if ($on && function_exists('co_app_notify_allowed') && co_app_notify_allowed($m)) {
            $notifyOff ??= co_app_notify_off($db, $myEnv);
            $row['notify'] = ['on' => empty($notifyOff[$m['id']])];
        }
        if ($owner) {
            $people = co_module_people($db, $m['id']);
            $row['people'] = co_module_personal($m) ? array_map(static fn(string $env): array => ['env' => $env,
                'mode' => co_module_person_mode($db, $m, $env), 'own' => !empty($people[$env]['own'])], co_member_envs()) : [];
            $row['installedUtc'] = $m['installedUtc'];
            $row['updatedUtc'] = $m['updatedUtc'];
            $row['publisher'] = $m['publisher'];
        }
        $out[] = $row;
    }
    return ['ext' => CO_EXT_VERSION, 'modules' => $out, 'importLabels' => array_values($labels)];
}

/** db.php op module_set (owner): enable or disable. Data stays either way. */
function co_module_set(mysqli $db, string $id, bool $enabled, string $by): array
{
    try {
    $m = co_modules($db)[$id] ?? null;
    if ($m === null) return ['ok' => false, 'error' => 'not_found'];
    $v = $enabled ? 1 : 0;
    $st = $db->prepare('UPDATE modules SET enabled = ?, updated_utc = UTC_TIMESTAMP(3) WHERE id = ?');
    $st->bind_param('is', $v, $id);
    $st->execute();
    $st->close();
    co_module_log($db, $id, $enabled ? 'enable' : 'disable', $m['version'], $by);
    co_modules($db, true);
    return ['ok' => true, 'enabled' => $enabled];
    } finally { co_module_cache_invalidate(); }
}

// ---------- installer side (db.php op modules_host, host key) ----------

/**
 * Copies the data folder before a migration; keeps the 2 newest snapshots (SPEC §3.6 step 4, §11.22). The copy goes to
 * a .part folder first; any failure (disk full, permissions) throws before older snapshots are pruned or data migrated.
 */
function co_module_snapshot(string $id, string $version): string
{
    $src = co_module_state_dir($id);
    $base = dirname($src) . '/.snap';
    if (!is_dir($base) && !@mkdir($base, 0700, true) && !is_dir($base)) throw new RuntimeException('snapshot: cannot create ' . basename($base));
    $dst = "$base/$id@" . preg_replace('/[^0-9A-Za-z.-]/', '_', $version) . '@' . gmdate('YmdHis');
    $part = "$dst.part";
    co_module_rmtree($part);
    try {
        if (is_dir($src)) co_module_copy($src, $part);
        elseif (!@mkdir($part, 0700, true)) throw new RuntimeException('snapshot: cannot create the folder');
    } catch (Throwable $e) {
        co_module_rmtree($part);
        throw $e;
    }
    co_module_rmtree($dst);
    if (!@rename($part, $dst)) {
        co_module_rmtree($part);
        throw new RuntimeException('snapshot: cannot finish');
    }
    $old = array_filter(glob("$base/$id@*") ?: [], static fn(string $o): bool => !str_ends_with($o, '.part'));
    usort($old, static fn(string $a, string $b): int => strcmp(substr($a, strrpos($a, '@')), substr($b, strrpos($b, '@'))));
    foreach (array_slice($old, 0, max(0, count($old) - 2)) as $o) co_module_rmtree($o);
    return $dst;
}

/** Recursive copy; throws on the first folder, listing or file that fails. */
function co_module_copy(string $src, string $dst): void
{
    if (!is_dir($dst) && !@mkdir($dst, 0700, true) && !is_dir($dst)) throw new RuntimeException('snapshot: mkdir failed');
    $list = @scandir($src);
    if ($list === false) throw new RuntimeException('snapshot: cannot list ' . basename($src));
    foreach ($list as $f) {
        if ($f === '.' || $f === '..') continue;
        if (is_dir("$src/$f")) co_module_copy("$src/$f", "$dst/$f");
        elseif (!@copy("$src/$f", "$dst/$f")) throw new RuntimeException("snapshot: cannot copy $f");
    }
}

function co_module_rmtree(string $d): void
{
    if (!is_dir($d)) {
        @unlink($d);
        return;
    }
    foreach (scandir($d) ?: [] as $f) if ($f !== '.' && $f !== '..') co_module_rmtree("$d/$f");
    @rmdir($d);
}

/**
 * op module_install {manifest, files: {rel: sha256}, standard, publisher}: registers or updates a module whose files the
 * installer has just uploaded. A new module stays disabled; an update keeps the switch. Before the module's own install
 * hook (data migration) the data folder is copied. Permissions that grew disable the module until the owner agrees.
 */
function co_module_install(mysqli $db, array $in): array
{
    try {
    $man = is_array($in['manifest'] ?? null) ? $in['manifest'] : null;
    $id = (string)($man['id'] ?? '');
    $version = (string)($man['version'] ?? '');
    if ($man === null || !preg_match(CO_MODULE_ID_RE, $id) || !preg_match('/^[0-9][0-9A-Za-z.+-]{0,31}$/', $version)) {
        throw new InvalidArgumentException('bad manifest');
    }
    if (!co_module_ext_ok((string)($man['ext'] ?? ''))) return ['ok' => false, 'error' => 'ext_incompatible', 'ext' => CO_EXT_VERSION];
    $files = is_array($in['files'] ?? null) ? $in['files'] : [];
    foreach ($files as $rel => $sha) {
        if (!is_string($rel) || !is_string($sha) || !preg_match('/^[0-9a-f]{64}$/', $sha) || str_contains($rel, '..')) throw new InvalidArgumentException('bad files');
        $f = co_module_home($id) . "/$rel";
        if (!is_file($f) || !hash_equals($sha, (string)hash_file('sha256', $f))) return ['ok' => false, 'error' => 'file_mismatch', 'file' => $rel];
    }
    // F14c: a module of some environments names members only (an own app is made for one person)
    $envs = $man['envs'] ?? null;
    if ($envs !== null) {
        if (!is_array($envs) || !$envs || !array_is_list($envs)) return ['ok' => false, 'error' => 'bad_envs'];
        foreach ($envs as $e) {
            if (!is_string($e) || !in_array($e, co_member_envs(), true)) return ['ok' => false, 'error' => 'bad_envs', 'env' => is_string($e) ? $e : ''];
        }
    }
    // an op belongs to one module: another module's page could otherwise call it, or shadow it in co_module_for_op
    $mine = [];
    foreach (['user', 'push', 'host'] as $via) $mine = array_merge($mine, co_module_ops(['manifest' => $man], $via));
    foreach (co_modules($db) as $other) {
        if ($other['id'] === $id) continue;
        foreach (['user', 'push', 'host'] as $via) {
            $taken = array_intersect($mine, co_module_ops($other, $via));
            if ($taken) return ['ok' => false, 'error' => 'op_taken', 'ops' => array_values($taken), 'by' => $other['id']];
        }
    }
    $standard = !empty($in['standard']) ? 1 : 0;
    $publisher = mb_substr((string)($in['publisher'] ?? ''), 0, 160);
    $old = co_modules($db)[$id] ?? null;
    $enabled = $old ? (int)$old['enabled'] : 0;
    $grew = $old ? array_values(array_diff((array)($man['permissions'] ?? []), (array)($old['manifest']['permissions'] ?? []))) : [];
    if ($grew) $enabled = 0;
    try {
        $snap = $old ? co_module_snapshot($id, $old['version']) : '';
    } catch (Throwable $e) {
        // no complete copy of the data: no migration, the old registration and files stay
        return ['ok' => false, 'error' => 'snapshot_failed', 'detail' => mb_substr($e->getMessage(), 0, 300)];
    }
    $mj = json_encode($man, JSON_UNESCAPED_UNICODE);
    $fj = json_encode((object)$files);
    $st = $db->prepare('INSERT INTO modules (id, version, enabled, standard, publisher, manifest_json, files_json, installed_utc, updated_utc)
        VALUES (?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))
        ON DUPLICATE KEY UPDATE version = VALUES(version), enabled = VALUES(enabled), standard = VALUES(standard), publisher = VALUES(publisher),
        manifest_json = VALUES(manifest_json), files_json = VALUES(files_json), updated_utc = VALUES(updated_utc)');
    $st->bind_param('ssiisss', $id, $version, $enabled, $standard, $publisher, $mj, $fj);
    $st->execute();
    $st->close();
    co_module_log($db, $id, $old ? 'update' : 'install', $version, 'installer', ['from' => $old['version'] ?? '', 'standard' => $standard, 'grew' => $grew]);
    $m = co_modules($db, true)[$id];
    if (isset($in['config'])) co_module_config_put($id, $man, $in['config']);
    // the module's own migration runs with the module loaded as enabled, even while it is still switched off
    $hook = null;
    if ($standard && isset($man['server']['entry'])) {
        try {
            $h = co_module_load(array_merge($m, ['enabled' => true]));
            $hook = is_callable($h['install'] ?? null) ? $h['install'](co_module_ctx($db, $m), ['from' => $old['version'] ?? '']) : null;
        } catch (Throwable $e) {
            co_module_unregister($db, $id, $old);
            co_module_log($db, $id, 'failed', $version, 'installer', ['error' => mb_substr($e->getMessage(), 0, 300)]);
            return ['ok' => false, 'error' => 'install_hook_failed', 'detail' => mb_substr($e->getMessage(), 0, 300), 'restored' => $old['version'] ?? null];
        }
    }
    // initial switches the installer asked for (defaults only: never over a person's own choice)
    $people = [];
    foreach (is_array($in['people'] ?? null) ? $in['people'] : [] as $env => $mode) {
        if (is_string($env) && is_string($mode)) $people[$env] = co_module_person_set($db, $id, $env, $mode, '')['ok'] ?? false;
    }
    return ['ok' => true, 'id' => $id, 'version' => $version, 'enabled' => $enabled === 1, 'updated' => $old !== null,
        'grew' => $grew, 'snapshot' => $snap !== '', 'hook' => $hook, 'people' => $people];
    } finally { co_module_cache_invalidate(); }
}

/** Puts back the row a failed install replaced (or drops a new one). The installer then puts back the old files. */
function co_module_unregister(mysqli $db, string $id, ?array $old): void
{
    try {
    if ($old === null) {
        $st = $db->prepare('DELETE FROM modules WHERE id = ?');
        $st->bind_param('s', $id);
    } else {
        $en = $old['enabled'] ? 1 : 0;
        $std = $old['standard'] ? 1 : 0;
        $mj = json_encode($old['manifest'], JSON_UNESCAPED_UNICODE);
        $fj = json_encode((object)$old['files']);
        $st = $db->prepare('UPDATE modules SET version = ?, enabled = ?, standard = ?, publisher = ?, manifest_json = ?, files_json = ?, updated_utc = UTC_TIMESTAMP(3) WHERE id = ?');
        $st->bind_param('siissss', $old['version'], $en, $std, $old['publisher'], $mj, $fj, $id);
    }
    $st->execute();
    $st->close();
    co_modules($db, true);
    } finally { co_module_cache_invalidate(); }
}

/** "ext": ">=1 <2" style range (or a bare number); empty = 1. */
function co_module_ext_ok(string $range): bool
{
    $range = trim($range);
    if ($range === '') return CO_EXT_VERSION === 1;
    if (preg_match('/^\d+$/', $range)) return (int)$range === CO_EXT_VERSION;
    foreach (preg_split('/\s+/', $range) as $part) {
        if (!preg_match('/^(>=|<=|>|<|=)?(\d+)$/', $part, $p)) return false;
        $n = (int)$p[2];
        $ok = match ($p[1]) { '>=' => CO_EXT_VERSION >= $n, '<=' => CO_EXT_VERSION <= $n, '>' => CO_EXT_VERSION > $n, '<' => CO_EXT_VERSION < $n, default => CO_EXT_VERSION === $n };
        if (!$ok) return false;
    }
    return true;
}

/** op module_remove {id, data: keep|erase}: drops the registration; erase also deletes the data folder and the switches. */
function co_module_remove(mysqli $db, array $in): array
{
    try {
    $id = (string)($in['id'] ?? '');
    $m = co_modules($db)[$id] ?? null;
    if ($m === null) return ['ok' => false, 'error' => 'not_found'];
    $data = (string)($in['data'] ?? 'keep');
    if (!in_array($data, ['keep', 'erase'], true)) throw new InvalidArgumentException('data must be keep or erase');
    if ($m['standard'] && isset($m['manifest']['server']['entry'])) {
        try {
            $h = co_module_load(array_merge($m, ['enabled' => true]));
            if (is_callable($h['remove'] ?? null)) $h['remove'](co_module_ctx($db, $m), ['data' => $data]);
        } catch (Throwable $e) {
            error_log("module $id remove hook: " . $e->getMessage());
        }
    }
    // the row and the app data the core keeps go in one transaction: a write of app data locks the module's row first
    // (apps-lib.php co_app_data_locked), so one that passed its checks cannot bring the data back after the erase
    $db->begin_transaction();
    try {
        $st = $db->prepare('DELETE FROM modules WHERE id = ?');
        $st->bind_param('s', $id);
        $st->execute();
        $st->close();
        if ($data === 'erase') {
            // F14c: what the app kept for people through the core (apps-lib.php co_app_data, kv env/<env> app-data.<id>)
            $name = 'app-data.' . $id;
            $st = $db->prepare("DELETE FROM kv WHERE scope LIKE 'env/%' AND name = ?");
            $st->bind_param('s', $name);
            $st->execute();
            $st->close();
        }
        $db->commit();
    } catch (Throwable $e) {
        $db->rollback();
        throw $e;
    }
    if ($data === 'erase') {
        co_module_rmtree(co_module_state_dir($id));
        // the snapshots hold the same personal data
        foreach (glob(dirname(co_module_state_dir($id)) . "/.snap/$id@*") ?: [] as $o) co_module_rmtree($o);
        $st = $db->prepare('DELETE FROM module_people WHERE module_id = ?');
        $st->bind_param('s', $id);
        $st->execute();
        $st->close();
    }
    co_module_log($db, $id, 'remove', $m['version'], is_string($in['by'] ?? null) && $in['by'] !== '' ? mb_substr($in['by'], 0, 64) : 'installer', ['data' => $data]);
    co_modules($db, true);
    return ['ok' => true, 'data' => $data];
    } finally { co_module_cache_invalidate(); }
}

/** F17a.6: the icon of a module from its manifest whether it is on or not - its own top-level icon, else the app's, else
 * of any other page; '' = none. */
function co_module_icon(array $m): string
{
    $own = is_string($m['manifest']['icon'] ?? null) ? trim($m['manifest']['icon']) : '';
    if ($own !== '' && mb_strlen($own) <= 8 && !preg_match('/[\x00-\x1f<>"\'&]/u', $own)) return $own;
    $ui = co_module_ui($m);
    foreach ($ui as $u) if (($u['app'] ?? false) === true && isset($u['icon'])) return $u['icon'];
    foreach ($ui as $u) if (isset($u['icon'])) return $u['icon'];
    return '';
}

// F17a.7: the picture of a module (manifest iconImage, an svg file of the module): only plain vector drawing, no script,
// style, text, links out, images or foreign content, so that it stays a picture wherever it is shown
const CO_MODULE_SVG_MAX = 8192;
const CO_MODULE_SVG_TAGS = ['svg', 'defs', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
    'lineargradient', 'radialgradient', 'stop', 'title', 'desc', 'clippath', 'mask', 'use'];
const CO_MODULE_SVG_ATTRS = ['xmlns', 'viewbox', 'width', 'height', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx',
    'ry', 'fx', 'fy', 'd', 'points', 'fill', 'fill-opacity', 'fill-rule', 'clip-rule', 'stroke', 'stroke-width',
    'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset',
    'opacity', 'transform', 'id', 'offset', 'stop-color', 'stop-opacity', 'gradientunits', 'gradienttransform',
    'spreadmethod', 'clip-path', 'mask', 'clippathunits', 'maskunits', 'maskcontentunits', 'href', 'xlink:href',
    'xmlns:xlink', 'preserveaspectratio', 'version'];

/** The svg text when it is a plain drawing by the rules above, else ''. */
function co_module_svg_clean(string $svg): string
{
    if ($svg === '' || strlen($svg) > CO_MODULE_SVG_MAX || !class_exists('DOMDocument')) return '';
    // no DOCTYPE (entities), no processing instructions other than the xml declaration, no CDATA
    if (preg_match('/<!DOCTYPE|<!ENTITY|<!\[CDATA\[|<\?(?!xml\s)/i', $svg)) return '';
    $doc = new DOMDocument();
    $prev = libxml_use_internal_errors(true);
    $okXml = $doc->loadXML($svg, LIBXML_NONET);
    libxml_clear_errors();
    libxml_use_internal_errors($prev);
    $root = $doc->documentElement;
    if (!$okXml || !$root || strtolower($root->localName) !== 'svg' || $root->namespaceURI !== 'http://www.w3.org/2000/svg') return '';
    foreach ($doc->getElementsByTagName('*') as $el) {
        if (!in_array(strtolower((string)$el->localName), CO_MODULE_SVG_TAGS, true)) return '';
        if ($el->namespaceURI !== 'http://www.w3.org/2000/svg') return '';
        foreach ($el->attributes as $a) {
            $name = strtolower($a->prefix ? $a->prefix . ':' . $a->localName : $a->localName);
            if (!in_array($name, CO_MODULE_SVG_ATTRS, true)) return '';
            $v = (string)$a->value;
            // links only inside the drawing (#id), paint servers only url(#id)
            if (($name === 'href' || $name === 'xlink:href') && !preg_match('/^#[A-Za-z][\w.-]*$/', $v)) return '';
            if (preg_match('/url\s*\(/i', $v) && !preg_match('/^\s*url\(\s*#[A-Za-z][\w.-]*\s*\)\s*$/', $v)) return '';
            if (preg_match('/javascript:|data:|&#|\\\\/i', $v)) return '';
        }
    }
    // around the root only comments (an attribution line), as freedom_modules.py check accepts
    foreach ($doc->childNodes as $n) if ($n->nodeType !== XML_ELEMENT_NODE && $n->nodeType !== XML_COMMENT_NODE) return '';
    return $svg;
}

/** F17a.7: the picture of a module as a data: address (manifest iconImage = a registered .svg file of the module whose
 * sha256 still matches and that passes co_module_svg_clean); '' = none, the emoji icon stays. */
function co_module_icon_image(array $m): string
{
    $rel = is_string($m['manifest']['iconImage'] ?? null) ? $m['manifest']['iconImage'] : '';
    if (!preg_match('#^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*\.svg$#', $rel) || str_contains($rel, '..') || !isset($m['files'][$rel])) return '';
    try { $f = co_module_home($m['id']) . "/$rel"; } catch (InvalidArgumentException) { return ''; }
    if (!is_file($f) || filesize($f) > CO_MODULE_SVG_MAX) return '';
    $t = (string)file_get_contents($f);
    if (!hash_equals((string)$m['files'][$rel], hash('sha256', $t))) return '';
    $t = co_module_svg_clean(trim($t));
    return $t === '' ? '' : 'data:image/svg+xml;base64,' . base64_encode($t);
}

/** F17a.6: ids of the installed modules whose manifest requires.modules names this one. */
function co_module_required_by(mysqli $db, string $id): array
{
    return co_module_dependents(co_modules($db), $id);
}

/** The pure part of co_module_required_by over a list of modules (rows with id and manifest). */
function co_module_dependents(array $mods, string $id): array
{
    $out = [];
    foreach ($mods as $o) {
        if ($o['id'] === $id) continue;
        $req = $o['manifest']['requires']['modules'] ?? null;
        if (is_array($req) && in_array($id, $req, true)) $out[] = $o['id'];
    }
    sort($out);
    return $out;
}

/**
 * F17a.6 (SPEC §3.6c п. 11.3): user op module_remove - the owner removes a module from its icon in Settings -> Modules.
 * Data is always kept (a new install picks it up); erasing stays with freedom_modules.py on the home PC. A module other
 * installed modules require is refused with their ids. The home PC's sync stops its services and tools.
 */
function co_module_remove_user(mysqli $db, string $id, string $by): array
{
    if (!isset(co_modules($db)[$id])) return ['ok' => false, 'error' => 'not_found'];
    $need = co_module_required_by($db, $id);
    if ($need) return ['ok' => false, 'error' => 'required_by', 'requiredBy' => $need];
    return co_module_remove($db, ['id' => $id, 'data' => 'keep', 'by' => $by]);
}

/** op modules_host {action: list|install|remove|set|person}: the installer's channel. */
function co_modules_host(mysqli $db, array $in): array
{
    $action = (string)($in['action'] ?? 'list');
    return match ($action) {
        'list'    => ['ok' => true, 'ext' => CO_EXT_VERSION, 'modules' => array_values(array_map(static fn(array $m): array => [
            'id' => $m['id'], 'version' => $m['version'], 'enabled' => $m['enabled'], 'standard' => $m['standard'],
            'publisher' => $m['publisher'], 'files' => $m['files'], 'envs' => co_module_envs($m),
            // Bridge's module loader (F10): whose switch lets the module work for them (personal modules only)
            'people' => co_module_personal($m) ? (object)array_combine(co_member_envs(), array_map(
                static fn(string $env): string => co_module_person_mode($db, $m, $env), co_member_envs())) : null],
            co_modules($db)))],
        'install' => co_module_install($db, $in),
        'remove'  => co_module_remove($db, $in),
        'set'     => co_module_set($db, (string)($in['id'] ?? ''), !empty($in['enabled']), 'installer'),
        'person'  => co_module_person_set($db, (string)($in['id'] ?? ''), (string)($in['env'] ?? ''), (string)($in['mode'] ?? ''), ''),
        default   => throw new InvalidArgumentException('unknown action'),
    };
}

/** A short plain string field of a request ('' when missing). */
function co_module_in_str(array $in, string $key, int $max): string
{
    $v = $in[$key] ?? '';
    if (!is_string($v) || mb_strlen($v) > $max || preg_match('/[\x00-\x1f\x7f]/', $v)) throw new InvalidArgumentException("bad $key");
    return $v;
}

/** F14f: a launcher app can open one persistent chat per environment. */
function co_module_chat_decl(array $m): ?array
{
    $d = $m['manifest']['provides']['moduleChat'] ?? null;
    if (!is_array($d)) return null;
    $mode = (string)($d['mode'] ?? '');
    $panel = (string)($d['panel'] ?? '');
    if (!in_array($mode, array_column(co_module_modes($m), 'key'), true)) return null;
    $panels = array_filter(co_module_ui($m), static fn($u) => $u['slot'] === 'ui.panel');
    if (!in_array($panel, array_column($panels, 'id'), true)) return null;
    $apps = array_values(array_filter(co_module_ui($m), static fn($u) => !empty($u['app'])));
    return ['mode' => $mode, 'panel' => $panel,
        'icon' => co_module_decl_str($d['icon'] ?? $apps[0]['icon'] ?? '▫', 8),
        'label' => co_module_decl_str($d['label'] ?? $m['manifest']['title'] ?? $m['id'], 60)];
}

// ---- F16b-5 (SPEC §3.4a п. 3, 9a, 11): the types a module describes once in its manifest (provides.objects) ----

// /D: no "$" before a trailing newline. A kind is the bare segment of the address; its public name is <module id>.<kind>
const CO_OBJ_KIND_RE = '/^[a-z0-9][a-z0-9-]{0,31}$/D';
const CO_OBJ_LINK_TYPE_DECL_RE = '/^[a-z0-9][a-z0-9.-]{0,63}$/D';
const CO_OBJ_LANG_RE = '/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/D';
const CO_OBJ_TITLE_MAX = 60;
const CO_OBJ_MAX_KINDS = 32;
const CO_OBJ_MAX_LINK_TYPES = 64;

/**
 * Names the core gives its own base link types (SPEC §3.4a п. 3.3; en, ru, nl): [type, inverse, directed, [en, ru, nl]].
 * The inverse of a type is the base type that reads the same link from the other end; a symmetric one is its own inverse.
 */
const CO_OBJ_BASE_TITLES = [
    ['part-of', 'contains', true, ['part of', 'часть', 'onderdeel van']],
    ['contains', 'part-of', true, ['contains', 'содержит', 'bevat']],
    ['about', 'subject-of', true, ['about', 'посвящено', 'over']],
    ['subject-of', 'about', true, ['subject of', 'тема для', 'onderwerp van']],
    ['mentions', 'mentioned-in', true, ['mentions', 'упоминает', 'vermeldt']],
    ['mentioned-in', 'mentions', true, ['mentioned in', 'упомянут в', 'vermeld in']],
    ['derived-from', 'source-of', true, ['derived from', 'сделано из', 'afgeleid van']],
    ['source-of', 'derived-from', true, ['source of', 'источник для', 'bron van']],
    ['replies-to', 'has-reply', true, ['replies to', 'ответ на', 'antwoordt op']],
    ['has-reply', 'replies-to', true, ['has reply', 'есть ответ', 'heeft antwoord']],
    ['version-of', 'has-version', true, ['version of', 'версия', 'versie van']],
    ['has-version', 'version-of', true, ['has version', 'есть версия', 'heeft versie']],
    ['replaces', 'replaced-by', true, ['replaces', 'заменяет', 'vervangt']],
    ['replaced-by', 'replaces', true, ['replaced by', 'заменено на', 'vervangen door']],
    ['same-as', 'same-as', false, ['same as', 'то же, что', 'hetzelfde als']],
    ['copy-of', 'has-copy', true, ['copy of', 'копия', 'kopie van']],
    ['has-copy', 'copy-of', true, ['has copy', 'есть копия', 'heeft kopie']],
    ['participant', 'participates-in', true, ['participant', 'участник', 'deelnemer']],
    ['participates-in', 'participant', true, ['participates in', 'участвует в', 'neemt deel aan']],
    ['knows', 'knows', false, ['knows', 'знает', 'kent']],
    ['scheduled-for', 'has-scheduled', true, ['scheduled for', 'назначено по поводу', 'gepland voor']],
    ['has-scheduled', 'scheduled-for', true, ['has scheduled', 'есть назначенное', 'heeft gepland']],
    ['depends-on', 'blocks', true, ['depends on', 'зависит от', 'hangt af van']],
    ['blocks', 'depends-on', true, ['blocks', 'блокирует', 'blokkeert']],
    ['custodian', 'custodian-of', true, ['custodian', 'ответственный', 'beheerder']],
    ['custodian-of', 'custodian', true, ['custodian of', 'отвечает за', 'beheerder van']],
    ['held-by', 'holds', true, ['held by', 'хранится у', 'in bezit van']],
    ['holds', 'held-by', true, ['holds', 'хранит', 'bewaart']],
    ['related', 'related', false, ['related', 'связано', 'gerelateerd']],
];

/** Posthumous link types of the core (CO_OBJ_POSTHUMOUS): [type, directed, [en, ru], [inverse en, ru]]. */
const CO_OBJ_POSTHUMOUS_TITLES = [
    ['merged-into', true, ['merged into', 'объединено в'], ['merged from', 'объединено из']],
    ['successor', true, ['successor', 'преемник'], ['predecessor', 'предшественник']],
    ['split-into', true, ['split into', 'разделено на'], ['split from', 'выделено из']],
    ['copy-held-by', true, ['copy held by', 'копия у'], ['holds a copy', 'держит копию']],
    ['see-also', false, ['see also', 'см. также'], ['see also', 'см. также']],
];

/** No control (Cc) or format (Cf: bidi marks, zero-width space …) characters; the joiner U+200D stays for emoji sequences. */
function co_obj_plain_text(string $s): bool
{
    return mb_check_encoding($s, 'UTF-8') && !preg_match('/(?!\x{200D})[\p{Cc}\p{Cf}]/u', $s);
}

/** A title object {en, ru?, …} read defensively: language => 1..60 characters; null without a usable en. */
function co_obj_title_decl(mixed $t): ?array
{
    if (!is_array($t) || !is_string($t['en'] ?? null)) return null;
    $out = [];
    foreach ($t as $lang => $s) {
        if (!is_string($lang) || !preg_match(CO_OBJ_LANG_RE, $lang) || !is_string($s)) continue;
        $s = trim($s);
        if ($s !== '' && mb_strlen($s) <= CO_OBJ_TITLE_MAX && co_obj_plain_text($s)) $out[$lang] = $s;
    }
    return isset($out['en']) ? $out : null;
}

/** F17a.3: ui.page project: {fn: {en, ru…}, match: [names]} - the names an app's project may have; null when there is no usable hint. */
function co_module_project_hint(mixed $h): ?array
{
    if (!is_array($h)) return null;
    $fn = co_obj_title_decl($h['fn'] ?? null);
    if ($fn === null) return null;
    $match = [];
    foreach (array_slice(is_array($h['match'] ?? null) && array_is_list($h['match']) ? $h['match'] : [], 0, 8) as $s) {
        if (is_string($s) && trim($s) !== '' && mb_strlen(trim($s)) <= CO_OBJ_TITLE_MAX && co_obj_plain_text(trim($s))) $match[] = trim($s);
    }
    return ['fn' => $fn, 'match' => $match];
}

/** The title in a language (its first two letters), else en. */
function co_obj_title_in(array $title, string $lang = 'en'): string
{
    $lang = strtolower(substr($lang, 0, 2));
    return (string)($title[$lang] ?? $title['en'] ?? (reset($title) ?: ''));
}

/** One emoji as an icon (non-ASCII, no spaces, at most 12 code points), or null. */
function co_obj_icon_decl(mixed $i): ?string
{
    if (!is_string($i) || $i === '' || !mb_check_encoding($i, 'UTF-8') || preg_match('/[\x00-\x7f\s]/u', $i) || mb_strlen($i) > 12 || !co_obj_plain_text($i)
        || !preg_match('/[^\p{Cf}\p{Mn}]/u', $i)) return null;
    return $i;
}

/** The kinds and link types a manifest declares, defensively read: ['kinds' => [kind => decl], 'linkTypes' => [type => decl]]. */
function co_module_object_types(array $m): array
{
    require_once __DIR__ . '/objstore-lib.php';
    $objs = $m['manifest']['provides']['objects'] ?? null;
    $kinds = [];
    $links = [];
    if (!is_array($objs) || $m['id'] === 'co') return ['kinds' => $kinds, 'linkTypes' => $links];
    $posthumous = array_keys(CO_OBJ_POSTHUMOUS);
    foreach (array_slice(is_array($objs['kinds'] ?? null) && array_is_list($objs['kinds']) ? $objs['kinds'] : [], 0, CO_OBJ_MAX_KINDS) as $x) {
        if (!is_array($x) || !is_string($x['kind'] ?? null) || !preg_match(CO_OBJ_KIND_RE, $x['kind']) || in_array($x['kind'], CO_OBJ_CORE_KINDS, true)) continue;
        $title = co_obj_title_decl($x['title'] ?? null);
        if ($title === null || isset($kinds[$x['kind']])) continue;
        $kinds[$x['kind']] = ['title' => $title, 'icon' => co_obj_icon_decl($x['icon'] ?? null),
            'plate' => ($x['plate'] ?? 'default') === 'generic' ? 'generic' : 'default'];
    }
    foreach (array_slice(is_array($objs['linkTypes'] ?? null) && array_is_list($objs['linkTypes']) ? $objs['linkTypes'] : [], 0, CO_OBJ_MAX_LINK_TYPES) as $x) {
        if (!is_array($x) || !is_string($x['type'] ?? null) || !preg_match(CO_OBJ_LINK_TYPE_DECL_RE, $x['type'])
            || !str_starts_with($x['type'], $m['id'] . '.') || strlen($x['type']) === strlen($m['id']) + 1
            || in_array($x['type'], CO_OBJ_BASES, true) || in_array($x['type'], $posthumous, true) || isset($links[$x['type']])) continue;
        $title = co_obj_title_decl($x['title'] ?? null);
        $directed = ($x['directed'] ?? true) !== false;
        $inverse = co_obj_title_decl($x['inverseTitle'] ?? null);
        if ($title === null || ($directed && $inverse === null)) continue;
        $base = $x['base'] ?? null;
        $links[$x['type']] = ['base' => is_string($base) && in_array($base, CO_OBJ_BASES, true) ? $base : null,
            'title' => $title, 'inverseTitle' => $directed ? $inverse : $title, 'directed' => $directed];
    }
    return ['kinds' => $kinds, 'linkTypes' => $links];
}

/**
 * The registry of types of the ENABLED modules (a switched-off module gives none) plus the core's own link types, cached per
 * request ($fresh after a change): ['kinds' => ["<module id>.<kind>" => {module, kind (the same public name), title, icon,
 * plate}], 'linkTypes' => [type => {module, base, title, inverseTitle, directed}]]. A module's link type starts with its
 * own id ("<module id>.<name>"), so two modules never share one. $env: only modules that work for that environment
 * (null = all enabled ones, for the owner).
 */
function co_obj_types(mysqli $db, bool $fresh = false, ?string $env = null): array
{
    static $cache = [];
    $ck = $env ?? '';
    if ($fresh) $cache = [];
    if (isset($cache[$ck])) return $cache[$ck];
    require_once __DIR__ . '/objstore-lib.php';
    $links = [];
    $titles = [];
    foreach (CO_OBJ_BASE_TITLES as [$type, , , $t]) $titles[$type] = ['en' => $t[0], 'ru' => $t[1], 'nl' => $t[2]];
    foreach (CO_OBJ_BASE_TITLES as [$type, $inv, $directed]) {
        $links[$type] = ['module' => 'co', 'base' => $type, 'directed' => $directed, 'title' => $titles[$type], 'inverseTitle' => $titles[$inv]];
    }
    foreach (CO_OBJ_POSTHUMOUS_TITLES as [$type, $directed, $t, $i]) {
        $links[$type] = ['module' => 'co', 'base' => CO_OBJ_POSTHUMOUS[$type], 'directed' => $directed,
            'title' => ['en' => $t[0], 'ru' => $t[1]], 'inverseTitle' => ['en' => $i[0], 'ru' => $i[1]]];
    }
    // F17a.3 (SPEC §3.6c п. 5.1): an app set by the person as the app of a project, a chat or a folder (a module's own is "<module>.app-for")
    $links['co.app-for'] = ['module' => 'co', 'base' => 'related', 'directed' => true, 'title' => ['en' => 'App of the project', 'ru' => 'Приложение проекта', 'nl' => 'App van het project'],
        'inverseTitle' => ['en' => 'Project of the app', 'ru' => 'Проект приложения', 'nl' => 'Project van de app']];
    $kinds = [];
    foreach (co_modules($db) as $m) {
        if (!$m['enabled'] || ($env !== null && !co_module_for_env($m, $env))) continue;
        $d = co_module_object_types($m);
        foreach ($d['kinds'] as $k => $x) $kinds[$m['id'] . '.' . $k] = ['module' => $m['id'], 'kind' => $m['id'] . '.' . $k] + $x;
        foreach ($d['linkTypes'] as $t => $x) if (!isset($links[$t])) $links[$t] = ['module' => $m['id']] + $x;
    }
    return $cache[$ck] = ['kinds' => $kinds, 'linkTypes' => $links];
}

/**
 * User op obj_types: metadata of modules, no data of any environment. The owner of the installation sees every enabled
 * module's types; another person only those of modules that work for their environment (as modules_list does).
 */
function co_obj_types_reply(mysqli $db, ?string $env = null): array
{
    $t = co_obj_types($db, false, $env);
    return ['kinds' => (object)$t['kinds'], 'linkTypes' => (object)$t['linkTypes']];
}

/**
 * The descriptions of the types met in an obj_about answer (for an agent that meets another module's type): link types by
 * type, kinds by "<module>/<kind>" of the cards in it - what a module or the core described, nothing else.
 */
function co_obj_types_for(mysqli $db, array $answer): array
{
    $reg = co_obj_types($db);
    $link = [];
    $kind = [];
    $cards = is_array($answer['card'] ?? null) ? [$answer['card']] : [];
    foreach (array_merge([$answer], is_array($answer['next'] ?? null) ? array_values($answer['next']) : []) as $part) {
        foreach ((array)($part['links'] ?? []) as $l) {
            $t = (string)($l['type'] ?? '');
            if (isset($reg['linkTypes'][$t])) $link[$t] = $reg['linkTypes'][$t];
            if (is_array($l['other'] ?? null)) $cards[] = $l['other'];
        }
    }
    foreach ($cards as $c) {
        try {
            $a = co_obj_parse((string)($c['addr'] ?? ''));
        } catch (InvalidArgumentException) {
            continue;
        }
        $key = $a['module'] . '.' . ($a['path'] ? end($a['path'])['type'] : '');
        if (isset($reg['kinds'][$key])) $kind[$key] = $reg['kinds'][$key];
    }
    return ['link' => (object)$link, 'kind' => (object)$kind];
}

/**
 * SPEC §3.4a п. 9a: a module may narrow the plate of its kind - on level 1 `fn` is the common name of the kind, not the
 * personal name (a mail subject can be personal by itself). Only narrows: a level above 1 and the core's own kinds are
 * left as they are, and no other value than default | generic exists.
 * TODO (not F16c: no resolver of module addresses appeared there - this server resolves only module co, home objects are never
 * looked up here, SPEC §3.4a п. 4.4): when a keeper of a module can hand the server a plate, its resolver must fill $r['module'] and
 * $r['kind'] (bare segment), and an end-to-end test of the plate of a real module object replaces the stand-in $r of objtypes-test.php.
 */
function co_obj_plate_fn(mysqli $db, array $acc, array $r, string $fn, int $lvl): string
{
    $module = (string)($r['module'] ?? 'co');
    if ($lvl !== CO_OBJ_PLATE || $module === 'co') return $fn;
    $k = co_obj_types($db)['kinds'][$module . '.' . (string)($r['kind'] ?? '')] ?? null;
    return $k !== null && $k['plate'] === 'generic' ? co_obj_title_in($k['title'], (string)($acc['lang'] ?? 'en')) : $fn;
}

/** Modules explicitly opt their short, idempotent session reads into batching. Never host operations. */
function co_module_batch_ops(array $m): array
{
    $declared = $m['manifest']['server']['batchReads'] ?? [];
    return is_array($declared) ? array_values(array_intersect(array_filter($declared, 'is_string'), co_module_ops($m, 'user'))) : [];
}
function co_module_batch_read(mysqli $db, string $op): bool
{
    $m = co_module_for_op($db, 'user', $op);
    return $m !== null && $m['standard'] && co_module_for_op($db, 'host', $op) === null
        && in_array($op, co_module_batch_ops($m), true);
}


/** A single lock serializes cold readers and invalidation, so an old builder cannot resurrect a removed entry. */
function co_module_cache_lock()
{
    $path = co_push_state_dir() . '/module-assets.lock';
    $h = @fopen($path, 'c');
    if ($h === false) return false;
    @chmod($path, 0600);
    if (!flock($h, LOCK_EX)) { fclose($h); return false; }
    return $h;
}

function co_module_cache_invalidate(): void
{
    $h = co_module_cache_lock();
    if ($h === false) throw new RuntimeException('module cache lock unavailable');
    try {
        $path = co_push_state_dir() . '/module-assets.json';
        if (is_file($path) && !@unlink($path)) throw new RuntimeException('module cache invalidation failed');
    } finally { flock($h, LOCK_UN); fclose($h); }
}

/** DB access is deferred until a locked cache miss; only public asset metadata is persisted. */
function co_module_asset_snapshot(?callable $load = null): array
{
    $load ??= static function (): array {
        $db = co_db();
        $entries = [];
        foreach (co_modules($db, true) as $id => $m) {
            $entries[$id] = ['id' => $id, 'enabled' => $m['enabled'], 'files' => $m['files'],
                'manifest' => ['envs' => co_module_envs($m)]];
        }
        return ['modules' => $entries, 'origins' => co_module_ext_origins($db)];
    };
    $h = co_module_cache_lock();
    if ($h === false) return $load();
    try {
        $path = co_push_state_dir() . '/module-assets.json';
        $v = json_decode((string)@file_get_contents($path), true);
        if (is_array($v) && ($v['version'] ?? null) === 1 && is_numeric($v['time'] ?? null)
            && $v['time'] <= time() && $v['time'] > time() - 30
            && is_array($v['modules'] ?? null) && is_array($v['origins'] ?? null)) return $v;
        $v = $load() + ['version' => 1, 'time' => time()];
        try { co_push_write_atomic($path, json_encode($v, JSON_THROW_ON_ERROR), 0600); }
        catch (Throwable) { /* A read-only filesystem still permits DB-backed serving. */ }
        return $v;
    } finally { flock($h, LOCK_UN); fclose($h); }
}

function co_module_etag_matches(string $etag, string $header): bool
{
    foreach (explode(',', $header) as $tag) {
        $tag = trim($tag);
        if ($tag === '*' || preg_replace('/^W\//', '', $tag) === '"' . $etag . '"') return true;
    }
    return false;
}
