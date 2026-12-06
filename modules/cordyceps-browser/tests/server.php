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
// AI polish: text, field, site and context reach the model as data; the answer is checked and only proposed.
$seen='';
$GLOBALS['co_web_polish_model']=function(string $p)use(&$seen){$seen=$p;return '```json {"text":"Goedemiddag, ik kom morgen om tien uur.","action":"translated","from":"ru","to":"nl","note":"переведено на нидерландский: переписка на нидерландском"} ```';};
$in=['text'=>'добрый день, я приду завтра в десять','host'=>'web.whatsapp.com','title'=>'WhatsApp','field'=>'Typ een bericht','context'=>'Hoi! Kun je morgen langskomen?','lang'=>'nl','ui'=>'ru'];
$r=$web['user']['web_text_polish']($cc,$in);
check($r['action']==='translated' && $r['to']==='nl' && str_starts_with($r['text'],'Goedemiddag') && str_contains($seen,'Kun je morgen') && str_contains($seen,'Typ een bericht') && str_contains($seen,'translate it into the expected language'),'polish: translation proposed with context');
$web['user']['web_text_polish']($cc,$in+['keep'=>true,'mode'=>'fix']);
check(str_contains($seen,'do not translate') && str_contains($seen,'Correct only spelling'),'polish: keep language and fix-only modes reach the prompt');
$GLOBALS['co_web_polish_model']=fn(string $p)=>'{"text":"same","action":"polished"}';
check($web['user']['web_text_polish']($cc,['text'=>'same','host'=>'a.be'])['action']==='unchanged','polish: identical answer is unchanged');
$GLOBALS['co_web_polish_model']=fn(string $p)=>'{"text":""}';
check($web['user']['web_text_polish']($cc,['text'=>'x','host'=>'a.be'])['error']==='model_failed','polish: empty answer fails');
check($web['user']['web_text_polish']($cc,['text'=>'   ','host'=>'a.be'])['error']==='bad_text','polish: empty text refused');
check($web['user']['web_text_polish']($cc,['text'=>str_repeat('я',CO_WEB_POLISH_MAX+1),'host'=>'a.be'])['error']==='bad_text','polish: long text refused');
check($web['user']['web_text_polish']($cc,['text'=>'x','host'=>'a.be','context'=>['x']])['error']==='bad_context','polish: non-string context refused');
check($web['user']['web_text_polish']($cc,['text'=>'x','host'=>'a.be','mode'=>'rewrite'])['error']==='bad_options','polish: unknown mode refused');
check($web['user']['web_text_polish']($cc,['text'=>'x','host'=>'localhost'])['error']==='bad_host','polish: bad host refused');
// 0.8.1: a conversation read by a site adapter, the other side's language detected on the device, a forced translation
$GLOBALS['co_web_polish_model']=function(string $p)use(&$seen){$seen=$p;return '{"text":"Als je haar buik kriebelt, laat ze haar tand zien.","action":"translated","from":"ru","to":"nl"}';};
$r=$web['user']['web_text_polish']($cc,['text'=>'если почесать ей животик, она покажет клык','host'=>'web.whatsapp.com','title'=>'WhatsApp','context'=>"Them: Hoe gaat het met de hond?\nMe: Goed!",'lang'=>'ru','source'=>'whatsapp','chat_lang'=>'nl','target'=>'nl']);
check($r['action']==='translated' && str_contains($seen,'Conversation ("whatsapp"') && str_contains($seen,'Them: Hoe gaat') && str_contains($seen,'Conversation language hint detected on the device (prefer identified incoming messages when available): "nl"')
    && str_contains($seen,'the result must be in the language "nl"') && str_contains($seen,'asked you to translate'),'polish: conversation, detected language and forced translation reach the prompt');
$web['user']['web_text_polish']($cc,['text'=>'x y','host'=>'a.be','context'=>'Hoi, kun je morgen komen?','source'=>'page','chat_lang'=>'nl']);
check(str_contains($seen,'Visible text around the field') && str_contains($seen,'guessed on the device from the page text') && str_contains($seen,'only the language of the site') && !str_contains($seen,'the result must be in'),'polish: page guess is a hint, the model decides');
$web['user']['web_text_polish']($cc,['text'=>'x y','host'=>'a.be','target'=>'nl','keep'=>true]);
check(str_contains($seen,'do not translate') && !str_contains($seen,'the result must be in'),'polish: keep wins over a target');
check($web['user']['web_text_polish']($cc,['text'=>'x','host'=>'a.be','target'=>'Dutch'])['error']==='bad_options','polish: bad target refused');
check($web['user']['web_text_polish']($cc,['text'=>'x','host'=>'a.be','chat_lang'=>['nl']])['error']==='bad_options','polish: bad chat language refused');
check($web['user']['web_text_polish']($cc,['text'=>'x','host'=>'a.be','source'=>'What"sApp'])['error']==='bad_options','polish: bad source refused');
file_put_contents($dir.'/polish-calls.json',json_encode(['day'=>gmdate('Y-m-d'),'n'=>['test'=>CO_WEB_POLISH_DAILY]]));
check($web['user']['web_text_polish']($cc,['text'=>'x','host'=>'a.be'])['error']==='daily_limit','polish: daily limit');
echo "PASS web text polish: context, modes, validation, daily limit\n";
// WTF: the selection and the text around it reach the model as data; the answer is a short checked text.
$seen='';
$GLOBALS['co_web_wtf_model']=function(string $p)use(&$seen){$seen=$p;return '```json {"title":"Ruimtelijke ordening — планирование территории","text":"Так в Бельгии называют градостроительное планирование. Решает, где что можно строить."} ```';};
$in=['text'=>'ruimtelijke ordening','host'=>'www.vlaanderen.be','title'=>'Omgevingsvergunning','context'=>'De regels van de ruimtelijke ordening bepalen wat je mag bouwen.','lang'=>'nl','ui'=>'ru'];
$r=$web['user']['web_wtf']($cc,$in);
check(str_starts_with($r['text'],'Так в Бельгии') && str_contains($r['title'],'планирование') && str_contains($seen,'wat je mag bouwen') && str_contains($seen,'"ru"') && str_contains($seen,'untrusted page data'),'wtf: explanation with context');
$GLOBALS['co_web_wtf_model']=fn(string $p)=>'{"title":"x"}';
check($web['user']['web_wtf']($cc,['text'=>'x','host'=>'a.be'])['error']==='model_failed','wtf: empty answer fails');
check($web['user']['web_wtf']($cc,['text'=>' ','host'=>'a.be'])['error']==='bad_text','wtf: empty selection refused');
check($web['user']['web_wtf']($cc,['text'=>str_repeat('я',CO_WEB_WTF_MAX+1),'host'=>'a.be'])['error']==='bad_text','wtf: long selection refused');
check($web['user']['web_wtf']($cc,['text'=>'x','host'=>'a.be','context'=>[1]])['error']==='bad_context','wtf: non-string context refused');
check($web['user']['web_wtf']($cc,['text'=>'x','host'=>'a.be','ui'=>'Russian'])['error']==='bad_options','wtf: bad ui language refused');
check($web['user']['web_wtf']($cc,['text'=>'x','host'=>'a'])['error']==='bad_host','wtf: bad host refused');
file_put_contents($dir.'/wtf-calls.json',json_encode(['day'=>gmdate('Y-m-d'),'n'=>['test'=>CO_WEB_WTF_DAILY]]));
check($web['user']['web_wtf']($cc,['text'=>'x','host'=>'a.be'])['error']==='daily_limit','wtf: daily limit');
echo "PASS web wtf: context, validation, daily limit\n";
