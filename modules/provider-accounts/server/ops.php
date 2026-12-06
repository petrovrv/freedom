<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// provider-accounts server part (0.2.0): the connect page reaches the account service of the person's home server
// through the module home-relay (the site as postman, end-to-end encrypted; see modules/home-relay/server/ops.php).
// The consent code passes this site in the address Google sends the person back to, but it is useless without the PKCE
// verifier and the client secret, which only the home server holds; tokens never come here.
//   user  acct_status - is the person's worker online and serving this module, its public key
//         acct_call   - {id, pk, iv, ct}: one sealed request to the account handler of my home server
declare(strict_types=1);

const CO_ACCT_MODULE = 'provider-accounts';

/** [relay lib, its context for my environment], or null when the module home-relay is not enabled. */
function co_acct_relay(array $c): ?array
{
    if (isset($c['relay'])) return $c['relay'];  // tests
    $m = co_modules($c['db'])['home-relay'] ?? null;
    if ($m === null || !$m['enabled']) return null;
    $lib = co_module_load($m)['relay'] ?? null;
    if (!is_array($lib)) return null;
    $rc = co_module_ctx($c['db'], $m, (string)$c['myEnv'], (bool)($c['owner'] ?? false), (string)($c['email'] ?? ''));
    if (!isset($c['actor'])) $rc['release'] = static function () use ($c): void { try { $c['db']?->close(); } catch (Throwable) {} };
    return [$lib, $rc];
}

function co_acct_status(array $c): array
{
    $r = co_acct_relay($c);
    if ($r === null) return ['online' => false, 'paired' => false];
    [$lib, $rc] = $r;
    $st = $lib['status']($rc, CO_ACCT_MODULE);
    return ['env' => (string)($st['env'] ?? ''), 'module' => CO_ACCT_MODULE, 'paired' => !empty($st['paired']),
        'online' => !empty($st['online']), 'served' => !empty($st['served']), 'pub' => (string)($st['pub'] ?? '')]
        + (isset($st['error']) ? ['error' => (string)$st['error']] : []);
}

function co_acct_call(array $c, array $in): array
{
    $r = co_acct_relay($c);
    if ($r === null) return ['error' => 'not_paired'];
    [$lib, $rc] = $r;
    return $lib['call']($rc, CO_ACCT_MODULE, $in);
}

return [
    'user' => [
        'acct_status' => static fn(array $c, array $in): array => co_acct_status($c),
        'acct_call' => static fn(array $c, array $in): array => co_acct_call($c, $in),
    ],
    'push' => [],
    'host' => [],
];
