<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
declare(strict_types=1);

/** Durable, first-write-wins rejection receipts. No message text, names or paths.
 * Kept separately from evidence: replay/upsert and stale=0 cannot revive a rejection.
 * A candidate with no remaining visible evidence disappears by the normal visibility rule.
 * CLI maintenance only; not exposed as a job/relay or page action.
 */
function co_catalog_rejected_ids(mysqli $db, string $env): array
{
    $out = [];
    foreach (co_catalog_q($db, "SELECT name FROM kv WHERE scope = ? AND name LIKE 'catalog-reject/%'", ['env/' . $env]) as $r) {
        $out[substr((string)$r['name'], strlen('catalog-reject/'))] = true;
    }
    return $out;
}

/** Caller holds co_obj_write; retained evidence and candidate rows are never deleted here. */
function co_catalog_reject_record(mysqli $db, string $env, string $id, string $by, string $reason): array
{
    $old = co_catalog_q($db, "SELECT data FROM kv WHERE scope = ? AND name = ?", ['env/' . $env, 'catalog-reject/' . $id])[0] ?? null;
    if ($old !== null) return ['id' => $id, 'state' => 'rejected', 'changed' => false];
    $row = co_catalog_q($db, 'SELECT candidate_id, event_id, rev FROM catalog_evidence WHERE env = ? AND ev_id = ? FOR UPDATE', [$env, $id])[0] ?? null;
    if ($row === null) return ['id' => $id, 'state' => 'not_found', 'changed' => false];
    co_catalog_kv_put($db, $env, 'catalog-reject/' . $id, [
        'state' => 'rejected', 'evidence' => $id, 'candidate' => (int)$row['candidate_id'],
        'event' => $row['event_id'], 'rev' => $row['rev'], 'by' => $by, 'reason' => $reason, 'at' => gmdate('c')]);
    return ['id' => $id, 'state' => 'rejected', 'changed' => true];
}

/** Match historical display quotes without changing extraction or name validation. */
function co_catalog_quote_found(string $text, string $quote): bool
{
    require_once __DIR__ . '/catalog-sanitize-v1.php';
    $quote = co_catalog_norm($quote);
    if ($quote === '') return false;
    $segments = explode('…', $quote);
    // Windows paths reached the model with '/' separators after masking (G:\My Drive\...\x.md -> .../x.md).
    foreach ([$text, co_catalog_sanitize($text), co_catalog_sanitize_v1($text), strtr($text, '\\', '/')] as $form) {
        $form = co_catalog_norm($form);
        if (str_contains($form, $quote)) return true;
        if (count($segments) < 2) continue;
        $offset = 0; $found = true; $literal = false;
        foreach ($segments as $segment) {
            if ($segment === '') continue;
            $literal = $literal || trim($segment) !== '';
            $at = strpos($form, $segment, $offset);
            if ($at === false) { $found = false; break; }
            $offset = $at + strlen($segment);
        }
        if ($found && $literal) return true;
    }
    return false;
}

/** Same quote/name/secret checks as the acceptance audit; code evidence must also
 * be reproduced by today's extractor at its original position, kind and key.
 * Model proposals are not reclassified as code or sent to a model for this audit.
 */
function co_catalog_audit_evidence(array $r, string $raw, string $env): array
{
    $text = co_catalog_nfc($raw);
    $quote = co_catalog_norm((string)$r['quote']);
    $issues = [];
    if (!co_catalog_quote_found($text, $quote)) $issues[] = 'quote_mismatch';
    if (!str_contains($quote, co_catalog_norm((string)$r['name']))) $issues[] = 'name_mismatch';
    if (co_catalog_secret((string)$r['quote']) !== null || co_catalog_secret((string)$r['name']) !== null) $issues[] = 'secret';
    if ($r['source'] === 'code') {
        $found = false;
        // Use the production fragment grid and overlap, not a truncated quote as input.
        $off = intdiv((int)$r['pos'], CO_CATALOG_FRAG) * CO_CATALOG_FRAG;
        $end = min(mb_strlen($text), CO_CATALOG_EVENT_MAX, $off + CO_CATALOG_FRAG);
        $from = max(0, $off - 1);
        $win = mb_substr($text, $from, $end - $from + CO_CATALOG_OVERLAP);
        foreach (co_catalog_extract($win, $from, $end - $from, $env, $off - $from)['cands'] as $c) {
            if ($c['kind'] === $r['kind'] && $c['key'] === $r['norm_key'] && (int)$c['pos'] === (int)$r['pos']) { $found = true; break; }
        }
        if (!$found) $issues[] = 'extractor_missing';
    }
    return $issues;
}

/** Maintenance under the same advisory lock as cron, and the common object writer
 * lock/transaction. Dry runs use the same path but write nothing. Reaudit skips
 * inaccessible, hidden, stale or edited evidence; these are not extractor failures.
 * Pagination uses evidence IDs so applying a page cannot move the next page.
 */
function co_catalog_maintenance(mysqli $db, string $env, array $in): array
{
    $mode = $in['mode'] ?? 'reaudit';
    $apply = $in['apply'] ?? false;
    $by = $in['by'] ?? '';
    $reason = $in['reason'] ?? '';
    $id = $in['id'] ?? '';
    $after = $in['after'] ?? '';
    $limit = $in['limit'] ?? 200;
    if (!preg_match('/^[a-z0-9-]{1,40}$/', $env) || !in_array($mode, ['reject', 'reaudit'], true) || !is_bool($apply)
        || !is_int($limit) || $limit < 1 || $limit > 1000
        || !is_string($after) || ($after !== '' && !preg_match('/^[a-f0-9]{64}$/', $after))
        || !is_string($id) || ($mode === 'reject' && !preg_match('/^[a-f0-9]{64}$/', $id))
        || ($apply && (!is_string($by) || !preg_match('/^[A-Za-z0-9._:@-]{1,80}$/', $by)
            || !is_string($reason) || !preg_match('/^[a-z0-9._:-]{1,120}$/', $reason)))) return ['ok' => false, 'error' => 'bad_request'];
    $lock = "CONCAT(DATABASE(), '.co-catalog-" . $env . "')";
    if ((int)($db->query("SELECT GET_LOCK($lock, 3)")->fetch_row()[0] ?? 0) !== 1) return ['ok' => false, 'error' => 'busy'];
    try {
        return co_obj_write($db, static function () use ($db, $env, $mode, $apply, $by, $reason, $id, $after, $limit): array {
            $out = ['ok' => true, 'dry_run' => !$apply, 'scanned' => 0, 'checked' => 0, 'skipped' => 0, 'issues' => [], 'changed' => 0, 'next' => null];
            if ($mode === 'reject') {
                $row = co_catalog_q($db, 'SELECT ev_id FROM catalog_evidence WHERE env = ? AND ev_id = ?', [$env, $id]);
                if (!$row) return ['ok' => false, 'error' => 'not_found'];
                $result = $apply ? co_catalog_reject_record($db, $env, $id, $by, $reason)
                    : ['id' => $id, 'state' => isset(co_catalog_rejected_ids($db, $env)[$id]) ? 'rejected' : 'would_reject', 'changed' => false];
                $out['issues'][] = $result;
                $out['changed'] = (int)$result['changed'];
                return $out;
            }
            $rows = co_catalog_q($db, 'SELECT ev.ev_id, ev.candidate_id FROM catalog_evidence ev WHERE ev.env = ? AND ev.ev_id > ? ORDER BY ev.ev_id LIMIT ' . ($limit + 1), [$env, $after]);
            $more = count($rows) > $limit;
            $rows = array_slice($rows, 0, $limit);
            if (!$rows) return $out;
            $out['scanned'] = count($rows);
            if ($more) $out['next'] = end($rows)['ev_id'];
            $wanted = array_fill_keys(array_column($rows, 'ev_id'), true);
            $ids = array_unique(array_map('intval', array_column($rows, 'candidate_id')));
            $visible = co_catalog_visible($db, ['myEnv' => $env], co_catalog_evidence_rows($db, $env, $ids, array_keys($wanted)));
            $cands = [];
            foreach (co_catalog_q($db, 'SELECT id, kind, norm_key FROM catalog_candidates WHERE env = ? AND id IN (' . implode(',', $ids) . ')', [$env]) as $c) $cands[$c['id']] = $c;
            foreach ($visible as $r) {
                if (!isset($wanted[$r['ev_id']])) continue;
                $raw = (string)(co_catalog_q($db, 'SELECT text FROM events WHERE event_id = ? FOR UPDATE', [$r['event_id']])[0]['text'] ?? '');
                if (co_catalog_rev(co_catalog_nfc($raw)) !== $r['rev']) continue;
                $out['checked']++;
                $issues = co_catalog_audit_evidence($r + $cands[$r['candidate_id']], $raw, $env);
                if (!$issues) continue;
                $result = ['id' => $r['ev_id'], 'issues' => $issues, 'state' => 'would_reject', 'changed' => false];
                if ($apply) $result = co_catalog_reject_record($db, $env, $r['ev_id'], $by, $reason) + $result;
                $out['issues'][] = $result;
                $out['changed'] += (int)$result['changed'];
            }
            $out['skipped'] = $out['scanned'] - $out['checked'];
            return $out;
        });
    } finally {
        $db->query("SELECT RELEASE_LOCK($lock)");
    }
}
