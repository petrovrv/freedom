<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
declare(strict_types=1);

require_once __DIR__ . '/push-lib.php';

// vNEXT: filesystem-only hints; the queue remains authoritative. Never hold MySQL while waiting.
function co_wake_path(string $host): string
{
    // the id alphabet of co_db_id_ok; "slots" is the directory of the wait slots
    if (!preg_match('/^[A-Za-z0-9._@-]{1,128}$/D', $host) || str_contains($host, '..') || $host === 'slots') {
        throw new InvalidArgumentException('invalid wake host');
    }
    return co_push_ensure_dir(co_push_state_dir() . '/wake') . '/' . $host;
}

function co_wake_touch(string $host = '_any'): void
{
    try {
        // Unique content, not second-resolution mtime. Atomic replacement also works with concurrent submitters.
        co_push_write_atomic(co_wake_path($host), sprintf('%.6f', microtime(true)) . '-' . bin2hex(random_bytes(8)));
    } catch (Throwable $e) {
        // A hint failure must not make an already committed submission look unsuccessful.
        error_log('queue wake: ' . $e->getMessage());
    }
}

function co_wake_read(string $path): string
{
    clearstatcache(true, $path);
    return is_file($path) ? (string)file_get_contents($path) : '0';
}

// vNEXT (warm sessions): chats whose Claude process the host's Bridge may start ahead of the next message.
// wake/prewarm-<host>.json = {chatId: unix time}; job_wait hands them out once (and drops entries older than 2 min).
const CO_PREWARM_TTL = 120;

function co_prewarm_take(string $host, bool $add, string $chatId = ''): array
{
    $path = co_wake_path('prewarm-' . $host);
    $h = @fopen($path, 'c+');
    if (!$h) return [];
    try {
        if (!flock($h, LOCK_EX)) return [];
        $list = json_decode((string)stream_get_contents($h), true);
        $list = is_array($list) ? $list : [];
        $now = time();
        $list = array_filter($list, static fn($t): bool => is_int($t) && $now - $t < CO_PREWARM_TTL);
        if ($add) {
            $fresh = !isset($list[$chatId]);
            $list[$chatId] = $now;
            $out = [];
        } else {
            $fresh = false;
            $out = array_slice(array_keys($list), 0, 5);
            $list = [];
        }
        ftruncate($h, 0);
        rewind($h);
        fwrite($h, json_encode((object)$list));
        fflush($h);
        return $add ? ($fresh ? ['added'] : []) : $out;
    } finally {
        flock($h, LOCK_UN);
        fclose($h);
    }
}

// a chat was opened or typed into: hint the host of its last Claude job (no-op when one is pending already)
function co_prewarm_add(string $host, string $chatId): void
{
    try {
        if (co_prewarm_take($host, true, $chatId)) co_wake_touch($host);
    } catch (Throwable $e) {
        error_log('prewarm: ' . $e->getMessage());
    }
}

const CO_WAKE_MAX_WAIT = 15;
const CO_WAKE_SLOTS = 3;

// vNEXT: at most CO_WAKE_SLOTS waits at once per site (flock on state/wake/slots/N, released by the OS when the process
// ends); returns the open handle or null when all slots are taken.
function co_wake_slot()
{
    $dir = co_push_ensure_dir(co_push_state_dir() . '/wake/slots');
    for ($i = 0; $i < CO_WAKE_SLOTS; $i++) {
        $h = @fopen($dir . '/' . $i, 'c');
        if ($h && flock($h, LOCK_EX | LOCK_NB)) return $h;
        if ($h) fclose($h);
    }
    return null;
}

function co_job_wait(string $host, int $timeoutSec, string $since): array
{
    $paths = [co_wake_path($host), co_wake_path('_any')];
    $timeoutSec = max(1, min(CO_WAKE_MAX_WAIT, $timeoutSec));
    $slot = co_wake_slot();
    if ($slot === null) {
        // no free slot: answer at once, the caller polls again later
        return ['ok' => true, 'wake' => false, 'since' => $since !== '' ? $since : implode('|', array_map('co_wake_read', $paths)), 'retryAfter' => 5];
    }
    set_time_limit($timeoutSec + 10);
    ignore_user_abort(false);
    if (session_status() === PHP_SESSION_ACTIVE) session_write_close();
    $started = microtime(true);
    $deadline = hrtime(true) + $timeoutSec * 1000000000;
    try {
        do {
            $parts = array_map('co_wake_read', $paths);
            $token = implode('|', $parts);
            $wake = $since !== '' ? $token !== $since
                : max(array_map('floatval', $parts)) >= $started - 1;
            if ($wake || hrtime(true) >= $deadline || connection_aborted()) {
                $r = ['ok' => true, 'wake' => $wake, 'since' => $token];
                if ($wake) {
                    try { $p = co_prewarm_take($host, false); if ($p) $r['prewarm'] = $p; } catch (Throwable $e) { error_log('prewarm: ' . $e->getMessage()); }
                }
                return $r;
            }
            usleep(250000);
        } while (true);
    } finally {
        flock($slot, LOCK_UN);
        fclose($slot);
    }
}
