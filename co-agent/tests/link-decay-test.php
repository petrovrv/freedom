<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// python co-agent/tests/actions-test.py --test link-decay-test.php (throwaway MariaDB only)
declare(strict_types=1);
require __DIR__.'/../web/agent/db-lib.php';
require __DIR__.'/../web/agent/objlinks-lib.php';
$db=co_db(); $fail=0;
function check(string $name,bool $yes): void { global $fail; echo ($yes?'ok   ':'FAIL ').$name."\n"; if(!$yes)$fail++; }
$t=strtotime('2026-01-01 UTC');
$row=['id'=>'x','env'=>'owner','from_hash'=>'a','to_hash'=>'b','state'=>'proposed','deleted'=>0,'p0'=>.55,'stability'=>7,'last_event_at'=>'2026-01-01 00:00:00','hidden_since'=>null,'human_followed'=>0];
check('curve starts at p0',abs(co_decay_values($row,$t)['w']-.55)<1e-12);
check('R(S)=0.9',abs(co_decay_values($row,$t+7*86400)['R']-.9)<1e-12);
check('90 days without events hides',co_decay_hidden($row,$t+90*86400));
$threshold=7*81/19*(pow(.55/.3,2)-1)*86400;
check('threshold 0.3 both sides',!co_decay_hidden($row,$t+(int)$threshold-1) && co_decay_hidden($row,$t+(int)$threshold+1));
check('confirmed never fades',co_decay_values(array_replace($row,['state'=>'confirmed']),$t+10000*86400)['w']===1.0);
$dead=array_replace($row,['hidden_since'=>'2026-01-01 00:00:00']);
check('hidden 364 days stays',co_decay_sweep([$dead],$t+364*86400)[0]['deleted']===0);
check('hidden 365 days becomes tombstone',co_decay_sweep([$dead],$t+365*86400)[0]['deleted']===1);
check('human-used hidden link never deleted',co_decay_sweep([array_replace($dead,['human_followed'=>1])],$t+999*86400)[0]['deleted']===0);
$rows=[];for($i=0;$i<18;$i++)$rows[]=array_replace($row,['id'=>(string)$i,'to_hash'=>'b'.$i]);
check('budget 15 at shared endpoint',count(array_filter(co_decay_sweep($rows,$t),fn($r)=>!$r['budget_hidden']))===15);
$q=fn($s,$a=[])=>co_obj_q($db,$s,$a);
$q("INSERT INTO projects(project_id,env,title,data,sha,synced_utc) VALUES('P-decay','owner','test','{}','x',UTC_TIMESTAMP(3))");
$owner=['myEnv'=>'owner','admin'=>true];
$addr=[];
for($i=0;$i<20;$i++) {
 $id='CHAT-DECAY'.$i;
 $q("INSERT INTO chats(chat_id,project_id,title,data,sha,synced_utc) VALUES(?,'P-decay','test','{}','x',UTC_TIMESTAMP(3))",[$id]);
 $addr[]=co_obj_chat_addr('owner',$id);
}
$ids=[];
for($i=1;$i<20;$i++) {
 $id='lnk_'.co_obj_ulid();$ids[]=$id;
 $q("INSERT INTO links(id,env,from_hash,from_addr,to_hash,to_addr,type,base,by_who,rule,state,at_utc,updated_utc,change_seq,w,w_utc,p0,stability,last_event_at)
 VALUES(?,'owner',?,?,?,?,'related','related','secretary','test.rule','proposed',?,?,?,.55,?,.55,7,?)",
 [$id,hash('sha256',$addr[0]),$addr[0],hash('sha256',$addr[$i]),$addr[$i],gmdate('Y-m-d H:i:s',$t),gmdate('Y-m-d H:i:s',$t),$i,gmdate('Y-m-d H:i:s',$t),gmdate('Y-m-d H:i:s',$t)]);
}
$event=fn($kind,$e=null,$at=null)=>co_obj_write($db,fn()=>co_decay_event($db,$ids[0],$kind,$e,$at??$t));
check('first human event counts',$event('human_follow'));
check('same UTC day human event capped',!$event('human_follow',null,$t+3600));
check('independent kind on same day counts',$event('co_mention','message-1'));
check('same evidence next day never counts',!$event('co_mention','message-1',$t+86400));
check('another message next day counts',$event('co_mention','message-2',$t+86400));
$before=$q('SELECT * FROM links WHERE id=?',[$ids[0]])[0];
check('agent event ignored',!$event('agent_use',null,$t+30*86400));
check('agent leaves all clocks and weights intact',$before===$q('SELECT * FROM links WHERE id=?',[$ids[0]])[0]);
for($i=2;$i<100;$i++)$event('human_follow',null,$t+$i*86400);
check('stability capped at 365',(float)$q('SELECT stability FROM links WHERE id=?',[$ids[0]])[0]['stability']===365.0);
co_obj_links_fade($db,true,$t);
check('database budget 15',(int)$q('SELECT COUNT(*) n FROM links WHERE budget_hidden=0')[0]['n']===15);
$snap=$q('SELECT * FROM links ORDER BY id');co_obj_about($db,$owner,$addr[0]);
check('obj_about read never strengthens',$snap===$q('SELECT * FROM links ORDER BY id'));
co_obj_link_change($db,$owner,$ids[0],'rejected',null);
check('reject weight zero',(float)$q('SELECT w FROM links WHERE id=?',[$ids[0]])[0]['w']===0.0);
co_obj_link_change($db,$owner,$ids[1],'confirmed',null);
co_obj_links_fade($db,true,$t+900*86400);
check('confirmed preserved by cron',(float)$q('SELECT w FROM links WHERE id=?',[$ids[1]])[0]['w']===1.0);
check('hidden excluded from links',count(co_obj_links($db,$owner,$addr[0])['links'])<count(co_obj_links($db,$owner,$addr[0],'both',null,200,0,true)['links']));
$migration=explode('-- Schema 32 / F16c.4:',file_get_contents(__DIR__.'/../db/schema.sql'))[1];
$migration='-- Schema 32 / F16c.4:'.$migration;
$snap=$q('SELECT * FROM links ORDER BY id');
for($i=0;$i<2;$i++){ $db->multi_query($migration); do { if($r=$db->store_result())$r->free(); } while($db->more_results()&&$db->next_result()); }
check('migration twice preserves event clocks and stability',$snap===$q('SELECT * FROM links ORDER BY id'));
// Review is pull-only and eligible only after an explicit human open. Virtual clock controls all deadlines.
$now=time(); $at=gmdate('Y-m-d H:i:s',$now);
$q("UPDATE links SET state='proposed',deleted=0,w=.55,p0=.55,stability=365,last_event_at=?,hidden_since=NULL,budget_hidden=0,review_count=0,review_at=NULL",[$at]);
check('review empty without human opens',count(co_obj_link_review($db,$owner,$now)['links'])===0);
check('empty review does not consume week',count($q('SELECT * FROM link_review_weeks'))===0);
co_obj_link_open($db,$owner,$addr[0]);
$digest=co_obj_link_review($db,$owner,$now);
check('weekly digest capped at ten',count($digest['links'])===10);
$snap=$q('SELECT id,review_count,review_at FROM links ORDER BY id');
co_obj_link_review($db,$owner,$now);
check('digest refresh does not count again',$snap===$q('SELECT id,review_count,review_at FROM links ORDER BY id'));
$q("UPDATE links SET review_count=1,review_at=?,review_evidence_at=?,evidence_at=?",[$at,$at,$at]);
check('skipped proposal waits 30 days',count(co_obj_link_review($db,$owner,$now+7*86400)['links'])===0);
$q('UPDATE link_object_opens SET at_utc=?',[gmdate('Y-m-d H:i:s',$now+35*86400)]);
check('after 30 days still requires new evidence',count(co_obj_link_review($db,$owner,$now+35*86400)['links'])===0);
$q('UPDATE links SET evidence_at=?',[gmdate('Y-m-d H:i:s',$now+34*86400)]);
check('fresh evidence permits second appearance',count(co_obj_link_review($db,$owner,$now+35*86400)['links'])===10);
$q("UPDATE links SET review_count=2,evidence_at=?",[gmdate('Y-m-d H:i:s',$now+70*86400)]);
$q('UPDATE link_object_opens SET at_utc=?',[gmdate('Y-m-d H:i:s',$now+71*86400)]);
check('two appearances is lifetime maximum',count(co_obj_link_review($db,$owner,$now+71*86400)['links'])===0);
$q("UPDATE links SET rule='test.rule',by_who='secretary' WHERE id=?",[$ids[0]]);
co_obj_link_change($db,$owner,$ids[0],'rejected',null);
$q('UPDATE links SET updated_utc=? WHERE id=?',[$at,$ids[0]]);
foreach ([101=>$now-86400,102=>$now+1] as $seq=>$when) {
 $q("INSERT INTO events(event_id,chat_id,seq,type,created_utc,text,data,sha,synced_utc) VALUES (?,'CHAT-DECAY0',?,'user_message',?,'mention','{}','x',?)",
    ['DECAY-E'.$seq,$seq,gmdate('Y-m-d H:i:s',$when),gmdate('Y-m-d H:i:s',$when)]);
}
$mention=fn($seq,$rule)=>co_obj_write($db,fn()=>co_decay_mention_pair($db,'owner',$addr[0],$addr[1],$addr[0].'/msg/'.$seq,$now+2,$rule));
$mention(101,'test.rule');
check('old history cannot reopen rejection',$q('SELECT state FROM links WHERE id=?',[$ids[0]])[0]['state']==='rejected');
$beforeEvents=$q('SELECT * FROM link_events WHERE link_id=? ORDER BY kind,day',[$ids[0]]);
foreach (['secretary','catalog'] as $author) {
 $q('UPDATE links SET by_who=? WHERE id=?',[$author,$ids[0]]);
 $mention(102,'test.rule');
 $rejected=$q('SELECT state,w FROM links WHERE id=?',[$ids[0]])[0];
 check($author.': later same-rule evidence cannot undo human rejection',$rejected['state']==='rejected' && (float)$rejected['w']===0.0);
 check($author.': rejected link records no event',$beforeEvents===$q('SELECT * FROM link_events WHERE link_id=? ORDER BY kind,day',[$ids[0]]));
}
$q("UPDATE links SET state='proposed',deleted=1,decay_deleted=0 WHERE id=?",[$ids[0]]);
$mention(102,'test.rule');
check('ordinary deletion cannot return',(int)$q('SELECT deleted FROM links WHERE id=?',[$ids[0]])[0]['deleted']===1);
$q('UPDATE links SET decay_deleted=1 WHERE id=?',[$ids[0]]);
$mention(101,'test.rule');
check('old history cannot reopen decay tombstone',(int)$q('SELECT deleted FROM links WHERE id=?',[$ids[0]])[0]['deleted']===1);
$mention(102,'different.rule');
check('another rule cannot reopen decay tombstone',(int)$q('SELECT deleted FROM links WHERE id=?',[$ids[0]])[0]['deleted']===1);
$mention(102,'test.rule');
$revived=$q('SELECT state,deleted,decay_deleted FROM links WHERE id=?',[$ids[0]])[0];
check('new evidence can revive only decay tombstone',$revived['state']==='proposed' && !(int)$revived['deleted'] && !(int)$revived['decay_deleted']);
$snap=$q('SELECT * FROM links WHERE id=?',[$ids[0]]);$mention(102,'test.rule');
check('replaying evidence changes nothing',$snap===$q('SELECT * FROM links WHERE id=?',[$ids[0]]));
// The catalog path uses message endpoints, unlike the secretary's chat endpoints.
$q("UPDATE links SET from_addr=?,from_hash=?,rule='catalog.explicit.v1',by_who='catalog',deleted=1,decay_deleted=1,updated_utc=?,evidence_at=?,last_event_at=? WHERE id=?",
    [$addr[0].'/msg/1',hash('sha256',$addr[0].'/msg/1'),$at,$at,$at,$ids[0]]);
$q('DELETE FROM link_evidence WHERE link_id=?',[$ids[0]]);
$catalogMention=fn($seq)=>co_obj_write($db,fn()=>co_decay_mention_pair($db,'owner',$addr[0].'/msg/'.$seq,$addr[1],$addr[0].'/msg/'.$seq,$now+86400,'catalog.explicit.v1'));
$catalogMention(101);
check('catalog replay after decay cannot revive older message evidence',(int)$q('SELECT deleted FROM links WHERE id=?',[$ids[0]])[0]['deleted']===1);
$q('UPDATE events SET created_utc=? WHERE chat_id=? AND seq=101',[$at,'CHAT-DECAY0']);
$catalogMention(101);
check('catalog evidence at decay instant cannot revive',(int)$q('SELECT deleted FROM links WHERE id=?',[$ids[0]])[0]['deleted']===1);
$catalogMention(102);
$revived=$q('SELECT deleted,evidence_at FROM links WHERE id=?',[$ids[0]])[0];
check('catalog later message revives decay tombstone',!(int)$revived['deleted']);
check('catalog evidence clock is message time, not processing time',strtotime($revived['evidence_at'].' UTC')===$now+1);
$before=$q('SELECT last_event_at,evidence_at FROM links WHERE id=?',[$ids[0]])[0];
$event('co_mention','late-old-message',$now-30*86400);
$after=$q('SELECT last_event_at,evidence_at FROM links WHERE id=?',[$ids[0]])[0];
check('late older evidence never moves link clocks back',$after['last_event_at']>=$before['last_event_at'] && $after['evidence_at']>=$before['evidence_at']);
echo 'RESULT '.($fail?'FAIL '.$fail:'PASS')."\n";
exit($fail?1:0);
