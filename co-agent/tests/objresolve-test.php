<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// obj_resolve (objstore-lib.php co_obj_keeper, Freedom F16a-3, SPEC §3.4a п. 4.3) against a throwaway MariaDB (never
// production): the keeper of an address by env and module only - co here, the home server for modules that declare a
// keeper (provides.objects.keeper), nobody for unknown/off modules and other installations; never a lookup of the object.
// Driver: python tests/actions-test.py --test objresolve-test.php
declare(strict_types=1);
require __DIR__ . '/../web/agent/db-lib.php';
require __DIR__ . '/../web/agent/share-lib.php';
require __DIR__ . '/../web/agent/objstore-lib.php';

$db = co_db();
$fail = 0;
$ok = static function (string $name, bool $cond) use (&$fail): void {
    if (!$cond) $fail++;
    echo ($cond ? 'ok   ' : 'FAIL ') . $name . "\n";
};
$raises = static function (callable $f, string $cls): bool {
    try { $f(); return false; } catch (Throwable $e) { return $e instanceof $cls; }
};
$mod = static function (string $id, int $enabled, array $man) use ($db): void {
    $st = $db->prepare("INSERT INTO modules (id, version, enabled, standard, manifest_json, files_json, installed_utc, updated_utc)
        VALUES (?, '1.0.0', ?, 1, ?, '{}', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))");
    $json = json_encode(['id' => $id] + $man);
    $st->bind_param('sis', $id, $enabled, $json);
    $st->execute();
};
$home = ['requires' => ['modules' => ['carrier']], 'provides' => ['objects' => ['keeper' => 'carrier']]];
$mod('carrier', 1, []);
$mod('loose', 1, ['requires' => ['modules' => []], 'provides' => ['objects' => ['keeper' => 'carrier']]]); // keeper not required
$mod('concierge-mail', 1, $home + ['personal' => ['default' => 'auto']]);
$mod('home-relay', 1, []);
$calendar = json_decode(file_get_contents(__DIR__ . '/../modules/calendar/module.json'), true, 512, JSON_THROW_ON_ERROR);
$calendar['envs'] = ['owner'];
$mod('calendar', 1, $calendar);
$mod('geo', 1, []);                          // a module of the server only
$mod('photos', 0, $home);                    // switched off

$owner = ['myEnv' => 'owner', 'admin' => true];
$sam = ['myEnv' => 'sam', 'admin' => false];
$k = static fn(array $acc, string $addr): array => co_obj_keeper($db, $acc, $addr);

$r = $k($owner, 'aiwb://owner/co/chat/CHAT-NOPE');
$ok('co address: this database, even a chat that never existed', $r['keeper'] === 'co' && $r['reach'] === true && $r['env'] === 'owner');
$mail = 'aiwb://owner/concierge-mail/thread/0123456789ab.18c4f00aa';
$r = $k($owner, $mail);
$ok('mail of my environment: home via its carrier, reachable', $r['keeper'] === 'home' && $r['reach'] === true && $r['module'] === 'concierge-mail' && $r['via'] === 'carrier');
$r = $k($sam, $mail);
$ok('mail of another environment: home, not reachable from here', $r['keeper'] === 'home' && $r['reach'] === false);
$ok('same answer for any thread id (no lookup)', $k($sam, 'aiwb://owner/concierge-mail/thread/x.y') == ['addr' => 'aiwb://owner/concierge-mail/thread/x.y'] + $r);
$types = co_obj_types($db, true);
$ok('calendar public kind is namespaced', isset($types['kinds']['calendar.event']));
$ok('calendar real manifest declares event kind', $calendar['provides']['objects']['kinds'][0]['kind'] === 'event');
$ok('calendar real manifest routes via home-relay', $k($owner, 'aiwb://owner/calendar/event/e1')['via'] === 'home-relay');
$ok('calendar for one env only', $k($owner, 'aiwb://owner/calendar/event/e1')['keeper'] === 'home'
    && $k($sam, 'aiwb://sam/calendar/event/e1')['keeper'] === null);
$ok('server-only, switched off and unknown modules: nobody', $k($owner, 'aiwb://owner/geo/x/1')['keeper'] === null
    && $k($owner, 'aiwb://owner/photos/p/1')['keeper'] === null
    && $k($owner, 'aiwb://owner/loose/x/1')['keeper'] === null && $k($owner, 'aiwb://owner/nope/x/1')['keeper'] === null);
$ok('another installation: nobody', $k($owner, 'aiwb://owner@other.example.org/concierge-mail/thread/a.b')['keeper'] === null);
$ok('normalized address in the answer', $k($owner, 'aiwb://owner/concierge-mail/thread/a%2db')['addr'] === 'aiwb://owner/concierge-mail/thread/a-b');
$ok('bad address: 400', $raises(fn() => $k($owner, 'https://example.org/x'), InvalidArgumentException::class));

// the person switched the module off for themselves: still its keeper, not reachable
$db->query("INSERT INTO module_people (module_id, env, mode, set_by, updated_utc) VALUES ('concierge-mail', 'owner', 'off', 'owner', UTC_TIMESTAMP(3))");
$r = $k($owner, $mail);
$ok('module off for the person: keeper known, no reach', $r['keeper'] === 'home' && $r['reach'] === false);
// the carrier switched off: nobody
$db->query("UPDATE modules SET enabled = 0 WHERE id = 'carrier'");
co_modules($db, true);
$ok('carrier off: nobody', $k($owner, $mail)['keeper'] === null);

echo $fail ? "FAILED: $fail\n" : "all ok\n";
exit($fail ? 1 : 0);
