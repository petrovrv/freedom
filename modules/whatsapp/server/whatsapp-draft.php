<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// Drafts of WhatsApp messages of the owner's agent account (module whatsapp 0.6.0, message card `whatsapp/draft`).
//   agent   wa_draft_create {to, text, purpose}  (app action, outward:false: it only keeps a draft) -> {id, card}
//   page    wa_draft_get / wa_draft_save / wa_draft_send / wa_draft_cancel / wa_draft_discard  (the person's clicks)
//   host    wa_outbox / wa_outbox_done  (home PC, schedule service `outbox`: takes what is due and sends it through the
//           library tool whatsapp-agent, the account's own CLI; never the owner's personal WhatsApp)
// A message leaves only after the person's Send click (wa_draft_send is no agent action and refuses actor "agent"), CO_WA_UNDO_S
// seconds later; Cancel in between puts it back to a draft. An unclear result stays `unknown` and is never retried.
// State: stateDir/drafts.json (+ drafts.lock; atomic replacement) {items: {id: {id, env, to, text, purpose, state, rev, created, updated, sendAfter, sentAt, error}}}.
declare(strict_types=1);

const CO_WA_UNDO_S = 10;            // visible delay with Cancel after the person's click
const CO_WA_DRAFT_KEEP = 100;       // drafts kept per environment
const CO_WA_DRAFT_OPEN_MAX = 20;    // open (draft/queued) drafts per environment
const CO_WA_DRAFT_TTL_S = 14 * 86400;
const CO_WA_CLAIM_STALE_S = 600;    // `sending` without an answer from the PC for this long becomes `unknown`
const CO_WA_TO_MAX = 120;
const CO_WA_QUEUE_STALE_S = 900;    // queued and not taken by the home PC this long after its delay: failed, never sent late

/** A draft reaches its final state: the person's text and the purpose are not kept any longer. */
function co_wa_draft_finish(array &$d, string $state, string $error = ''): void
{
    $d['state'] = $state;
    $d['text'] = '';
    $d['purpose'] = '';
    if ($error !== '') $d['error'] = $error;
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
 * Runs $fn(&$items) on stateDir/drafts.json: under its own lock file (drafts.lock), read without touching the file, written
 * back only when something changed and then atomically. A failed write or an unreadable file is an error for the caller
 * (InvalidArgumentException 'storage_failed'); $fn's result is returned only after its change is on disk, so a draft is
 * handed to the PC (wa_outbox) only after its `sending` claim was stored.
 */
function co_wa_draft_state(string $dir, callable $fn): mixed
{
    if (!is_dir($dir)) @mkdir($dir, 0700, true);
    $lock = @fopen("$dir/drafts.lock", 'c');
    if ($lock === false) throw new InvalidArgumentException('storage_failed');
    try {
        flock($lock, LOCK_EX);
        $file = "$dir/drafts.json";
        $raw = is_file($file) ? file_get_contents($file) : '';
        if ($raw === false) throw new InvalidArgumentException('storage_failed');
        $s = trim($raw) === '' ? [] : json_decode($raw, true);
        if (!is_array($s)) throw new InvalidArgumentException('storage_failed');  // never overwrite what cannot be read
        $items = is_array($s['items'] ?? null) ? $s['items'] : [];
        $before = json_encode($items, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        $now = time();
        foreach ($items as $id => &$d) {
            if (($d['state'] ?? '') === 'sending' && $now - (int)($d['claimed'] ?? 0) > CO_WA_CLAIM_STALE_S) {
                co_wa_draft_finish($d, 'unknown', 'no answer from the home PC');
            }
            if (($d['state'] ?? '') === 'queued' && $now - (int)$d['sendAfter'] > CO_WA_QUEUE_STALE_S) {
                co_wa_draft_finish($d, 'failed', 'service_offline');
            }
        }
        unset($d);
        $r = $fn($items);
        $items = array_filter($items, static fn($d) => $now - (int)($d['updated'] ?? 0) <= CO_WA_DRAFT_TTL_S);
        $byEnv = [];
        foreach (array_reverse($items, true) as $id => $d) {
            $byEnv[$d['env']] = ($byEnv[$d['env']] ?? 0) + 1;
            if ($byEnv[$d['env']] > CO_WA_DRAFT_KEEP) unset($items[$id]);
        }
        $after = json_encode($items, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        if ($after !== $before) {
            $writer = $GLOBALS['co_wa_draft_writer'] ?? 'co_wa_draft_write';  // tests may break the write
            if (!$writer($file, json_encode(['items' => $items], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE))) {
                throw new InvalidArgumentException('storage_failed');
            }
        }
        return $r;
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

function co_wa_draft_id_ok(mixed $id): bool
{
    return is_string($id) && preg_match('/^[A-Za-z0-9]{12,32}$/', $id) === 1;
}

/** The person of a draft call: the owner's environment only (the account is the owner's agent). */
function co_wa_draft_env(array $c): string
{
    $env = (string)($c['myEnv'] ?? '');
    if (!co_db_id_ok($env) || empty($c['owner'])) throw new InvalidArgumentException('owner_only');
    return $env;
}

/** What the page and the agent see of a draft. */
function co_wa_draft_view(array $d): array
{
    $left = $d['state'] === 'queued' ? max(0, (int)$d['sendAfter'] - time()) : 0;
    return ['id' => $d['id'], 'to' => $d['to'], 'text' => $d['text'], 'purpose' => $d['purpose'], 'state' => $d['state'],
        'rev' => $d['rev'], 'undo' => $left, 'created' => $d['created'], 'updated' => $d['updated'], 'sentAt' => $d['sentAt'] ?? 0,
        'reason' => $d['error'] ?? '', 'sentTo' => $d['sentTo'] ?? ''];
}

function co_wa_draft_fields(array $in): array
{
    $to = co_wa_line($in['to'] ?? null, CO_WA_TO_MAX);
    $text = co_wa_text($in['text'] ?? null, CO_WA_TEXT_MAX);
    if ($to === '') throw new InvalidArgumentException('no_recipient');
    if ($text === '') throw new InvalidArgumentException('empty_text');
    return [$to, $text, co_wa_line($in['purpose'] ?? null, 300)];
}

/**
 * Did this job's chat read text flagged by read-guard (an event of any job of the chat)? The purpose of a draft becomes a
 * standing note of the owner for the replies, so a chat that met an injection may not file one.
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

function co_wa_draft_create(array $c, array $in): array
{
    $env = co_wa_draft_env($c);
    if (co_wa_job_tainted($c)) throw new InvalidArgumentException('tainted_chat');
    [$to, $text, $purpose] = co_wa_draft_fields($in);
    return co_wa_draft_state((string)$c['stateDir'], static function (array &$items) use ($env, $to, $text, $purpose): array {
        $open = count(array_filter($items, static fn($d) => $d['env'] === $env && in_array($d['state'], ['draft', 'queued'], true)));
        if ($open >= CO_WA_DRAFT_OPEN_MAX) throw new InvalidArgumentException('too_many_drafts');
        $id = 'D' . co_wa_rand(15);
        $now = time();
        $items[$id] = ['id' => $id, 'env' => $env, 'to' => $to, 'text' => $text, 'purpose' => $purpose, 'state' => 'draft',
            'rev' => 1, 'created' => $now, 'updated' => $now, 'sendAfter' => 0];
        return ['id' => $id, 'state' => 'draft', 'card' => "[[card whatsapp/draft id=$id]]",
            'note' => 'A draft only: the owner edits it in the card and sends it with their own click (10 s to cancel).'];
    });
}

/** Common frame of a page call on one draft of the person: finds it, checks rev when given, runs $fn(&$draft). */
function co_wa_draft_edit(array $c, array $in, callable $fn, bool $touch = true): array
{
    $env = co_wa_draft_env($c);
    if (!co_wa_draft_id_ok($in['id'] ?? null)) throw new InvalidArgumentException('bad_id');
    return co_wa_draft_state((string)$c['stateDir'], static function (array &$items) use ($env, $in, $fn, $touch): array {
        $d = &$items[$in['id']];
        if (!isset($d) || $d['env'] !== $env) { unset($items[$in['id']]); throw new InvalidArgumentException('not_found'); }
        if (isset($in['rev']) && (int)$in['rev'] !== $d['rev']) throw new InvalidArgumentException('conflict');
        $fn($d);
        if ($touch) $d['updated'] = time();
        return co_wa_draft_view($d);
    });
}

function co_wa_draft_get(array $c, array $in): array
{
    return co_wa_draft_edit($c, $in, static function (array &$d): void {}, false);  // a read: nothing is written
}

function co_wa_draft_save(array $c, array $in): array
{
    [$to, $text, $purpose] = co_wa_draft_fields($in);
    return co_wa_draft_edit($c, $in, static function (array &$d) use ($to, $text, $purpose): void {
        if ($d['state'] !== 'draft') throw new InvalidArgumentException('not_a_draft');
        if ([$to, $text, $purpose] !== [$d['to'], $d['text'], $d['purpose']]) $d['rev']++;
        [$d['to'], $d['text'], $d['purpose']] = [$to, $text, $purpose];
    });
}

/** The person's Send click: queues the draft for CO_WA_UNDO_S seconds (Cancel until then). Never from an agent. */
function co_wa_draft_send(array $c, array $in): array
{
    if (($c['actor'] ?? '') === 'agent' || isset($c['jobId'])) throw new InvalidArgumentException('person_only');
    if (!isset($in['rev'])) throw new InvalidArgumentException('conflict');
    return co_wa_draft_edit($c, $in, static function (array &$d): void {
        if ($d['state'] !== 'draft') throw new InvalidArgumentException('not_a_draft');
        $d['state'] = 'queued';
        $d['sendAfter'] = time() + CO_WA_UNDO_S;
        unset($d['error']);
    });
}

function co_wa_draft_cancel(array $c, array $in): array
{
    return co_wa_draft_edit($c, $in, static function (array &$d): void {
        if ($d['state'] !== 'queued') throw new InvalidArgumentException('not_queued');
        if (time() >= (int)$d['sendAfter']) throw new InvalidArgumentException('too_late');
        $d['state'] = 'draft';
        $d['sendAfter'] = 0;
    });
}

function co_wa_draft_discard(array $c, array $in): array
{
    return co_wa_draft_edit($c, $in, static function (array &$d): void {
        if ($d['state'] !== 'draft') throw new InvalidArgumentException('not_a_draft');
        co_wa_draft_finish($d, 'discarded');
    });
}

/**
 * Host op wa_outbox (the home PC, every minute): claims drafts whose delay is over (queued -> sending) and hands them out,
 * at most 5. A draft is handed out once: what the PC does not report back turns `unknown` after CO_WA_CLAIM_STALE_S.
 * -> {items [{id, env, to, text, purpose}]}
 */
function co_wa_outbox(array $c, array $in): array
{
    return co_wa_draft_state((string)$c['stateDir'], static function (array &$items): array {
        $now = time();
        $out = [];
        foreach ($items as $id => &$d) {
            if (count($out) >= 5) break;
            if ($d['state'] !== 'queued' || $now < (int)$d['sendAfter']) continue;
            $d['state'] = 'sending';
            $d['claimed'] = $now;
            $d['updated'] = $now;
            $out[] = ['id' => $id, 'env' => $d['env'], 'to' => $d['to'], 'text' => $d['text'], 'purpose' => $d['purpose']];
        }
        unset($d);
        return ['items' => $out];
    });
}

/** Host op wa_outbox_done {id, result: sent|failed|unknown, error?}: the PC's report on a draft it claimed. */
function co_wa_outbox_done(array $c, array $in): array
{
    if (!co_wa_draft_id_ok($in['id'] ?? null)) throw new InvalidArgumentException('bad_id');
    $result = (string)($in['result'] ?? '');
    if (!in_array($result, ['sent', 'failed', 'unknown', 'not_sent'], true)) throw new InvalidArgumentException('bad_result');
    $error = co_wa_line($in['error'] ?? null, 200);
    $to = co_wa_line($in['to'] ?? null, CO_WA_TO_MAX);
    return co_wa_draft_state((string)$c['stateDir'], static function (array &$items) use ($in, $result, $error, $to): array {
        $d = &$items[$in['id']];
        if (!isset($d) || !in_array($d['state'], ['sending', 'unknown'], true)) { unset($items[$in['id']]); throw new InvalidArgumentException('not_sending'); }
        if ($result === 'not_sent') {
            // nothing was handed to WhatsApp: the draft is the owner's again, text and purpose kept, the reason shown
            $d['state'] = 'draft';
            $d['sendAfter'] = 0;
            $d['error'] = $error !== '' ? $error : 'not sent';
            unset($d['claimed']);
            $d['updated'] = time();
            return ['ok' => true];
        }
        co_wa_draft_finish($d, $result, $error);
        $d['updated'] = time();
        if ($result === 'sent') { $d['sentAt'] = time(); if ($to !== '') $d['sentTo'] = $to; }
        return ['ok' => true];
    });
}
