<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// Authenticated home worker checks core sources as its own environment only.
declare(strict_types=1);
require __DIR__ . '/../web/agent/db-lib.php';
require __DIR__ . '/../web/agent/share-lib.php';
require __DIR__ . '/../web/agent/objstore-lib.php';
require __DIR__ . '/../modules/home-relay/server/ops.php';
$db=co_db();
$dir=sys_get_temp_dir().'/calendar-source-'.bin2hex(random_bytes(6));
mkdir($dir);
$c=['db'=>$db,'stateDir'=>$dir];
$token=co_relay_worker_token($c,['env'=>'owner'])['token'];
$db->query("INSERT INTO projects (project_id,env,title,data,sha,synced_utc) VALUES
 ('P-own','owner','Test','{}','x',UTC_TIMESTAMP(3)),('P-other','sam','Other','{}','x',UTC_TIMESTAMP(3))");
$chat='CHAT-20261205000000-TEST';
$db->query("INSERT INTO chats (chat_id,project_id,title,created_utc,data,sha,synced_utc) VALUES
 ('$chat','P-own','Test',UTC_TIMESTAMP(3),'{}','x',UTC_TIMESTAMP(3))");
$db->query("INSERT INTO events (event_id,chat_id,seq,type,data,sha,synced_utc) VALUES
 ('source-message','$chat',1,'user_message','{}','x',UTC_TIMESTAMP(3))");
$addr="aiwb://owner/co/chat/$chat";
$check=static function(string $a) use($c,$token):bool {
 [$code,$body]=co_relay_worker($c,['env'=>'owner','token'=>$token,'sourceCheck'=>$a]);
 return $code===200 && ($body['visible']??false)===true;
};
$ok=static function(bool $v,string $why):void { if(!$v) throw new Exception($why); echo "ok $why\n"; };
$ok($check($addr),'own chat');
$ok($check($addr.'/msg/1'),'existing message');
$ok(!$check($addr.'/msg/99'),'missing message');
$ok(!$check(str_replace('TEST','FAKE',$addr)),'missing chat');
$ok(!$check(str_replace('/owner/','/sam/',$addr)),'foreign environment');
$ok(!$check('aiwb://owner/concierge-mail/thread/000000000000.private'),'home address refused');
$ok(co_relay_worker($c,['env'=>'owner','token'=>'wrong','sourceCheck'=>$addr])[0]===403,'worker authentication');
$db->query("UPDATE chats SET project_id='P-other' WHERE chat_id='$chat'");
$ok(!$check($addr),'permission rechecked after move');
$ok(!$check($addr.'/msg/1'),'message permission revoked with chat');
echo "all ok\n";
