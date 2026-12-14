<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// Frozen pre-c46a1ce text masking for evidence reaudit only. Never use for new extraction.
declare(strict_types=1);

function co_catalog_sanitize_v1(string $s): string
{
    $s = preg_replace_callback('~aiwb://[^\s<>"\'`\\\\]+~iu', static function (array $m): string {
        $raw = co_catalog_addr_end_v1($m[0]);
        try {
            $a = co_obj_parse(co_obj_normalize($raw));
        } catch (Throwable) {
            return 'aiwb://…' . substr($m[0], strlen($raw));
        }
        // an address of the core is ours and stays; of any other module only env and module (п. 1.2, п. 3.3)
        return (($a['module'] ?? '') === 'co' && !isset($a['installation']) ? $raw : 'aiwb://' . $a['env'] . '/' . $a['module'] . '/…') . substr($m[0], strlen($raw));
    }, $s) ?? $s;
    $s = preg_replace_callback('~https?://[^\s<>"\'`]+~iu', static function (array $m): string {
        $raw = co_catalog_addr_end_v1($m[0]);
        $t = co_catalog_url_trim_v1($raw);
        return ($t['name'] ?? 'http://…') . substr($m[0], strlen($raw));
    }, $s) ?? $s;
    // an address without a scheme (www.example.org/a?token=…, example.org/a/b): the same trimmed form
    $s = preg_replace_callback('~(?<![\p{L}\p{N}@/.\-:])(?:www\.[a-z0-9\-]+(?:\.[a-z0-9\-]+)+|[a-z0-9\-]+(?:\.[a-z0-9\-]+)*\.(?:com|org|net|io|be|nl|eu|ru|uk|de|fr|dev|app|ai|info|biz))(?::\d+)?(?:[/?#][^\s<>"\'`]*)?~iu', static function (array $m): string {
        if (!preg_match('~[/?#]~', $m[0]) && stripos($m[0], 'www.') !== 0) return $m[0];
        $raw = co_catalog_addr_end_v1($m[0]);
        $t = co_catalog_url_trim_v1('https://' . $raw);
        return ($t['name'] ?? $m[0]) . substr($m[0], strlen($raw));
    }, $s) ?? $s;
    foreach (array_merge(co_catalog_path_patterns_v1(), co_catalog_dir_patterns_v1()) as $re) {
        $s = preg_replace_callback($re, static function (array $m): string {
            $raw = rtrim($m[0], '.,;:!?)');
            return '…/' . co_catalog_last_seg_v1($raw) . substr($m[0], strlen($raw));
        }, $s) ?? $s;
    }
    return $s;
}

function co_catalog_path_patterns_v1(): array
{
    // the last segment: up to the FIRST extension (so "Q3 plan.docx" keeps its space and a sentence after the name is not eaten), at most 60 characters
    $dirs = '(?:[^\\\\/:*?"<>|\r\n]+[\\\\/])*';
    $file = '[^\\\\/:*?"<>|\r\n]{0,60}?\.[A-Za-z0-9]{1,8}(?![\p{L}\p{N}_])';
    $seg = '[\p{L}\p{N}_.\-+@]';
    return [
        '~(?<![\p{L}\p{N}])[A-Za-z]:[\\\\/]' . $dirs . $file . '~u',
        '~\\\\\\\\[\w.$\-]+\\\\' . $dirs . $file . '~u',
        '~(?<![\p{L}\p{N}_:/.\-\~@%])(?:\~/(?:' . $seg . '+/)*|/(?:' . $seg . '+/)+)[\p{L}\p{N}_\-+@.]{0,80}?\.[A-Za-z0-9]{1,8}(?![\p{L}\p{N}_])~u',
    ];
}

function co_catalog_dir_patterns_v1(): array
{
    $seg = '[\p{L}\p{N}_.\-+@]';
    $win = '(?:[ \t]+[^\s"\'<>|\\\\]*\\\\[^\s"\'<>|]*)*';
    $nix = '(?:[ \t]+[^\s"\'<>|/]*/[^\s"\'<>|]*)*';
    return [
        '~(?<![\p{L}\p{N}])[A-Za-z]:[\\\\/][^\s"\'<>|]+' . $win . '~u',
        '~\\\\\\\\[\w.$\-]+\\\\[^\s"\'<>|]+' . $win . '~u',
        '~(?<![\p{L}\p{N}_:/.\-\~@%])(?:\~/' . $seg . '+(?:/' . $seg . '+)*|/(?:' . $seg . '+/)+' . $seg . '+)' . $nix . '~u',
    ];
}

function co_catalog_url_trim_v1(string $url): ?array
{
    $p = parse_url($url);
    if (!is_array($p) || !in_array(strtolower((string)($p['scheme'] ?? '')), ['http', 'https'], true) || ($p['host'] ?? '') === '') return null;
    $host = strtolower((string)$p['host']);
    $base = strtolower((string)$p['scheme']) . '://' . $host . (isset($p['port']) ? ':' . (int)$p['port'] : '');
    $path = (string)($p['path'] ?? '');
    if (isset(CO_CATALOG_HOOK_HOSTS[$host])) {
        $prefix = CO_CATALOG_HOOK_HOSTS[$host];
        $out = $prefix !== '' && str_starts_with(strtolower($path), $prefix) ? $base . $prefix : $base;
        return ['key' => mb_substr(strtolower($out), 0, 255), 'name' => mb_substr($out, 0, CO_CATALOG_NAME_MAX)];
    }
    $segs = [];
    foreach (explode('/', trim($path, '/')) as $seg) {
        if ($seg === '') continue;
        $segs[] = co_catalog_seg_random(rawurldecode($seg)) ? '…' : $seg;
    }
    $out = $base . ($segs ? '/' . implode('/', $segs) : '');
    // the filter of п. 4.2 runs on the WHOLE form that is kept, before it is cut to the length of the columns (a token after character 120 is still a token)
    if (co_catalog_secret($out) !== null) return null;
    return ['key' => mb_substr(mb_strtolower($out, 'UTF-8'), 0, 255), 'name' => mb_substr($out, 0, CO_CATALOG_NAME_MAX)];
}

function co_catalog_addr_end_v1(string $a): string
{
    while ($a !== '') {
        $c = substr($a, -1);
        if (str_contains('.,;:!?*_\'"»>', $c)) {
            $a = substr($a, 0, -1);
        } elseif (($c === ')' && substr_count($a, '(') < substr_count($a, ')')) || ($c === ']' && substr_count($a, '[') < substr_count($a, ']')) || $c === '}') {
            $a = substr($a, 0, -1);
        } else {
            break;
        }
    }
    return $a;
}

function co_catalog_last_seg_v1(string $path): string
{
    $parts = preg_split('~[\\\\/]~', $path) ?: [$path];
    return (string)end($parts);
}
