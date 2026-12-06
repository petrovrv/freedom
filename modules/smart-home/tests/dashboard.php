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
 // Manual target until a chosen time (0.15.0): integer Unix seconds, future, at most 7 days, climate set_temperature only.
 check(home_control($c,['entity'=>'climate.room','action'=>'set_temperature','value'=>20,'until'=>time()+3600,'requestKey'=>'until-nocap-000001'])['error']==='until_not_supported');
 $report['entities'][1]['attrs']['until']=true;home_exchange($c,$report);
 foreach([time()-5,time()+7*86400+60,(string)(time()+3600),time()+3600.5,true] as $i=>$u)
  check(home_control($c,['entity'=>'climate.room','action'=>'set_temperature','value'=>20,'until'=>$u,'requestKey'=>'until-bad-0000000'.$i])['error']==='until_range');
 check(home_control($c,['entity'=>'input_number.water','action'=>'set_temperature','value'=>40,'until'=>time()+3600,'requestKey'=>'until-water-000001'])['error']==='until_not_supported');
 $u=time()+3600;$r=home_control($c,['entity'=>'climate.room','action'=>'set_temperature','value'=>20,'until'=>$u,'requestKey'=>'until-good-0000001']);
 $r2=home_control($c,['entity'=>'climate.room','action'=>'set_temperature','value'=>21,'requestKey'=>'until-none-0000001']);
 $sent=[];foreach(home_exchange($c,$report)['commands'] as $x)$sent[$x['id']]=$x;
 check($sent[$r['id']]['until']===$u && !array_key_exists('until',$sent[$r2['id']]));
 $mapCfg=['name'=>'Pet','grid'=>['x0'=>-5,'x1'=>20,'y0'=>-5,'y1'=>30,'step'=>0.5],'house'=>[[0,0],[10,0],[10,10]],
  'plot'=>[[-2,-2],[12,-2],[12,20]],'street'=>[[-5,20],[20,20],[20,30]],'shed'=>[[1,1],[2,1],[2,2]],'shed_walls_db'=>[5,5,5],
  'prior_areas'=>[['name'=>'x','poly'=>[[0,25],[1,25],[1,26]],'w'=>0.3]],
  'zones'=>[['id'=>'house','name'=>'В доме','poly'=>[[0,0],[10,0],[10,10]],'html'=>'<b>']],
  'prior'=>['house'=>3,'plot'=>1,'street'=>0.5,'outside'=>0.0005],
  'model'=>['n'=>2,'wall_db'=>5,'floor_db'=>8,'tag_z'=>0.45,'sigma_db'=>7,'threshold_db'=>-95,'miss_sigma_db'=>7,'p_random_miss'=>0.5,'window_s'=>30,'kappa'=>0.35,'step_s'=>2,'move_sigma_m'=>1,'mix_prior'=>0.05,'online_s'=>60],
  'receivers'=>[['id'=>'pc','name'=>'PC','x'=>1,'y'=>2,'z'=>4,'A'=>-56,'p_miss'=>0.8,'source'=>'AA:BB'],['id'=>'shed','name'=>'Shed','x'=>5,'y'=>-1,'z'=>0.5,'A'=>-50]]];
 $extended=['floor_h'=>2.8,'upstairs_share'=>0.4,'stairs_rate'=>0.03,'inner_wall_db'=>5,
  'inner_walls_max'=>4,'sigma_low_db'=>12,'block_w'=>1,'block_db'=>28,'wall_pass'=>0.2,'upstairs'=>true];
 check(!isset(home_blemap_cfg_clean($mapCfg)['model']['block_w'])); // legacy input keeps defaults
 $mapCfg['model']+=$extended;
 check(home_ble_map($member)['error']==='home_forbidden');
 check(home_ble_map($c)['map']===null);
 $now=time();$report['updated']=$now;
 $r=home_exchange($c,$report+['bleMapConfig'=>$mapCfg,'bleMapHash'=>'abc','bleMap'=>['now'=>$now,'rx'=>['pc'=>['online'=>true,'pk'=>[[$now-3,-70],[$now-200,-71],[$now-1,5],['x',-60]]],'evil'=>['online'=>true,'pk'=>[[$now,-50]]]]]]);
 check($r['bleMapHash']==='abc');
 $m=home_ble_map($c);
 check($m["map"]["receivers"][0]==['id'=>'pc','name'=>'PC','x'=>1.0,'y'=>2.0,'z'=>4.0,'A'=>-56.0,'p_miss'=>0.8]); // no source address
 check(!isset($m['map']['zones'][0]['html']) && $m['map']['prior_areas'][0]==['poly'=>[[0.0,25.0],[1.0,25.0],[1.0,26.0]],'w'=>0.3]);
 foreach($extended as $key=>$value)check($m['map']['model'][$key]===$value || $m['map']['model'][$key]===(float)$value);
 $bad=$mapCfg;$bad['model']['wall_pass']=1.1;check(home_blemap_cfg_clean($bad)===null);
 $bad=$mapCfg;$bad['model']['block_db']='28';check(home_blemap_cfg_clean($bad)===null);
 $bad=$mapCfg;$bad['model']['upstairs']=1;check(home_blemap_cfg_clean($bad)===null);
 $rx=(array)$m['rx'];
 check($rx['pc']['pk']==[[(float)($now-3),-70]] && $rx['shed']===['online'=>false,'pk'=>[]] && !isset($rx['evil']));
 home_exchange($c,$report+['bleMap'=>['rx'=>['pc'=>['online'=>true,'pk'=>[]]]]]);
 check(home_ble_map($c)['map']!==null); // config kept without a new copy
 $bad=$mapCfg;$bad['grid']['step']=0.01;check(home_blemap_cfg_clean($bad)===null);
 $bad=$mapCfg;$bad['receivers'][0]['id']='../x';check(home_blemap_cfg_clean($bad)===null);
 $bad=$mapCfg;$bad['house']=[[0,0],[1,1]];check(home_blemap_cfg_clean($bad)===null);
 $bad=$mapCfg;$bad['receivers'][0]['x']='1';check(home_blemap_cfg_clean($bad)===null);
 // Upgrade: a cached pre-extension config must be requested again even with an unchanged worker hash.
 home_locked($c,static function(&$s){unset($s['bleMapCfgSchema']);return [];});
 check(home_exchange($c,$report)['bleMapHash']==='');
 check(home_exchange($c,$report+['bleMapConfig'=>$mapCfg,'bleMapHash'=>'abc'])['bleMapHash']==='abc');
 check(home_exchange($c,$report)['bleMapHash']==='abc');
 home_exchange($c,$report+['bleMapConfig'=>null,'bleMapHash'=>'']);check(home_ble_map($c)['map']===null);
 echo "Dashboard PHP checks: $checks passed\n";
}finally{foreach(glob($d.'/*') as $f)unlink($f);rmdir($d);}
