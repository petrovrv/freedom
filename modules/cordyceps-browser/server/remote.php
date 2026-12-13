<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
declare(strict_types=1);

// Authenticated HTTPS fallback. State is private, bounded and scoped to the logged-in owner.
// IDs identify leases, not bearer credentials. No CDP method or script crosses this interface.
const CO_REMOTE_HOST_TTL = 30;
const CO_REMOTE_CLIENT_TTL = 15;

function co_remote_id(mixed $v): bool { return is_string($v) && preg_match('/^[a-f0-9]{32}$/D', $v) === 1; }
function co_remote_string(mixed $v, int $max): bool { return is_string($v) && strlen($v) <= $max && preg_match('//u', $v) === 1 && !str_contains($v, "\0"); }
function co_remote_int(mixed $v, int $min, int $max): bool { return is_int($v) && $v >= $min && $v <= $max; }
function co_remote_base64(mixed $v, int $min, int $max): bool {
    if (!is_string($v) || strlen($v) > (int)ceil($max / 3) * 4) return false;
    $raw = base64_decode($v, true);
    return $raw !== false && strlen($raw) >= $min && strlen($raw) <= $max && base64_encode($raw) === $v;
}
function co_remote_sealed(mixed $v, int $max): bool {
    return is_array($v) && count($v) === 2 && co_remote_int($v['seq'] ?? null, 1, 2147483647)
        && is_array($v['box'] ?? null) && count($v['box']) === 2
        && co_remote_base64($v['box']['iv'] ?? null, 12, 12) && co_remote_base64($v['box']['data'] ?? null, 16, $max);
}
function co_remote_command(mixed $v): bool {
    return co_remote_sealed($v, 20000);
}
function co_remote_frame(mixed $v): bool {
    return co_remote_sealed($v, 1500000);
}
function co_remote_clear_client(array &$s): void {
    unset($s['client'], $s['client_seen'], $s['session'], $s['frame'], $s['wrapped_key']);
    $s['commands'] = []; $s['accepted_seq'] = 0; $s['ack_seq'] = 0; $s['error'] = '';
}
function co_remote_exchange(array $c, array $in, bool $host): array {
    if (($c['owner'] ?? false) !== true || isset($c['actor'])) return ['error'=>'owner_required'];
    $env = $c['myEnv'] ?? ''; $dir = $c['stateDir'] ?? '';
    if (!is_string($env) || $env === '' || !is_string($dir) || !is_dir($dir)) return ['error'=>'remote_unavailable'];
    // Reject oversized envelopes including unused properties before persisting anything.
    $encoded = json_encode($in, JSON_UNESCAPED_SLASHES);
    if ($encoded === false || strlen($encoded) > ($host ? 2050000 : 450000)) return ['error'=>'remote_too_large'];
    $path = $dir . '/remote-' . hash('sha256', $env) . '.json';
    $f = @fopen($path, 'c+b');
    if (!$f) return ['error'=>'remote_unavailable'];
    @chmod($path, 0600);
    try {
        if (!flock($f, LOCK_EX)) return ['error'=>'remote_unavailable'];
        $raw = stream_get_contents($f, 3800001);
        $s = is_string($raw) && strlen($raw) <= 3800000 ? json_decode($raw, true) : null;
        if (!is_array($s)) $s = [];
        $now = time();
        if (($s['host_seen'] ?? 0) < $now - CO_REMOTE_HOST_TTL) $s = [];
        if (($s['client_seen'] ?? 0) < $now - CO_REMOTE_CLIENT_TTL) co_remote_clear_client($s);
        $out = co_remote_transition($s, $in, $host, $now);
        $data = json_encode($s, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
        rewind($f);
        if ($data === false || !ftruncate($f, 0) || fwrite($f, $data) !== strlen($data) || !fflush($f)) return ['error'=>'remote_unavailable'];
        return $out;
    } finally { flock($f, LOCK_UN); fclose($f); }
}
function co_remote_transition(array &$s, array $in, bool $host, int $now): array {
    $action = $in['action'] ?? '';
    if ($host) {
        $id = $in['host_id'] ?? null;
        if (!co_remote_id($id) || !in_array($action, ['start','poll','stop'], true)) return ['error'=>'bad_remote_host'];
        if ($action === 'start') {
            if (!co_remote_base64($in['public_key'] ?? null, 256, 768)) return ['error'=>'bad_remote_public_key'];
            if (isset($s['host']) && $s['host'] !== $id) return ['error'=>'host_busy'];
            if (isset($s['public_key']) && $s['public_key'] !== $in['public_key']) return ['error'=>'host_key_changed'];
            if (!isset($s['host'])) { $s = ['host'=>$id, 'public_key'=>$in['public_key']]; co_remote_clear_client($s); }
        } elseif (($s['host'] ?? '') !== $id) return ['error'=>'host_expired'];
        if ($action === 'stop') { $s = []; return ['online'=>false]; }
        $matches = isset($s['session']) && ($in['session'] ?? '') === $s['session'];
        if (isset($in['frame']) && !co_remote_frame($in['frame'])) return ['error'=>'bad_remote_frame'];
        if (isset($in['ack_seq']) && !co_remote_int($in['ack_seq'], 0, $matches ? ($s['accepted_seq'] ?? 0) : 2147483647)) return ['error'=>'bad_remote_ack'];
        if (isset($in['error']) && !co_remote_string($in['error'], 512)) return ['error'=>'bad_remote_error'];
        $s['host_seen'] = $now;
        if ($matches) {
            if (isset($in['frame']) && $in['frame']['seq'] > ($s['frame']['seq'] ?? 0)) $s['frame'] = $in['frame'];
            $s['ack_seq'] = max($s['ack_seq'] ?? 0, $in['ack_seq'] ?? 0);
            if (isset($in['error'])) $s['error'] = $in['error'];
        }
        // A host must first observe the session before receiving its input.
        $commands = $matches ? ($s['commands'] ?? []) : [];
        if ($matches) $s['commands'] = [];
        return ['online'=>true, 'session'=>$s['session'] ?? '', 'wrapped_key'=>$s['wrapped_key'] ?? '', 'client_online'=>isset($s['session']), 'commands'=>$commands];
    }
    if (!in_array($action, ['status','connect','poll','disconnect'], true)) return ['error'=>'bad_remote_action'];
    if ($action === 'status') return ['online'=>isset($s['host']), 'busy'=>isset($s['session']), 'public_key'=>$s['public_key'] ?? ''];
    if (!isset($s['host'])) return ['error'=>'host_offline', 'online'=>false];
    $id = $in['client_id'] ?? null;
    if (!co_remote_id($id)) return ['error'=>'bad_remote_client'];
    if ($action === 'connect') {
        if (($in['public_key'] ?? '') !== $s['public_key']) return ['error'=>'host_key_changed'];
        if (!co_remote_base64($in['wrapped_key'] ?? null, 256, 384)) return ['error'=>'bad_remote_wrapped_key'];
        if (isset($s['client']) && $s['client'] !== $id) return ['error'=>'client_busy'];
        if (isset($s['wrapped_key']) && $s['wrapped_key'] !== $in['wrapped_key']) return ['error'=>'client_key_changed'];
        if (!isset($s['client'])) { co_remote_clear_client($s); $s['client'] = $id; $s['session'] = bin2hex(random_bytes(16)); $s['wrapped_key'] = $in['wrapped_key']; }
    } elseif (($s['client'] ?? '') !== $id || ($s['session'] ?? '') !== ($in['session'] ?? null)) return ['error'=>'session_expired'];
    if ($action === 'disconnect') { co_remote_clear_client($s); return ['online'=>true, 'session'=>'']; }
    $commands = $in['commands'] ?? [];
    if (!is_array($commands) || !array_is_list($commands) || count($commands) > 16) return ['error'=>'bad_remote_commands'];
    $next = $s['accepted_seq'] ?? 0; $pending = [];
    foreach ($commands as $command) {
        if (!co_remote_command($command)) return ['error'=>'bad_remote_command'];
        if ($command['seq'] <= $next) continue; // Lost client response can be retried safely.
        if ($command['seq'] !== $next + 1) return ['error'=>'remote_seq_gap'];
        $pending[] = $command; $next++;
    }
    if (count($s['commands'] ?? []) + count($pending) > 64) return ['error'=>'remote_queue_full'];
    $s['commands'] = array_merge($s['commands'] ?? [], $pending); $s['accepted_seq'] = $next; $s['client_seen'] = $now;
    return ['online'=>true, 'session'=>$s['session'], 'public_key'=>$s['public_key'], 'frame'=>$s['frame'] ?? null,
        'accepted_seq'=>$next, 'ack_seq'=>$s['ack_seq'] ?? 0, 'error'=>$s['error'] ?? ''];
}
