<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
declare(strict_types=1);
function home_allowed(array $c): bool {
    $allowed = array_filter(array_map('trim', explode(',', $c['config']['members'] ?? '')));
    return $c['owner'] || ($c['myEnv'] !== '' && in_array($c['myEnv'], $allowed, true));
}
function home_locked(array $c, callable $fn): array {
    $path=$c['stateDir'].'/dashboard.json';
    $lock=fopen($c['stateDir'].'/dashboard.lock','c');
    if (!$lock || !flock($lock,LOCK_EX)) throw new RuntimeException('home_lock');
    try {
        $s=json_decode((string)@file_get_contents($path),true) ?: [];
        $result=$fn($s);
        co_push_write_atomic($path,json_encode($s,JSON_UNESCAPED_UNICODE|JSON_THROW_ON_ERROR));
        return $result;
    } finally {flock($lock,LOCK_UN);fclose($lock);}
}
function home_online(array $s): bool {
    return ($s['online']??false) && time()-($s['seen']??0)<25 && time()-($s['updated']??0)<25;
}
function home_num($v, float $lo=0, float $hi=1000): float {
    if ((!is_int($v) && !is_float($v)) || !is_finite((float)$v) || $v<$lo || $v>$hi) throw new InvalidArgumentException('bad_plan');
    return round((float)$v,3);
}
// Optional display dictionaries. They never replace identifiers or entity/room data.
function home_translations_clean($value): array {
    if (!is_array($value)) return [];
    $out=[];$bytes=0;
    foreach (array_slice($value,0,16,true) as $lang=>$rows) {
        if (!is_string($lang) || !preg_match('/^[a-z]{2}(?:-[A-Z]{2})?$/D',$lang) || !is_array($rows)) continue;
        $dict=[];
        foreach (array_slice($rows,0,1000,true) as $source=>$text) {
            if (is_int($source)) $source=(string)$source;
            if (!is_string($source) || $source==='' || mb_strlen($source)>2000 || !is_string($text) || mb_strlen($text)>2000) continue;
            $size=strlen($source)+strlen($text);
            if ($bytes+$size>131072) break;
            $bytes+=$size;$dict[$source]=$text;
        }
        $out[$lang]=$dict;
    }
    return $out;
}
// Floor plan from the worker: rectangles of rooms (linked to entity rooms by name), outline, doors and windows.
function home_plan_clean($p): ?array {
    if (!is_array($p) || !is_array($p['floors']??null) || strlen((string)json_encode($p))>65536) return null;
    $floors=[];
    try {
        foreach (array_slice($p['floors'],0,8) as $f) {
            if (!is_array($f)) return null;
            $rooms=$lines=$outline=$labels=[];
            foreach (array_slice((array)($f['labels']??[]),0,80) as $l) $labels[]=['x'=>home_num($l['x']??null),'y'=>home_num($l['y']??null),'text'=>mb_substr((string)($l['text']??''),0,80)];
            foreach (array_slice((array)($f['rooms']??[]),0,80) as $r) $rooms[]=['name'=>mb_substr((string)($r['name']??''),0,80),
                'room'=>mb_substr((string)($r['room']??''),0,80),'x'=>home_num($r['x']??null),'y'=>home_num($r['y']??null),
                'w'=>home_num($r['w']??null,0.01),'h'=>home_num($r['h']??null,0.01),
                'polygon'=>array_map(static fn($v)=>[home_num($v[0]??null),home_num($v[1]??null)],array_slice((array)($r['polygon']??[]),0,32))];
            foreach (array_slice((array)($f['lines']??[]),0,300) as $l) if (in_array($l['kind']??'',['door','garage','window','wall'],true)) {
                $line=['kind'=>$l['kind'],'x1'=>home_num($l['x1']??null),'y1'=>home_num($l['y1']??null),
                    'x2'=>home_num($l['x2']??null),'y2'=>home_num($l['y2']??null)];
                if (in_array($l['kind'],['door','garage'],true)) {
                    foreach (['entity','control'] as $key) if (isset($l[$key])) {
                        if (!is_string($l[$key]) || !preg_match('/^(binary_sensor|sensor|switch)\.[a-z0-9_]+$/D',$l[$key])) return null;
                        $line[$key]=$l[$key];
                    }
                    if (isset($l['hinge'])) {if (!in_array($l['hinge'],[1,2],true)) return null;$line['hinge']=$l['hinge'];}
                    if (isset($l['swing'])) {if (!in_array($l['swing'],[-90,90],true)) return null;$line['swing']=$l['swing'];}
                }
                $lines[]=$line;
            }
            foreach (array_slice((array)($f['outline']??[]),0,64) as $pt) $outline[]=[home_num($pt[0]??null),home_num($pt[1]??null)];
            $floors[]=['id'=>mb_substr((string)($f['id']??count($floors)),0,20),'name'=>mb_substr((string)($f['name']??''),0,80),
                'w'=>home_num($f['w']??null,0.1),'h'=>home_num($f['h']??null,0.1),'rooms'=>$rooms,'lines'=>$lines,'outline'=>$outline,'labels'=>$labels];
        }
    } catch (Throwable $e) { return null; }
    return $floors ? ['floors'=>$floors] : null;
}
function home_state(array $c): array {
    if (!home_allowed($c)) return ['error'=>'home_forbidden'];
    return home_locked($c,static function (&$s) {
        $s['interest']=time()+35;
        foreach (($s['commands']??[]) as $id=>$cmd) {
            if ($cmd['expires']<=time() && !isset($s['results'][$id]))
                $s['results'][$id]=['id'=>$id,'status'=>'error','note'=>($cmd['claimed']??false)?'Результат неизвестен; проверьте состояние':'Время ожидания истекло'];
        }
        return ['online'=>home_online($s),'updated'=>$s['updated']??0,
            'entities'=>$s['entities']??[],'results'=>$s['results']??[], 'plan'=>$s['plan']??null,
            'translations'=>$s['translations']??[], 'serverNow'=>time()];
    });
}
function home_control(array $c,array $in): array {
    if (!home_allowed($c)) return ['error'=>'home_forbidden'];
    $eid=$in['entity']??'';$action=$in['action']??'';$key=$in['requestKey']??'';
    if (!is_string($eid) || !preg_match('/^(switch|light|climate|input_number)\.[a-z0-9_]+$/D',$eid)
        || !is_string($key) || !preg_match('/^[a-zA-Z0-9-]{16,80}$/D',$key))
        return ['error'=>'bad_command'];
    return home_locked($c,static function (&$s) use($c,$in,$eid,$action,$key) {
        $id=substr(hash('sha256',$c['myEnv'].':'.$key),0,32);
        if (isset($s['commands'][$id]) || isset($s['results'][$id])) return ['id'=>$id];
        if (!home_online($s)) return ['error'=>'home_offline'];
        $row=null;
        foreach ($s['entities']??[] as $r) if ($r['id']===$eid) {$row=$r;break;}
        if (!$row || !in_array($action,$row['actions']??[],true)) return ['error'=>'action_not_allowed'];
        if (in_array($row['state'],['unknown','unavailable'],true)) return ['error'=>'device_unavailable'];
        $pulse=$action==='pulse';
        if ($pulse) {
            if (!str_starts_with($eid,'switch.') || ($row['kind']??'')!=='garage') return ['error'=>'action_not_allowed'];
            if (($in['confirmed']??false)!==true) return ['error'=>'confirmation_required'];
            $position=$row['attrs']['position_state']??'';
            if ($row['state']!=='off' || !in_array($position,['closed','not_closed'],true)) return ['error'=>'device_unavailable'];
            if (($in['expectedState']??null)!==$position) return ['error'=>'state_changed'];
        }
        $value=null;
        if ($action==='set_temperature') {
            $value=$in['value']??null;$a=$row['attrs'];
            if ((!is_int($value)&&!is_float($value)) || !is_finite((float)$value)
                || $value<($a['min_temp']??5) || $value>($a['max_temp']??30))
                return ['error'=>'temperature_range'];
            $step=(float)($a['target_temp_step']??0.5);
            if ($step<=0 || abs(($value-$a['min_temp'])/$step-round(($value-$a['min_temp'])/$step))>0.001)
                return ['error'=>'temperature_step'];
        } elseif (!in_array($action,['turn_on','turn_off','reset_auto','pulse'],true)) return ['error'=>'action_not_allowed'];
        // Optional end of a manual radiator target (0.15.0): Unix seconds, in the future, at most 7 days ahead.
        $until=$in['until']??null;
        if ($until!==null) {
            if ($action!=='set_temperature' || !str_starts_with($eid,'climate.') || ($row['attrs']['until']??false)!==true)
                return ['error'=>'until_not_supported'];
            if (!is_int($until) || $until<=time() || $until>time()+7*86400) return ['error'=>'until_range'];
        }
        $s['commands']=array_filter($s['commands']??[],static fn($x)=>$x['expires']>time());
        if (count($s['commands'])>=30) return ['error'=>'queue_busy'];
        $s['commands'][$id]=['id'=>$id,'entity'=>$eid,'action'=>$action,'value'=>$value,'expires'=>time()+20]
            +($until!==null?['until'=>$until]:[])
            +($pulse?['confirmed'=>true,'expectedState'=>$in['expectedState']]:[]);
        $s['interest']=time()+35;
        return ['id'=>$id];
    });
}
function home_exchange(array $c,array $in): array {
    if (!is_array($in['entities']??null) || count($in['entities'])>500
        || !is_array($in['results']??null)) return ['error'=>'bad_report'];
    return home_locked($c,static function (&$s) use($in) {
        $offset=time()-(float)($in['hostNow']??time());
        $s['entities']=$in['entities'];$s['updated']=(int)(($in['updated']??0)+$offset);
        $s['online']=($in['online']??false)===true;$s['seen']=time();
        if (array_key_exists('translations',$in)) {
            $s['translations']=home_translations_clean($in['translations']);
            $s['translationsHash']=preg_match('/^[a-f0-9]{0,64}$/D',(string)($in['translationsHash']??''))?(string)$in['translationsHash']:'';
        }
        $s['ble']=home_ble_clean($in['ble']??[], $offset);
        if (array_key_exists('bleMapConfig',$in)) {
            $s['bleMapCfg']=home_blemap_cfg_clean($in['bleMapConfig']);
            $s['bleMapCfgSchema']=2;
            $s['bleMapHash']=preg_match('/^[a-f0-9]{0,64}$/D',(string)($in['bleMapHash']??''))?(string)$in['bleMapHash']:'';
        }
        if (isset($s['bleMapCfg']) && is_array($in['bleMap']??null))
            $s['bleRx']=home_blemap_rx_clean($in['bleMap'],$s['bleMapCfg'],$offset);
        if (array_key_exists('plan',$in)) {
            // The hash is kept even for a rejected plan, so the worker does not resend it every poll.
            $s['plan']=home_plan_clean($in['plan']);
            $s['planHash']=preg_match('/^[a-f0-9]{0,64}$/D',(string)($in['planHash']??''))?(string)$in['planHash']:'';
        }
        foreach (array_slice($in['results'], -200, null, true) as $id=>$r)
            if (isset($s['commands'][$id]) && is_array($r)) {
                $s['results'][$id]=['id'=>$id,'status'=>($r['status']??'')==='accepted'?'accepted':'error',
                    'note'=>mb_substr((string)($r['note']??''),0,180)];
                unset($s['commands'][$id]);
            }
        $s['results']=array_slice($s['results']??[],-200,null,true);
        $commands=[];
        foreach ($s['commands']??[] as $id=>$cmd) {
            if ($cmd['expires']>time()) {
                if (!($cmd['claimed']??false)) {
                    $s['commands'][$id]['claimed']=true;
                    $cmd['expires']-=$offset;$commands[]=$cmd;
                }
            }
            else {
                $s['results'][$id]=['id'=>$id,'status'=>'error','note'=>($cmd['claimed']??false)?'Результат неизвестен; проверьте состояние':'Время ожидания истекло'];
                unset($s['commands'][$id]);
            }
        }
        return ['commands'=>$commands,'pollSeconds'=>($s['interest']??0)>time()?2:8,'planHash'=>$s['planHash']??'',
            'translationsHash'=>$s['translationsHash']??'',
            'bleMapHash'=>($s['bleMapCfgSchema']??0)===2?($s['bleMapHash']??''):''];
    });
}

/** Radio observations are independent of HA online status and never imply somebody left home. */
function home_ble_clean($rows, float $offset=0): array {
    $out=[];
    if (!is_array($rows)) return [];
    foreach (array_slice($rows,0,8) as $r) {
        if (!is_array($r) || !in_array($r['id']??'', ['pc','homehub'],true)) continue;
        $num=static fn($v)=> (is_int($v)||is_float($v)) && is_finite((float)$v);
        $updated=$num($r['updated']??null)?$r['updated']+$offset:0;
        $seen=$num($r['lastSeen']??null)?$r['lastSeen']+$offset:null;
        $rssi=$r['rssi']??null;
        $state=in_array($r['state']??'', ['seen','not_seen'],true)?$r['state']:'unknown';
        if (time()-$updated>30 || $updated>time()+5) $state='unknown';
        if ($state==='seen' && (!$num($rssi) || $rssi < -126 || $rssi>0 || $seen===null || time()-$seen>180 || $seen>time()+5)) $state='unknown';
        $out[$r['id']]=['id'=>$r['id'],'label'=>mb_substr((string)($r['label']??$r['id']),0,60),
            'state'=>$state,'updated'=>$updated,'lastSeen'=>$seen,'rssi'=>$state==='seen'?$rssi:null];
    }
    return array_values($out);
}
function home_ble_state(array $c): array {
    if (!home_allowed($c)) return ['error'=>'home_forbidden'];
    return home_locked($c,static function (&$s) { return ['receivers'=>home_ble_clean($s['ble']??[]),'serverNow'=>time()]; });
}

/** Tag probability map (worker dashboard.json "bleMap"): public geometry and model only, no addresses. */
function home_blemap_poly($p): array {
    if (!is_array($p) || count($p)<3 || count($p)>64) throw new InvalidArgumentException('bad_map');
    return array_map(static fn($v)=>[home_num($v[0]??null,-1000,1000),home_num($v[1]??null,-1000,1000)],array_values($p));
}
function home_blemap_cfg_clean($m): ?array {
    if (!is_array($m) || strlen((string)json_encode($m))>32768) return null;
    $n=static fn($v,$lo=-1000,$hi=1000)=>home_num($v,$lo,$hi);
    try {
        $g=$m['grid']??null;
        if (!is_array($g)) return null;
        $grid=['x0'=>$n($g['x0']??null),'x1'=>$n($g['x1']??null),'y0'=>$n($g['y0']??null),'y1'=>$n($g['y1']??null),'step'=>$n($g['step']??null,0.2,5)];
        $cells=(($grid['x1']-$grid['x0'])/$grid['step'])*(($grid['y1']-$grid['y0'])/$grid['step']);
        if ($grid['x1']<=$grid['x0'] || $grid['y1']<=$grid['y0'] || $cells>40000) return null;
        $out=['name'=>mb_substr((string)($m['name']??''),0,40),'grid'=>$grid];
        foreach (['house','plot','street'] as $k) $out[$k]=home_blemap_poly($m[$k]??null);
        $out['shed']=isset($m['shed'])?home_blemap_poly($m['shed']):[];
        $out['shed_walls_db']=array_map(static fn($v)=>home_num($v,0,60),array_slice(array_values((array)($m['shed_walls_db']??[])),0,64));
        $out['zones']=[];
        foreach (array_slice((array)($m['zones']??[]),0,12) as $z)
            $out['zones'][]=['id'=>mb_substr((string)($z['id']??''),0,20),'name'=>mb_substr((string)($z['name']??''),0,40),'poly'=>home_blemap_poly($z['poly']??null)];
        $out['prior_areas']=[];
        foreach (array_slice((array)($m['prior_areas']??[]),0,8) as $a)
            $out['prior_areas'][]=['poly'=>home_blemap_poly($a['poly']??null),'w'=>$n($a['w']??null,0,100)];
        $out['prior']=[];
        foreach (['house','plot','street','outside'] as $k) $out['prior'][$k]=$n($m['prior'][$k]??null,0,100);
        $out['model']=[];
        foreach (['n','wall_db','floor_db','tag_z','sigma_db','threshold_db','miss_sigma_db','p_random_miss','window_s','kappa','step_s','move_sigma_m','mix_prior','online_s'] as $k)
            $out['model'][$k]=$n($m['model'][$k]??null,-200,200);
        // Optional additions must survive transport; absence preserves old client defaults.
        foreach (['floor_h'=>[0.1,20],'upstairs_share'=>[0,1],'stairs_rate'=>[0,1],
            'inner_wall_db'=>[0,100],'inner_walls_max'=>[0,100],'sigma_low_db'=>[0.01,100],
            'block_w'=>[0,1],'block_db'=>[0,100],'wall_pass'=>[0,1]] as $k=>$range)
            if (array_key_exists($k,$m['model']??[])) $out['model'][$k]=$n($m['model'][$k],$range[0],$range[1]);
        if (array_key_exists('upstairs',$m['model']??[])) {
            if (!is_bool($m['model']['upstairs'])) return null;
            $out['model']['upstairs']=$m['model']['upstairs'];
        }
        $out['receivers']=[];
        foreach (array_slice((array)($m['receivers']??[]),0,8) as $r) {
            if (!is_array($r) || !preg_match('/^[a-z0-9_-]{1,20}$/D',(string)($r['id']??''))) return null;
            $row=['id'=>$r['id'],'name'=>mb_substr((string)($r['name']??$r['id']),0,40)];
            foreach (['x','y','z','A'] as $k) $row[$k]=$n($r[$k]??null,-200,200);
            foreach (['wall_db','p_miss','window_s'] as $k) if (isset($r[$k])) $row[$k]=$n($r[$k],0,200);
            $out['receivers'][]=$row;
        }
        if (!$out['receivers']) return null;
    } catch (Throwable $e) { return null; }
    return $out;
}
function home_blemap_rx_clean($snap, ?array $cfg, float $offset=0): array {
    $out=[];
    if (!$cfg || !is_array($snap['rx']??null)) return [];
    $num=static fn($v)=> (is_int($v)||is_float($v)) && is_finite((float)$v);
    foreach ($cfg['receivers'] as $r) {
        $o=$snap['rx'][$r['id']]??null;
        $pk=[];
        if (is_array($o)) foreach (array_slice((array)($o['pk']??[]),-60) as $p) {
            if (!is_array($p) || !$num($p[0]??null) || !$num($p[1]??null) || $p[1]< -126 || $p[1]>0) continue;
            $t=$p[0]+$offset;
            if ($t<time()-130 || $t>time()+5) continue;
            $pk[]=[round($t,1),$p[1]];
        }
        $out[$r['id']]=['online'=>is_array($o) && ($o['online']??false)===true,'pk'=>$pk];
    }
    return $out;
}
function home_ble_map(array $c): array {
    if (!home_allowed($c)) return ['error'=>'home_forbidden'];
    return home_locked($c,static function (&$s) {
        $s['interest']=time()+35;
        $fresh=time()-($s['seen']??0)<30;
        $rx=$s['bleRx']??[];
        if (!$fresh) foreach ($rx as $k=>$o) $rx[$k]['online']=false;
        return ['map'=>$s['bleMapCfg']??null,'rx'=>(object)$rx,'fresh'=>$fresh,'serverNow'=>time()];
    });
}
