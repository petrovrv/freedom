<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// Message cards of the WhatsApp agent account (module whatsapp 0.7.0, message card `whatsapp/draft`): the site holds NO draft.
//   Until 0.6.x the drafts (recipient, text, purpose) lay in clear in state/modules/whatsapp/drafts.json. Now the keeper at home
//   (home/keeper.py on the home server) stores them and the card page and the agent's app action reach it through the module
//   home-relay, end to end encrypted: the site only carries sealed envelopes (see modules/home-relay/server/ops.php) and
//   sees an opaque card id in a chat line and the flat counters of the keeper's status (open, queued; never text).
//   user  wa_draft_status  {} -> {env, paired, online, pub, open, queued}: the worker's public key for the page's envelope
//         wa_draft_call    {id, pk, iv, ct}: one sealed request of the card (get/save/send/cancel/discard) -> the sealed answer
//   agent wa_draft_create is an app action `via: home-relay` (core co_app_relay_*): it never reaches this file
//   host  wa_drafts_scrub  (deploy, explicit only): an older drafts.json is reduced to id/env/state/updated
// Send, the 10 s of Cancel and the person's confirmation are checked at home (keeper.py; hub/wactl.py is the relay policy:
// the page may call the card ops, an agent only wa_draft_create).
declare(strict_types=1);

const CO_WA_MODULE = 'whatsapp';

/** [relay lib, its context for my environment], or null when the module home-relay is not enabled. */
function co_wa_relay(array $c): ?array
{
    if (isset($c['relay'])) return $c['relay'];  // tests
    $m = co_modules($c['db'])['home-relay'] ?? null;
    if ($m === null || !$m['enabled']) return null;
    $lib = co_module_load($m)['relay'] ?? null;
    if (!is_array($lib)) return null;
    $rc = co_module_ctx($c['db'], $m, (string)$c['myEnv'], (bool)($c['owner'] ?? false), (string)($c['email'] ?? ''));
    // a page's call answers right after the relay, so its database connection may close while it waits (shared host)
    $rc['release'] = static function () use ($c): void { try { $c['db']?->close(); } catch (Throwable) {} };
    return [$lib, $rc];
}

/** The owner's environment only (the account is the owner's agent): a member never reaches the keeper. */
function co_wa_draft_owner(array $c): void
{
    if (!co_db_id_ok((string)($c['myEnv'] ?? '')) || empty($c['owner'])) throw new InvalidArgumentException('owner_only');
}

function co_wa_draft_status(array $c): array
{
    co_wa_draft_owner($c);
    $r = co_wa_relay($c);
    if ($r === null) return ['online' => false, 'paired' => false];
    [$lib, $rc] = $r;
    $st = $lib['status']($rc, CO_WA_MODULE);
    $mine = is_array($st['status'] ?? null) ? $st['status'] : [];
    $served = !empty($st['paired']) && !empty($st['served']);
    return ['env' => (string)($st['env'] ?? ''), 'module' => CO_WA_MODULE, 'paired' => $served,
        'online' => $served && !empty($st['online']) && ($mine['bound'] ?? false) === true, 'seen' => (int)($st['seen'] ?? 0),
        'pub' => (string)($st['pub'] ?? ''), 'open' => max(0, (int)($mine['open'] ?? 0)), 'queued' => max(0, (int)($mine['queued'] ?? 0))]
        + (isset($st['error']) ? ['error' => (string)$st['error']] : []);
}

function co_wa_draft_call(array $c, array $in): array
{
    co_wa_draft_owner($c);
    $r = co_wa_relay($c);
    if ($r === null) return ['error' => 'not_paired'];
    [$lib, $rc] = $r;
    return $lib['call']($rc, CO_WA_MODULE, $in);
}

/** Atomic replacement of $file: a temporary file in the same folder, flushed, then renamed. false when anything failed. */
function co_wa_draft_write(string $file, string $json): bool
{
    $tmp = $file . '.' . bin2hex(random_bytes(4)) . '.tmp';
    $h = @fopen($tmp, 'wb');
    if ($h === false) return false;
    $ok = fwrite($h, $json) === strlen($json) && fflush($h);
    if ($ok && function_exists('fsync')) $ok = fsync($h);
    fclose($h);
    if ($ok) $ok = @rename($tmp, $file);
    if (!$ok) @unlink($tmp);
    return $ok;
}

/**
 * Migration 0.6.x -> 0.7.0: stateDir/drafts.json keeps only {items: {id: {id, env, state, updated}}} (no recipient, text,
 * purpose, error, sentTo). A draft that was still open or queued can no longer be sent (its text is gone): `discarded`;
 * what was already handed to the PC (`sending`) turns `unknown`. The file is replaced atomically (the older bytes are gone
 * from the live file; copies in backups are the operator's to expire, see the rollout plan). -> number of drafts cleaned,
 * 0 when there was nothing to do; an unreadable file is left alone and reported as -1. Gate K11a: never run implicitly;
 * while a draft is still open (draft, queued, sending) the file is left as it is and -2 comes back, unless $force (the
 * owner has seen co_wa_drafts_pending and accepted that those drafts are gone).
 */
function co_wa_drafts_scrub(string $dir, bool $force = false, array $migrated = []): int
{
    $pending = co_wa_drafts_pending($dir, $migrated);
    if ($pending === -1) return -1;
    if (!$force && $pending > 0) return -2;
    $file = "$dir/drafts.json";
    if (!is_file($file)) return 0;
    $lock = @fopen("$dir/drafts.lock", 'c');
    if ($lock === false) return -1;
    try {
        flock($lock, LOCK_EX);
        $raw = @file_get_contents($file);
        if ($raw === false) return -1;  // a read error is not an empty file
        $s = trim($raw) === '' ? [] : json_decode($raw, true);
        if (!is_array($s)) return -1;  // never overwrite what cannot be read
        $items = is_array($s['items'] ?? null) ? $s['items'] : [];
        $out = [];
        $changed = 0;
        foreach ($items as $id => $d) {
            if (!is_array($d) || time() - (int)($d['updated'] ?? 0) > 14 * 86400) { $changed++; continue; }  // old ones leave entirely
            $state = (string)($d['state'] ?? '');
            $new = ['id' => (string)($d['id'] ?? $id), 'env' => (string)($d['env'] ?? ''),
                'state' => in_array($state, ['draft', 'queued'], true) ? 'discarded' : ($state === 'sending' ? 'unknown' : $state),
                'updated' => (int)($d['updated'] ?? 0)];
            if ($new !== $d) $changed++;
            $out[$id] = $new;
        }
        if ($changed === 0) return 0;
        $json = json_encode(['items' => $out], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        $writer = $GLOBALS['co_wa_draft_writer'] ?? 'co_wa_draft_write';  // tests may break the write
        return $writer($file, $json) ? $changed : -1;
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

/** Rows of an older drafts.json the person could still send (draft, queued; younger than 14 days; `sending` was already
 * handed to the PC and only turns unknown), by id; null
 * when the file cannot be read (a read error is never an empty file). */
function co_wa_drafts_open(string $dir): ?array
{
    $file = "$dir/drafts.json";
    if (!is_file($file)) return [];
    $raw = @file_get_contents($file);
    if ($raw === false) return null;
    $s = trim($raw) === '' ? [] : json_decode($raw, true);
    if (!is_array($s)) return null;
    $out = [];
    foreach ((is_array($s['items'] ?? null) ? $s['items'] : []) as $id => $d) {
        if (is_array($d) && time() - (int)($d['updated'] ?? 0) <= 14 * 86400
            && in_array((string)($d['state'] ?? ''), ['draft', 'queued'], true)
            && ((string)($d['text'] ?? '') !== '' || (string)($d['to'] ?? '') !== '')) $out[(string)($d['id'] ?? $id)] = $d;
    }
    return $out;
}

/** How many of them were not migrated to the keeper ($migrated: ids the keeper confirmed); -1 unreadable. */
function co_wa_drafts_pending(string $dir, array $migrated = []): int
{
    $open = co_wa_drafts_open($dir);
    return $open === null ? -1 : count(array_diff(array_keys($open), $migrated));
}

/** Host op of the rollout: the open drafts (draft, queued) with their message for the keeper at home. `sending` ones were
 * already handed to the PC and are not moved (they turn unknown at the scrub). -> {items} or {error}. */
function co_wa_drafts_export(string $dir): array
{
    $open = co_wa_drafts_open($dir);
    if ($open === null) return ['error' => 'unreadable'];
    $items = [];
    foreach ($open as $id => $d) {
        if (!in_array((string)$d['state'], ['draft', 'queued'], true)) continue;
        $items[] = ['id' => (string)$id, 'env' => (string)($d['env'] ?? ''), 'to' => (string)($d['to'] ?? ''),
            'text' => (string)($d['text'] ?? ''), 'purpose' => (string)($d['purpose'] ?? ''), 'state' => (string)$d['state'],
            'rev' => (int)($d['rev'] ?? 1), 'created' => (int)($d['created'] ?? 0)];
    }
    return ['items' => $items];
}

/**
 * Did this job's chat read text flagged by read-guard (an event of any job of the chat)? The purpose of a draft becomes a
 * standing note of the owner for the replies, so a chat that met an injection may not file one.
 * 0.7.0: NOT wired any more - wa_draft_create is sealed to the keeper at home and the site cannot look into it; the check
 * waits for a core hook of relay actions (README TODO 1). Kept with its database test (co-agent/tests/whatsapp-draft-test.php).
 */
function co_wa_job_tainted(array $c): bool
{
    if (isset($c['jobTainted'])) return (bool)$c['jobTainted'];  // tests
    $db = $c['db'] ?? null;
    if (!$db instanceof mysqli || !isset($c['jobId'])) return false;
    $job = co_wa_one($db, 'SELECT chat_id FROM jobs WHERE job_id = ?', [(string)$c['jobId']]);
    if ($job === null) return false;
    // as the abstract of a chat in objstore-lib.php: a read-guard event of a job of the chat, or an action held as tainted
    // (job events are cleaned after 14 days, the held action stays)
    $chat = (string)$job['chat_id'];
    return co_wa_one($db, 'SELECT 1 AS t FROM action_requests WHERE chat_id = ? AND tainted = 1 LIMIT 1', [$chat]) !== null
        || co_wa_one($db, "SELECT 1 AS t FROM job_events e JOIN jobs j ON j.job_id = e.job_id WHERE j.chat_id = ? AND e.data LIKE '%\"read\\_guard\"%' LIMIT 1", [$chat]) !== null;
}
