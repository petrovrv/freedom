<?php
function co_push_write_atomic($p,$v){file_put_contents($p,$v);}
require __DIR__.'/../server/home.php';
$d=sys_get_temp_dir().'/doors-test-'.bin2hex(random_bytes(5));mkdir($d);
$c=['stateDir'=>$d,'owner'=>true,'myEnv'=>'owner','config'=>[]];$n=0;
function check($v){global $n;if(!$v)throw new Exception('failed '.($n+1));$n++;}
try{
 $line=['kind'=>'door','x1'=>1,'y1'=>1,'x2'=>2,'y2'=>1,'entity'=>'binary_sensor.door','hinge'=>2,'swing'=>-90];
 $plan=['floors'=>[['id'=>'0','w'=>10,'h'=>8,'lines'=>[$line]]]];
 $clean=home_plan_clean($plan);check($clean['floors'][0]['lines'][0]['hinge']===2);check($clean['floors'][0]['lines'][0]['swing']===-90);
 foreach(['hinge'=>3,'swing'=>0,'entity'=>'sensor.bad<script>'] as $k=>$v){$bad=$plan;$bad['floors'][0]['lines'][0][$k]=$v;check(home_plan_clean($bad)===null);}
 $garage=$line;$garage['kind']='garage';$garage['control']='switch.relay';$plan['floors'][0]['lines']=[$garage];check(home_plan_clean($plan)['floors'][0]['lines'][0]['control']==='switch.relay');
 $row=['id'=>'switch.relay','state'=>'off','kind'=>'garage','attrs'=>['position_state'=>'closed'],'actions'=>['pulse']];
 $put=function($row,$age=0)use($d){file_put_contents($d.'/dashboard.json',json_encode(['online'=>true,'seen'=>time(),'updated'=>time()-$age,'entities'=>[$row]]));};
 $cmd=['entity'=>'switch.relay','action'=>'pulse','requestKey'=>'garage-test-000001','expectedState'=>'closed','confirmed'=>true];
 $put($row);$bad=$cmd;unset($bad['confirmed']);check(home_control($c,$bad)['error']==='confirmation_required');
 $bad=$cmd;$bad['expectedState']='not_closed';check(home_control($c,$bad)['error']==='state_changed');
 $bad=$row;$bad['state']='on';$put($bad);check(home_control($c,$cmd)['error']==='device_unavailable');
 $bad=$row;$bad['attrs']['position_state']='unknown';$put($bad);check(home_control($c,$cmd)['error']==='device_unavailable');
 $bad=$row;$bad['kind']='switch';$put($bad);check(home_control($c,$cmd)['error']==='action_not_allowed');
 $put($row,30);check(home_control($c,$cmd)['error']==='home_offline');
 $put($row);$a=home_control($c,$cmd);check(isset($a['id']));check(home_control($c,$cmd)===$a);
 $saved=json_decode(file_get_contents($d.'/dashboard.json'),true);check(count($saved['commands'])===1);$sent=current($saved['commands']);check($sent['confirmed']===true&&$sent['expectedState']==='closed');
 echo "PASS $n door plan and garage command checks\n";
}finally{foreach(glob($d.'/*') as $f)unlink($f);rmdir($d);}
