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
// AI cookie choice: only host and button texts reach the model; its answer is an index checked against the list.
function co_agent_json_from(string $t):array{$a=strpos($t,'{');$b=strrpos($t,'}');$j=($a!==false&&$b>$a)?json_decode(substr($t,$a,$b-$a+1),true):null;if(!is_array($j))throw new RuntimeException('not json');return $j;}
$cc=['myEnv'=>'test','stateDir'=>$dir];$seen='';
$GLOBALS['co_web_cookie_model']=function(string $p)use(&$seen){$seen=$p;return '```json {"choice": 1, "why": "rejects optional cookies"} ```';};
$r=$web['user']['web_cookie_choice']($cc,['host'=>'news.example.be','buttons'=>['Alles accepteren','Alles weigeren','Instellingen'],'done'=>[]]);
check($r['choice']===1 && str_contains($seen,'"Alles weigeren"') && str_contains($seen,'news.example.be'),'model choice returned');
$GLOBALS['co_web_cookie_model']=fn(string $p)=>'{"choice": 7}';
check($web['user']['web_cookie_choice']($cc,['host'=>'news.example.be','buttons'=>['OK'],'done'=>[]])['choice']===null,'out-of-range choice dropped');
$GLOBALS['co_web_cookie_model']=fn(string $p)=>'no json';
check($web['user']['web_cookie_choice']($cc,['host'=>'news.example.be','buttons'=>['OK']])['error']==='model_failed','bad model answer fails');
check($web['user']['web_cookie_choice']($cc,['host'=>'http://x','buttons'=>['OK']])['error']==='bad_host','bad host refused');
check($web['user']['web_cookie_choice']($cc,['host'=>'a.be','buttons'=>[str_repeat('x',81)]])['error']==='bad_buttons','long text refused');
check($web['user']['web_cookie_choice']($cc,['host'=>'a.be','buttons'=>['a'=>'OK']])['error']==='bad_buttons','object refused');
file_put_contents($dir.'/cookie-calls.json',json_encode(['day'=>gmdate('Y-m-d'),'n'=>['test'=>CO_WEB_COOKIE_DAILY]]));
check($web['user']['web_cookie_choice']($cc,['host'=>'a.be','buttons'=>['OK']])['error']==='daily_limit','daily limit');
check(($web['user']['web_cookie_choice'](['myEnv'=>'other','stateDir'=>$dir],['host'=>'a.be','buttons'=>['OK']])['error']??'')==='model_failed','limit is per environment');
check(($web['user']['web_cookie_choice'](['myEnv'=>'test','stateDir'=>$dir.'/missing'],['host'=>'a.be','buttons'=>['OK']])['error']??'')==='daily_limit','uncountable call refused');
echo "PASS web cookie choice: validation, index check, daily limit per environment\n";
