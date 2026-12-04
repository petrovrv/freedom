<?php
function co_push_write_atomic($p,$v){file_put_contents($p,$v);}
$handlers=require __DIR__.'/../server/ops.php';
$d=sys_get_temp_dir().'/home-test-'.bin2hex(random_bytes(5));mkdir($d);
$c=['stateDir'=>$d,'owner'=>true,'myEnv'=>'owner','config'=>[]];$checks=0;
function check($v){global $checks;if(!$v)throw new Exception('test failed #'.($checks+1));$checks++;}
try{
 $member=$c;$member['owner']=false;$member['myEnv']='member';
 check(home_state($member)['error']==='home_forbidden');
 $allowed=$member;$allowed['config']=['members'=>'member'];
 check(isset(home_state($allowed)['entities']));
 $report=['online'=>true,'updated'=>time(),'results'=>[],'entities'=>[
 ['id'=>'switch.lamp','state'=>'off','actions'=>['turn_on','turn_off'],'attrs'=>[]],
 ['id'=>'climate.room','state'=>'heat','actions'=>['set_temperature'],'attrs'=>['min_temp'=>7,'max_temp'=>30,'target_temp_step'=>0.5]]]];
 home_exchange($c,$report);
 $cmd=['entity'=>'switch.lamp','action'=>'turn_on','requestKey'=>'test-key-000000001'];
 check(home_control($member,$cmd)['error']==='home_forbidden');
 $a=home_control($c,$cmd);$b=home_control($c,$cmd);check($a['id']===$b['id']);
 check(count(home_exchange($c,$report)['commands'])===1);
 check(count(home_exchange($c,$report)['commands'])===0); // Another worker/restart cannot claim twice.
 check(home_control($c,['entity'=>'switch.unknown','action'=>'turn_on','requestKey'=>'test-key-000000002'])['error']==='action_not_allowed');
 check(home_control($c,['entity'=>'switch.lamp','action'=>'toggle','requestKey'=>'test-key-000000003'])['error']==='action_not_allowed');
 foreach([6,31,20.3,'20',true] as $value){
  $r=home_control($c,['entity'=>'climate.room','action'=>'set_temperature','value'=>$value,'requestKey'=>'test-key-000000004']);
  check(isset($r['error']));
 }
 $report['results']=[$a['id']=>['status'=>'accepted','note'=>'ok']];
 check(count(home_exchange($c,$report)['commands'])===0);
 check(home_state($c)['results'][$a['id']]['status']==='accepted');
 $report['updated']=time()-30;home_exchange($c,$report);
 check(home_control($c,['entity'=>'switch.lamp','action'=>'turn_off','requestKey'=>'test-key-000000005'])['error']==='home_offline');
 $plan=['floors'=>[['id'=>'0','name'=>'Ground','w'=>12,'h'=>9,'outline'=>[[0,0],[12,0]],
  'rooms'=>[['name'=>'Room','room'=>'Room','x'=>0,'y'=>0,'w'=>5,'h'=>4,'html'=>'<b>']],
  'lines'=>[['kind'=>'door','x1'=>1,'y1'=>0,'x2'=>2,'y2'=>0],['kind'=>'script','x1'=>0,'y1'=>0,'x2'=>1,'y2'=>1]]]]];
 $report['updated']=time();
 check(home_state($c)['plan']===null);
 check(home_exchange($c,$report+['plan'=>$plan,'planHash'=>'abc123'])['planHash']==='abc123');
 $p=home_state($c)["plan"];check($p["floors"][0]["rooms"][0]==['name'=>'Room','room'=>'Room','x'=>0.0,'y'=>0.0,'w'=>5.0,'h'=>4.0,'polygon'=>[]]);
 check(count($p['floors'][0]['lines'])===1);
 check(home_exchange($c,$report)['planHash']==='abc123' && isset(home_state($c)['plan'])); // no plan field: kept
 $bad=$plan;$bad['floors'][0]['rooms'][0]['x']='1';
 home_exchange($c,$report+['plan'=>$bad,'planHash'=>'def']);check(home_state($c)['plan']===null);
 home_exchange($c,$report+['plan'=>null,'planHash'=>'']);check(home_state($c)['plan']===null);
 $ble=['id'=>'pc','label'=>'Tag PC','state'=>'seen','updated'=>time(),'lastSeen'=>time(),'rssi'=>-70];
 check(home_ble_state($member)['error']==='home_forbidden');
 home_exchange($c,$report+['ble'=>[$ble]]);check(home_ble_state($c)['receivers'][0]['rssi']===-70);
 check(home_ble_clean([array_replace($ble,['updated'=>time()-31])])[0]['state']==='unknown');
 check(home_ble_clean([array_replace($ble,['rssi'=>-127])])[0]['rssi']===null);
 check(home_ble_clean([array_replace($ble,['lastSeen'=>time()-181])])[0]['state']==='unknown');
 check(home_ble_clean([array_replace($ble,['state'=>'not_seen'])])[0]['rssi']===null);
 check(home_ble_clean([array_replace($ble,['id'=>'other'])])===[]);
 $report['updated']=time();$report['entities'][]=['id'=>'input_number.water','state'=>'0','actions'=>['set_temperature','reset_auto'],'attrs'=>['min_temp'=>35,'max_temp'=>50,'target_temp_step'=>1]];
 home_exchange($c,$report);
 foreach([34,51,44.5,'44',true] as $v)check(isset(home_control($c,['entity'=>'input_number.water','action'=>'set_temperature','value'=>$v,'requestKey'=>'water-invalid-00001'])['error']));
 foreach([35,44,50] as $v)check(isset(home_control($c,['entity'=>'input_number.water','action'=>'set_temperature','value'=>$v,'requestKey'=>'water-valid-00000'.$v])['id']));
 check(isset(home_control($c,['entity'=>'input_number.water','action'=>'reset_auto','requestKey'=>'water-reset-000001'])['id']));
 echo "Dashboard PHP checks: $checks passed\n";
}finally{foreach(glob($d.'/*') as $f)unlink($f);rmdir($d);}
