<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// php tests/family-permissions.php  (from the module folder): 0.7.4 - a member's WhatsApp turn always carries
// permissions: those of the chat's last turn typed in CO, else full; never isolated, never missing.
declare(strict_types=1);
function co_db_id_ok(mixed $v): bool { return is_string($v) && preg_match('/^[A-Za-z0-9_-]{1,64}$/', $v) === 1; }
require __DIR__ . '/../server/whatsapp-lib.php';
$checks = 0;
function check(bool $v, string $what): void { global $checks; if (!$v) throw new Exception("failed: $what"); $checks++; }
$full = ['files' => 'write', 'shell' => true, 'web' => true];
check(co_wa_family_permissions([]) === $full, 'no earlier turn: full');
check(co_wa_family_permissions(['permissions' => null]) === $full, 'earlier turn without permissions: full');
check(co_wa_family_permissions(['permissions' => ['files' => 'read', 'shell' => false, 'web' => true]])
    === ['files' => 'read', 'shell' => false, 'web' => true], 'switches of the CO chat are kept');
check(co_wa_family_permissions(['permissions' => ['files' => 'isolated', 'shell' => false]])['files'] === 'write', 'isolated never reaches a member');
check(co_wa_family_permissions(['permissions' => ['files' => 'bogus']])['files'] === 'write', 'unknown files value: write');
check(co_wa_family_permissions(['permissions' => ['web' => false]]) === ['web' => false, 'files' => 'write', 'shell' => true], 'missing keys filled');
$p = co_wa_family_permissions(['permissions' => ['files' => 'write', 'contextFolders' => [['id' => 'x', 'access' => 'ro']]]]);
check(($p['contextFolders'][0]['id'] ?? '') === 'x', 'other fields pass through');
echo "family-permissions: $checks checks OK\n";
