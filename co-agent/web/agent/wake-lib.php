<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
declare(strict_types=1);

require_once __DIR__ . '/push-lib.php';

// vNEXT: filesystem-only hints; the queue remains authoritative. Never hold MySQL while waiting.
function co_wake_path(string $host): string
{
    if (!preg_match('/^[A-Za-z0-9_-]{1,128}$/D', $host)) {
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

function co_job_wait(string $host, int $timeoutSec, string $since): array
{
    $paths = [co_wake_path($host), co_wake_path('_any')];
    $timeoutSec = max(1, min(25, $timeoutSec));
    set_time_limit($timeoutSec + 10);
    if (session_status() === PHP_SESSION_ACTIVE) session_write_close();
    $started = microtime(true);
    $deadline = hrtime(true) + $timeoutSec * 1000000000;
    do {
        $parts = array_map('co_wake_read', $paths);
        $token = implode('|', $parts);
        $wake = $since !== '' ? $token !== $since
            : max(array_map('floatval', $parts)) >= $started - 1;
        if ($wake || hrtime(true) >= $deadline) return ['ok' => true, 'wake' => $wake, 'since' => $token];
        usleep(250000);
    } while (true);
}
