<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// F16c.4. UTC clocks are injectable; reads never reset the event clock.
declare(strict_types=1);

function co_decay_values(array $l, ?int $now = null): array
{
    $now ??= time();
    $p = max(0.0, min(1.0, (float)($l['p0'] ?? $l['w'] ?? 0.55)));
    $s = max(7.0, min(365.0, (float)($l['stability'] ?? ($p >= .8 ? 14 : 7))));
    $at = strtotime(($l['last_event_at'] ?? $l['w_utc'] ?? $l['at_utc'] ?? gmdate('Y-m-d H:i:s', $now)) . ' UTC');
    $r = pow(1 + 19 / 81 * max(0, $now - $at) / 86400 / $s, -.5);
    $w = match ($l['state']) { 'confirmed' => 1.0, 'rejected' => 0.0, default => $p * $r };
    return ['p0' => $p, 'S' => $s, 'R' => $r, 'w' => $w];
}

function co_decay_hidden(array $l, ?int $now = null): bool
{
    return $l['state'] === 'proposed' && (co_decay_values($l, $now)['w'] < .3 || !empty($l['budget_hidden']));
}

/** A catalogued message is independent evidence for existing chat -> target proposals.
 * Same message edits share one identity. Initial evidence predating the proposal is registered, not rewarded.
 * This helper is called inside the catalog transaction, after its privacy/visibility gates.
 */
function co_decay_mention_pair(mysqli $db, string $env, string $chat, string $target, string $message, ?int $now = null, ?string $rule = null): void
{
    $now ??= time();
    if (!preg_match('~/chat/([^/]+)/msg/([0-9]+)$~',$message,$m)) return;
    $ev=co_obj_q($db,'SELECT created_utc FROM events WHERE chat_id=? AND seq=?',[$m[1],(int)$m[2]]);
    if(count($ev)!==1 || !$ev[0]['created_utc']) return;
    $created=$ev[0]['created_utc'];
    $pairs = co_obj_q($db,'SELECT * FROM links WHERE env=? AND ((from_hash=? AND to_hash=?) OR (from_hash=? AND to_hash=?)) FOR UPDATE',
        [$env,hash('sha256',$chat),hash('sha256',$target),hash('sha256',$target),hash('sha256',$chat)]);
    // Catalog links start at messages. A later independent message in the same chat
    // supports earlier message/target links without treating an edit as new evidence.
    if ($rule === 'catalog.explicit.v1' && preg_match('~^(.+/chat/[^/]+)/msg/[0-9]+$~',$chat,$source)) {
        $prefix = co_obj_like($source[1]) . '/msg/%';
        $pairs = array_merge($pairs,co_obj_q($db,"SELECT * FROM links WHERE env=? AND rule=? AND from_addr LIKE ? AND from_hash<>? AND to_hash=? FOR UPDATE",
            [$env,$rule,$prefix,hash('sha256',$chat),hash('sha256',$target)]));
    }
    foreach ($pairs as $l) {
        // A person's rejection is final for this rule, even with later evidence.
        if ($l['state']==='rejected') continue;
        if ($l['from_addr']===$message || $l['to_addr']===$message) continue;
        // Only a decay tombstone may return; ordinary deletions stay deleted.
        if ((int)$l['deleted'] && empty($l['decay_deleted'])) continue;
        $key=hash('sha256',$message);
        if ($created <= $l['at_utc']) {
            co_obj_q($db,'INSERT IGNORE INTO link_evidence(link_id,evidence,at_utc) VALUES (?,?,?)',[$l['id'],$key,$created]);
            continue;
        }
        if ((int)$l['deleted'] && $created<=($l['updated_utc'] ?? $l['at_utc'])) continue;
        if (co_obj_q($db,'SELECT 1 FROM link_evidence WHERE link_id=? AND evidence=?',[$l['id'],$key])) continue;
        if ((int)$l['deleted']) {
            if (!$rule || $l['rule'] !== $rule || !in_array($l['by_who'],['catalog','secretary'],true)) continue;
            co_obj_q($db,"UPDATE links SET state='proposed',deleted=0,decay_deleted=0,hidden_since=NULL,budget_hidden=0,
                rev=rev+1,change_seq=?,updated_utc=? WHERE id=?",[co_obj_next_seq($db),gmdate('Y-m-d H:i:s',$now),$l['id']]);
        }
        // Evidence clocks follow the message, not a later catalog replay.
        co_decay_event($db,$l['id'],'co_mention',$message,strtotime($created.' UTC'));
    }
}

/** Caller holds the links writer lock/transaction. Evidence is a stable message identity, NOT a text revision. */
function co_decay_event(mysqli $db, string $id, string $kind, ?string $evidence = null, ?int $now = null): bool
{
    if (!in_array($kind, ['human_follow', 'co_mention'], true)) return false;
    $now ??= time();
    $l = co_obj_q($db, 'SELECT * FROM links WHERE id = ? FOR UPDATE', [$id])[0] ?? null;
    if (!$l || $l['state'] !== 'proposed' || (int)$l['deleted']) return false;
    $seen = gmdate('Y-m-d H:i:s', $now);
    // A late-processed older message keeps its own evidence time but never moves the link clocks back.
    if (!empty($l['last_event_at'])) $now = max($now, (int)strtotime($l['last_event_at'] . ' UTC'));
    $day = gmdate('Y-m-d', $now);
    $at = gmdate('Y-m-d H:i:s', $now);
    if ($kind === 'co_mention') {
        if (!$evidence) return false;
        $key = hash('sha256', $evidence);
        if (co_obj_q($db, 'SELECT 1 FROM link_evidence WHERE link_id=? AND evidence=?', [$id, $key])) return false;
        co_obj_q($db, 'INSERT INTO link_evidence(link_id,evidence,at_utc) VALUES (?,?,?)', [$id,$key,$seen]);
        co_obj_q($db, 'UPDATE links SET evidence_at=GREATEST(COALESCE(evidence_at,?),?) WHERE id=?', [$seen,$seen,$id]);
    }
    if (co_obj_q($db, 'SELECT 1 FROM link_events WHERE link_id=? AND kind=? AND day=?', [$id,$kind,$day])) return false;
    $v = co_decay_values($l, $now);
    $s = min(365, $v['S'] * (1 + ($kind === 'human_follow' ? 1.5 : .8) * exp(2 * (1 - $v['R']))));
    co_obj_q($db, 'INSERT INTO link_events(link_id,kind,day,at_utc,weight_before) VALUES (?,?,?,?,?)', [$id,$kind,$day,$at,$v['w']]);
    co_obj_q($db, 'UPDATE links SET p0=?, stability=?, last_event_at=?, w=?, w_utc=?, hidden_since=NULL, budget_hidden=0,
        human_followed=GREATEST(human_followed,?), human_follow_at=IF(?=1,?,human_follow_at) WHERE id=?',
        [$v['p0'],$s,$at,$v['p0'],$at,(int)($kind==='human_follow'),(int)($kind==='human_follow'),$at,$id]);
    return true;
}

/** Deterministic greedy maximum-weight budget at BOTH ends, separately per environment. */
function co_decay_sweep(array $rows, int $now): array
{
    foreach ($rows as &$l) {
        $v = co_decay_values($l, $now);
        $l['p0'] = $v['p0']; $l['stability'] = $v['S']; $l['w'] = $v['w'];
    }
    unset($l);
    usort($rows, static fn($a,$b) => ($b['w'] <=> $a['w']) ?: strcmp($a['id'],$b['id']));
    $counts = [];
    foreach ($rows as &$l) {
        if ($l['state'] !== 'proposed' || (int)$l['deleted']) continue;
        $a = $l['env'].'/'.$l['from_hash']; $b = $l['env'].'/'.$l['to_hash'];
        $l['budget_hidden'] = (int)($l['w'] >= .3 && (($counts[$a] ?? 0) >= 15 || ($counts[$b] ?? 0) >= 15));
        $hidden = $l['w'] < .3 || $l['budget_hidden'];
        $l['hidden_since'] = $hidden ? ($l['hidden_since'] ?? gmdate('Y-m-d H:i:s', $now)) : null;
        if (!$hidden) { $counts[$a] = ($counts[$a] ?? 0)+1; $counts[$b] = ($counts[$b] ?? 0)+1; }
        if ($hidden && empty($l['human_followed']) && empty($l['legacy_usage_unknown']) && $now - strtotime($l['hidden_since'].' UTC') >= 365*86400) $l['deleted'] = 1;
    }
    unset($l);
    return $rows;
}

/** Explicit user navigation, never card prefetch or job reads. */
function co_obj_link_open(mysqli $db, array $acc, string $addr): array
{
    $r=co_obj_resolve($db,$addr);
    if (co_obj_level($db,$acc,$r)<CO_OBJ_LINKS) throw new CoObjNotFound('not_found');
    co_obj_q($db,'INSERT INTO link_object_opens(env,addr_hash,at_utc) VALUES (?,?,UTC_TIMESTAMP(3))
        ON DUPLICATE KEY UPDATE at_utc=VALUES(at_utc)',[$acc['myEnv'],$r['hash']]);
    return ['ok'=>true];
}

/** A pull-only weekly digest. Delivery is counted once; refreshes return this week's still-pending rows. */
function co_obj_link_review(mysqli $db, array $acc, ?int $now = null): array
{
    $now ??= time();
    $week = gmdate('Y-m-d', $now - ((int)gmdate('N',$now)-1)*86400);
    return co_obj_write($db, static function () use ($db,$acc,$now,$week): array {
        $env = (string)$acc['myEnv'];
        $sent = co_obj_q($db,'SELECT 1 FROM link_review_weeks WHERE env=? AND week=? FOR UPDATE',[$env,$week]);
        $rows = co_obj_q($db,"SELECT l.* FROM links l WHERE env=? AND state='proposed' AND deleted=0
            AND EXISTS (SELECT 1 FROM link_object_opens o WHERE o.env=l.env AND (o.addr_hash=l.from_hash OR o.addr_hash=l.to_hash) AND o.at_utc>=?)
            ORDER BY ABS(COALESCE(p0,.55)-.5), human_followed DESC, id",[$env,gmdate('Y-m-d H:i:s',$now-30*86400)]);
        $out=[];
        foreach ($rows as $l) {
            if ($sent) {
                if (!$l['review_at'] || substr($l['review_at'],0,10)<$week) continue;
            } else {
                if ((int)$l['review_count']>=2) continue;
                if ($l['review_at'] && ($now-strtotime($l['review_at'].' UTC')<30*86400 || !$l['evidence_at'] || $l['evidence_at']<=($l['review_evidence_at'] ?? $l['review_at']))) continue;
            }
            if (co_decay_hidden($l,$now)) continue;
            $v=co_obj_link_visible($db,$acc,$l,true);
            if (!$v || !co_obj_can_write($db,$acc,co_obj_resolve($db,$l['from_addr']))) continue;
            if (!$sent) co_obj_q($db,'UPDATE links SET review_count=review_count+1,review_at=?,review_evidence_at=evidence_at WHERE id=?',[gmdate('Y-m-d H:i:s',$now),$l['id']]);
            $out[]=co_obj_link_view($l)+['mayDecide'=>true,'fromCard'=>$v['from'],'toCard'=>$v['to']];
            if(count($out)>=10) break;
        }
        if (!$sent && $out) co_obj_q($db,'INSERT INTO link_review_weeks(env,week) VALUES (?,?)',[$env,$week]);
        return ['week'=>$week,'links'=>$out];
    });
}
