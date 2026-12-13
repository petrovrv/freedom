<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// objects-lib.php (schema 29, Freedom F16a, SPEC §3.4a п. 1): object addresses
// aiwb://<env>[@<installation>]/<module>/<type>/<id>[/<type>/<id>…][@<version>][#<fragment>].
// An address is a URI, not a path: every segment is percent-encoded (RFC 3986, UTF-8, upper-case hex), our own ids
// (CHAT-…, numbers, hex, ULID) are unreserved and stay as they are; comparison and storage use the normalized form (only
// unreserved characters decoded, own installation dropped). Twin of co-web/src/objAddr.ts; both run objAddr.cases.json.
declare(strict_types=1);

const CO_OBJ_HOST_RE = '/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/';
const CO_OBJ_ENV_RE = '/^[a-z0-9-]{1,40}$/';
const CO_OBJ_MAX_LEN = 2048; // objects.addr / links.*_addr columns

/** Own DNS identity comes only from installation configuration, never the request Host header. */
function co_obj_installation(): ?string
{
    $url = function_exists('co_site_config') ? (string)co_site_config('site_url', '') : '';
    if (!preg_match('~^https?://([a-z0-9.-]+)(?::[0-9]+)?(?:/|$)~i', $url, $m)) return null;
    $host = strtolower($m[1]);
    return strlen($host) <= 253 && preg_match(CO_OBJ_HOST_RE, $host) ? $host : null;
}

/** Export keeps a remote authority; a local address needs a configured installation. */
function co_obj_addr_external(string $addr, ?string $self = null): string
{
    $self ??= co_obj_installation();
    $a = co_obj_parse(co_obj_normalize($addr, $self), $self);
    if (!isset($a['installation'])) {
        if (!$self) throw new InvalidArgumentException('installation not configured');
        $a['installation'] = strtolower($self);
    }
    return co_obj_format($a);
}

/** No existence claim and no lookup: this describes the authority supplied by the caller. */
function co_obj_remote(string $addr): ?array
{
    $addr = co_obj_normalize($addr);
    $a = co_obj_parse($addr);
    if (!isset($a['installation'])) return null;
    return ['addr' => $addr, 'status' => 'remote', 'install' => $a['installation'],
        'level' => 0, 'kind' => '', 'fn' => '', 'message' => 'This installation is not connected yet'];
}

/** Percent-encodes everything but A-Z a-z 0-9 - . _ ~ (so / ? # @ % : \ * " < > | and space always are). */
function co_obj_enc(string $s): string
{
    return preg_replace_callback('/[^A-Za-z0-9\-._~]/', static fn(array $m): string => '%' . strtoupper(bin2hex($m[0])), $s);
}

/** Decodes a raw segment; throws on a broken %-escape or invalid UTF-8. */
function co_obj_dec(string $raw): string
{
    if (preg_match('/%(?![0-9A-Fa-f]{2})/', $raw)) throw new InvalidArgumentException('bad percent-escape');
    $s = rawurldecode($raw);
    if (!mb_check_encoding($s, 'UTF-8')) throw new InvalidArgumentException('bad UTF-8');
    return $s;
}

// Raw segment as compared: hex upper case, unreserved decoded, everything else encoded (also literal sub-delimiters, so
// a+b and a%2Bb - one id after decoding - are one address, as co_obj_format writes it).
function co_obj_norm_seg(string $raw): string
{
    co_obj_dec($raw);
    $out = preg_replace_callback('/%([0-9A-Fa-f]{2})/', static function (array $m): string {
        $c = chr(hexdec($m[1]));
        return preg_match('/^[A-Za-z0-9\-._~]$/', $c) ? $c : '%' . strtoupper($m[1]);
    }, $raw);
    return preg_replace_callback('/[^A-Za-z0-9\-._~%]/u', static fn(array $m): string => co_obj_enc($m[0]), $out);
}

/** [auth, segs, version|null, fragment|null] of a raw address. */
function co_obj_split(string $addr): array
{
    if (strlen($addr) > CO_OBJ_MAX_LEN * 3) throw new InvalidArgumentException('address too long');
    if (!preg_match('~^aiwb://([^/?#]*)(/[^?#]*)(#.*)?$~is', trim($addr, " \t\n\r"), $m)) throw new InvalidArgumentException('not an aiwb:// address');
    $segs = explode('/', substr($m[2], 1));
    $n = count($segs);
    if ($n < 3 || $n % 2 === 0 || in_array('', $segs, true)) throw new InvalidArgumentException('need <module>/<type>/<id>[/<type>/<id>…]');
    $version = null;
    $at = strpos($segs[$n - 1], '@');
    if ($at !== false) {
        $version = substr($segs[$n - 1], $at + 1);
        $segs[$n - 1] = substr($segs[$n - 1], 0, $at);
        if ($version === '' || str_contains($version, '@') || $segs[$n - 1] === '') throw new InvalidArgumentException('bad @version');
    }
    foreach (array_slice($segs, 0, -1) as $s) if (str_contains($s, '@')) throw new InvalidArgumentException('@ inside a segment must be encoded');
    $frag = isset($m[3]) && $m[3] !== '' ? substr($m[3], 1) : null;
    if ($frag === '') throw new InvalidArgumentException('empty #fragment');
    return [$m[1], $segs, $version, $frag];
}

/** [env, installation|null] of the authority; the own installation folds to null. */
function co_obj_auth(string $auth, ?string $self): array
{
    $at = strpos($auth, '@');
    $env = $at === false ? $auth : substr($auth, 0, $at);
    $inst = $at === false ? null : strtolower(substr($auth, $at + 1));
    if ($env === '') throw new InvalidArgumentException('empty env');
    if (str_contains($env, ':')) throw new InvalidArgumentException(': in env');
    if ($inst !== null && (strlen($inst) > 253 || !preg_match(CO_OBJ_HOST_RE, $inst))) throw new InvalidArgumentException('bad installation');
    if ($inst !== null && $self !== null && $inst === strtolower($self)) $inst = null;
    return [$env, $inst];
}

/** Decoded parts: env, installation?, module, path [[type, id]…], version?, fragment?. */
function co_obj_parse(string $addr, ?string $self = null): array
{
    [$auth, $segs, $version, $frag] = co_obj_split($addr);
    [$env, $inst] = co_obj_auth($auth, $self ?? co_obj_installation());
    $dec = array_map('co_obj_dec', $segs);
    $path = [];
    for ($i = 1; $i < count($dec); $i += 2) $path[] = ['type' => $dec[$i], 'id' => $dec[$i + 1]];
    $r = ['env' => co_obj_dec($env)];
    if ($inst !== null) $r['installation'] = $inst;
    $r['module'] = $dec[0];
    $r['path'] = $path;
    if ($version !== null) $r['version'] = co_obj_dec($version);
    if ($frag !== null) $r['fragment'] = co_obj_dec($frag);
    return $r;
}

/** Address from decoded parts. */
function co_obj_format(array $a): string
{
    $path = $a['path'] ?? [];
    if (($a['env'] ?? '') === '' || ($a['module'] ?? '') === '' || !$path) throw new InvalidArgumentException('incomplete address');
    $inst = $a['installation'] ?? null;
    if ($inst !== null && !preg_match(CO_OBJ_HOST_RE, $inst)) throw new InvalidArgumentException('bad installation');
    $s = 'aiwb://' . co_obj_enc((string)$a['env']) . ($inst ? '@' . $inst : '') . '/' . co_obj_enc((string)$a['module']);
    foreach ($path as $p) {
        if (($p['type'] ?? '') === '' || (string)($p['id'] ?? '') === '') throw new InvalidArgumentException('incomplete address');
        $s .= '/' . co_obj_enc((string)$p['type']) . '/' . co_obj_enc((string)$p['id']);
    }
    if (isset($a['version'])) $s .= '@' . co_obj_enc((string)$a['version']);
    if (isset($a['fragment'])) $s .= '#' . co_obj_enc((string)$a['fragment']);
    if (strlen($s) > CO_OBJ_MAX_LEN) throw new InvalidArgumentException('address too long');
    return $s;
}

/** Normalized form for comparison and storage. */
function co_obj_normalize(string $addr, ?string $self = null): string
{
    [$auth, $segs, $version, $frag] = co_obj_split($addr);
    [$env, $inst] = co_obj_auth($auth, $self ?? co_obj_installation());
    $s = 'aiwb://' . co_obj_norm_seg($env) . ($inst !== null ? '@' . $inst : '') . '/' . implode('/', array_map('co_obj_norm_seg', $segs));
    if ($version !== null) $s .= '@' . co_obj_norm_seg($version);
    if ($frag !== null) $s .= '#' . co_obj_norm_seg($frag);
    if (strlen($s) > CO_OBJ_MAX_LEN) throw new InvalidArgumentException('address too long');
    return $s;
}

/** sha256 of the normalized address (objects.addr_hash, links.from_hash/to_hash). */
function co_obj_hash(string $addr, ?string $self = null): string
{
    return hash('sha256', co_obj_normalize($addr, $self));
}

function co_obj_chat_addr(string $env, string $chatId): string
{
    return co_obj_format(['env' => $env, 'module' => 'co', 'path' => [['type' => 'chat', 'id' => $chatId]]]);
}

function co_obj_msg_addr(string $env, string $chatId, int $seq): string
{
    return co_obj_format(['env' => $env, 'module' => 'co', 'path' => [['type' => 'chat', 'id' => $chatId], ['type' => 'msg', 'id' => (string)$seq]]]);
}

function co_obj_project_addr(string $env, string $projectId): string
{
    return co_obj_format(['env' => $env, 'module' => 'co', 'path' => [['type' => 'project', 'id' => $projectId]]]);
}

/** SPEC §3.4a п. 1.3b: members.env values outside [a-z0-9-]{1,40} - kept (never renamed), encoded in addresses, reported. */
function co_obj_env_exceptions(array $envs): array
{
    return array_values(array_filter($envs, static fn($e): bool => !preg_match(CO_OBJ_ENV_RE, (string)$e)));
}
