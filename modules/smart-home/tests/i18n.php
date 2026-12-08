<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
require __DIR__.'/../server/home.php';
function verify($condition){if(!$condition)throw new Exception('translation validation failed');}
$source=['nl'=>['Комната'=>'Kamer','bad'=>['nested'],'empty'=>''],'../nl'=>['a'=>'b'],'ru'=>false];
verify(home_translations_clean($source)===['nl'=>['Комната'=>'Kamer','empty'=>'']]);
verify(home_translations_clean(str_repeat('x',200000))===[]);
verify(home_translations_clean(['nl'=>['x'=>str_repeat('y',2001)]])===['nl'=>[]]);
verify(home_translations_clean(['nl'=>['x'=>'<script>untrusted text</script>']])['nl']['x']==='<script>untrusted text</script>');
echo "PASS translation dictionary boundaries; strings remain plain display data\n";
