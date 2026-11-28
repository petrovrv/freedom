<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// objects-lib.php (schema 29, Freedom F16a): object addresses against the shared cases of co-web/src/objAddr.cases.json
// (the TS twin runs the same file), and the schema 29 tables on a throwaway MariaDB (never production).
// Driver: python tests/actions-test.py --test objects-test.php
declare(strict_types=1);
require __DIR__ . '/../web/agent/objects-lib.php';
require __DIR__ . '/../web/agent/members-lib.php';

$fail = 0;
$ok = static function (string $name, bool $cond) use (&$fail): void {
    if (!$cond) $fail++;
    echo ($cond ? 'ok   ' : 'FAIL ') . $name . "\n";
};
$cases = json_decode((string)file_get_contents(__DIR__ . '/../../co-web/src/objAddr.cases.json'), true);
$self = $cases['self'];

foreach ($cases['format'] as $c) {
    $ok('format ' . $c['addr'], co_obj_format($c['parts']) === $c['addr']);
    $ok('formatted is normal ' . $c['addr'], co_obj_normalize($c['addr'], $self) === $c['addr']);
    $ok('round trip ' . $c['addr'], co_obj_parse($c['addr']) == $c['parts']);
}
foreach ($cases['normalize'] as [$in, $out]) {
    try { $got = co_obj_normalize($in, $self); } catch (Throwable $e) { $got = 'threw ' . $e->getMessage(); }
    $ok("normalize $in", $got === $out);
}
foreach ($cases['parse'] as [$in, $out]) $ok("parse $in", co_obj_parse($in, $self) == $out);
foreach ($cases['invalid'] as $bad) {
    $n = 0;
    try { co_obj_parse($bad); } catch (InvalidArgumentException) { $n++; }
    try { co_obj_normalize($bad); } catch (InvalidArgumentException) { $n++; }
    $ok("invalid $bad", $n === 2);
}
$long = 'aiwb://owner/co/chat/' . str_repeat('x', 2100);
$n = 0;
try { co_obj_normalize($long); } catch (InvalidArgumentException) { $n++; }
try { co_obj_format(co_obj_parse($long)); } catch (InvalidArgumentException) { $n++; }
$ok('too long refused', $n === 2);
$ok('message helper', co_obj_msg_addr('owner', 'CHAT-1', 26) === 'aiwb://owner/co/chat/CHAT-1/msg/26');
$ok('hash = sha256 of the normal form', co_obj_hash('AIWB://owner/co/chat/%43HAT-1') === hash('sha256', 'aiwb://owner/co/chat/CHAT-1'));
$ok('env exceptions', co_obj_env_exceptions(['owner', 'Bad_Env', 'sam-2']) === ['Bad_Env']);

// schema 29 on the sandbox database
$db = co_db();
$cols = array_column($db->query('SHOW COLUMNS FROM objects')->fetch_all(MYSQLI_ASSOC), 'Field');
$ok('objects table', in_array('addr_hash', $cols, true) && in_array('change_seq', $cols, true));
$seq1 = (int)$db->query('SELECT NEXTVAL(obj_change_seq)')->fetch_row()[0];
$seq2 = (int)$db->query('SELECT NEXTVAL(obj_change_seq)')->fetch_row()[0];
$ok('change sequence grows', $seq2 === $seq1 + 1);
$h1 = co_obj_hash('aiwb://owner/co/chat/CHAT-1');
$h2 = co_obj_hash('aiwb://owner/co/project/P');
$ins = "INSERT INTO links (id, env, from_hash, from_addr, to_hash, to_addr, type, by_who, at_utc, change_seq, updated_utc)
        VALUES (?, 'owner', ?, 'a', ?, 'b', 'part-of', 'person:owner', UTC_TIMESTAMP(3), NEXTVAL(obj_change_seq), UTC_TIMESTAMP(3))";
$db->prepare($ins)->execute(['lnk_1', $h1, $h2]);
$dup = false;
try { $db->prepare($ins)->execute(['lnk_2', $h1, $h2]); } catch (mysqli_sql_exception) { $dup = true; }
$ok('one link per (from, to, type)', $dup);

// SPEC §3.4a п. 1.3b: a deleted environment is retired, its name never given out again
$throws = static function (callable $f): bool {
    try { $f(); return false; } catch (InvalidArgumentException) { return true; }
};
co_member_put($db, ['env' => 'kim', 'email' => 'kim@example.org', 'name' => 'Ким']);
$ok('retire a member', co_member_delete($db, 'kim') && co_member('kim') === null && !in_array('kim', co_member_envs(), true));
$row = $db->query("SELECT email, retired_utc FROM members WHERE env = 'kim'")->fetch_assoc();
$ok('retired row kept, e-mail freed', $row && $row['email'] === 'retired:kim' && $row['retired_utc'] !== null);
$ok('retired name refused', $throws(fn() => co_member_put($db, ['env' => 'kim', 'email' => 'kim2@example.org', 'name' => 'Ким'])));
$ok('e-mail of a retired member reusable', co_member_put($db, ['env' => 'kim2', 'email' => 'kim@example.org', 'name' => 'Ким'])['env'] === 'kim2');
$ok('retire twice is a no-op', co_member_delete($db, 'kim') === false);

echo $fail ? "FAILED: $fail\n" : "all ok\n";
exit($fail ? 1 : 0);
