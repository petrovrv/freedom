<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// Run only with actions-test.py: configuration and database are disposable.
require __DIR__ . '/../web/agent/db-lib.php';
require __DIR__ . '/../web/agent/objlinks-lib.php';
file_put_contents(co_agent_home() . '/co-agent/config.php', "<?php return ['site_url'=>'https://home.example'];");
$db = co_db();
function check($name, $value) { if (!$value) throw new RuntimeException('FAIL ' . $name); echo 'PASS ' . $name . "\n"; }
$a = 'aiwb://owner/co/chat/CHAT-1';
$b = 'aiwb://peer@OTHER.example/co/chat/CHAT-1@rev2#p3';
check('own configured identity', co_obj_installation() === 'home.example');
check('local normalization', co_obj_normalize(str_replace('owner/', 'owner@HOME.example/', $a)) === $a);
check('export round trip', co_obj_normalize(co_obj_addr_external($a)) === $a);
foreach (['co_obj_get', 'co_obj_about', 'co_obj_search'] as $fn) {
    $r = $fn($db, ['myEnv'=>'owner'], $b);
    check($fn . ' remote', $r['status'] === 'remote' && $r['install'] === 'other.example' && $r['fn'] === '' && $r['level'] === 0 && !isset($r['keepers']));
}
$db->query("INSERT INTO projects (project_id,env,title,data,sha,synced_utc) VALUES ('P','owner','Mine','{}','x',UTC_TIMESTAMP(3))");
$db->query("INSERT INTO chats (chat_id,project_id,title,created_utc,data,sha,synced_utc) VALUES ('CHAT-1','P','Mine',UTC_TIMESTAMP(3),'{}','x',UTC_TIMESTAMP(3))");
$acc = ['myEnv'=>'owner', 'admin'=>false];
$link = co_obj_link_put($db, $acc, ['from'=>str_replace('owner/', 'owner@HOME.example/', $a), 'to'=>$b, 'type'=>'related']);
check('remote link canonical ends', $link['link']['from'] === $a && $link['link']['to'] === strtolower(substr($b,0,strpos($b,'/co/'))) . substr($b,strpos($b,'/co/')));
check('remote link visible to author', co_obj_links($db, $acc, $a)['links'][0]['other']['status'] === 'remote');
check('qualified own obj_get', co_obj_get($db,$acc,str_replace('owner/', 'owner@HOME.example/', $a))['addr'] === $a);
try { co_obj_link_put($db, ['myEnv'=>'other','admin'=>false], ['from'=>$a, 'to'=>$b, 'type'=>'related']); throw new RuntimeException('FAIL unauthorized link'); }
catch (CoObjNotFound $e) { echo "PASS unauthorized local end refused\n"; }
echo "all ok\n";
