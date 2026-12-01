<?php
declare(strict_types=1);
function co_push_write_atomic(string $p,string $v,int $m=0600):void{file_put_contents($p.'.tmp',$v);rename($p.'.tmp',$p);}
$relay=require __DIR__.'/../../home-relay/server/ops.php';$web=require __DIR__.'/../server/ops.php';
$dir=sys_get_temp_dir().'/web-test-'.bin2hex(random_bytes(5));mkdir($dir);
$rc=['stateDir'=>$dir,'myEnv'=>'test','owner'=>true];$ctx=['myEnv'=>'test','relay'=>[$relay['relay'],$rc]];
function check($ok,$msg){if(!$ok)throw new Exception($msg);}
$st=$web['user']['web_status']($ctx,[]);check(!$st['online'],'no worker');
$token=$relay['push']['relay_worker_token']($rc,['env'=>'test'])['token'];
co_relay_worker($rc,['env'=>'test','token'=>$token,'nowait'=>1,'status'=>['pub'=>base64_encode('synthetic'),'modules'=>['cordyceps-browser'=>['bound'=>true]]]]);
$st=$web['user']['web_status']($ctx,[]);check($st['online']&&$st['env']==='test'&&$st['module']==='cordyceps-browser','bound keeper available');
$other=['myEnv'=>'other','relay'=>[$relay['relay'],['myEnv'=>'other']+$rc]];
check(!$web['user']['web_status']($other,[])['online'],'other environment isolated');
echo "PASS web relay status, binding and environment isolation\n";
