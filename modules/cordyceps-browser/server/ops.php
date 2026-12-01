<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// Private web metadata keeper over the existing encrypted home-relay.
declare(strict_types=1);

const CO_WEB_KEEPER_MODULE = 'cordyceps-browser';

/** [relay lib, its context for my environment], or null when the module home-relay is not enabled. */
function co_web_keeper_relay(array $c): ?array
{
    if (isset($c['relay'])) return $c['relay'];  // tests
    $m = co_modules($c['db'])['home-relay'] ?? null;
    if ($m === null || !$m['enabled']) return null;
    $lib = co_module_load($m)['relay'] ?? null;
    if (!is_array($lib)) return null;
    $rc = co_module_ctx($c['db'], $m, (string)$c['myEnv'], (bool)($c['owner'] ?? false), (string)($c['email'] ?? ''));
    // a page's call answers right after the relay, so its database connection may close while it waits (shared host)
    if (!isset($c['actor'])) $rc['release'] = static function () use ($c): void { try { $c['db']?->close(); } catch (Throwable) {} };
    return [$lib, $rc];
}

function co_web_keeper_status(array $c): array
{
    $r = co_web_keeper_relay($c);
    if ($r === null) return ['online' => false, 'paired' => false];
    [$lib, $rc] = $r;
    $st = $lib['status']($rc, CO_WEB_KEEPER_MODULE);
    $mine = is_array($st['status'] ?? null) ? $st['status'] : [];
    $served = !empty($st['paired']) && !empty($st['served']);
    return ['env' => (string)($st['env'] ?? ''), 'module' => CO_WEB_KEEPER_MODULE, 'paired' => $served,
        'online' => $served && !empty($st['online']) && ($mine['bound'] ?? false) === true, 'seen' => (int)($st['seen'] ?? 0),
        'pub' => (string)($st['pub'] ?? '')]
        + (isset($st['error']) ? ['error' => (string)$st['error']] : []);
}

function co_web_keeper_call(array $c, array $in): array
{
    $r = co_web_keeper_relay($c);
    if ($r === null) return ['error' => 'not_paired'];
    [$lib, $rc] = $r;
    return $lib['call']($rc, CO_WEB_KEEPER_MODULE, $in);
}

return [
    'user' => [
        'web_status' => static fn(array $c, array $in): array => co_web_keeper_status($c),
        'web_call' => static fn(array $c, array $in): array => co_web_keeper_call($c, $in),
    ],
    'push' => [],
    'host' => [],
];
