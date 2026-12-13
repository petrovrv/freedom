<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// Pure regression tests: no database, network, model or private content.
declare(strict_types=1);
require __DIR__ . '/../web/agent/catalog-extract-lib.php';
$failed = 0;
$check = static function (string $name, $actual, $expected) use (&$failed): void {
    $pass = $actual === $expected;
    if (!$pass) $failed++;
    echo ($pass ? 'ok ' : 'FAIL ') . $name . "\n";
    if (!$pass) echo json_encode(['actual'=>$actual, 'expected'=>$expected], JSON_UNESCAPED_SLASHES), "\n";
};
$cases = [
    'markdown URL label' => ['[https://example.org/a](https://www.example.org/a)', '[https://example.org/a](https://www.example.org/a)'],
    'different label and destination' => ['[https://one.example.org/a](https://two.example.org/b)', '[https://one.example.org/a](https://two.example.org/b)'],
    'trim both queries' => ['[https://example.org/a?q=1](https://example.org/b?q=2)', '[https://example.org/a](https://example.org/b)'],
    'schemeless label' => ['[example.org/a](https://example.org/b)', '[https://example.org/a](https://example.org/b)'],
    'balanced URL parentheses' => ['See https://example.org/wiki/Item_(one).', 'See https://example.org/wiki/Item_(one).'],
    'IPv6 URL' => ['[https://[::1]/a](https://[::1]/b)', '[https://[::1]/a](https://[::1]/b)'],
    'private path still masked' => ['File C:/Private/notes/report.pdf', 'File …/report.pdf'],
    'secret query removed' => ['[https://example.org/a?token=private](https://example.org/b?token=private)', '[https://example.org/a](https://example.org/b)'],
];
foreach ($cases as $name => [$input, $expected]) $check($name, co_catalog_sanitize($input), $expected);
$input = '[https://one.example.org/a](https://two.example.org/b)';
$extracted = co_catalog_extract($input, 0, mb_strlen($input), 'owner');
$check('two independent extracted URLs', array_column($extracted['cands'], 'name'), ['https://one.example.org/a','https://two.example.org/b']);
foreach (['~/.local/share', 'C:/cache.ext/folder', 'C:\\cache.ext\\folder', '~/.cache.v1/folder', 'C:/cache.ext-old/folder', 'C:/cache.ext.v1/folder'] as $path) {
    $result = co_catalog_extract($path, 0, mb_strlen($path), 'owner');
    $check('directory is not a file: '.$path, array_column($result['cands'], 'name'), []);
}
$path = '~/.local/share/report.pdf';
$result = co_catalog_extract($path, 0, mb_strlen($path), 'owner');
$check('file after dotted directory', array_column($result['cands'], 'name'), ['report.pdf']);
foreach (['C:/Docs/report.pdf.', '/home/demo/report.pdf.'] as $path) {
    $result = co_catalog_extract($path, 0, mb_strlen($path), 'owner');
    $check('sentence punctuation after path: '.$path, array_column($result['cands'], 'name'), ['report.pdf']);
}
$adjacent = '[https://one.example.org/a](https://two.example.org/b)[https://three.example.org/c](https://four.example.org/d)';
$check('adjacent Markdown links', co_catalog_sanitize($adjacent), $adjacent);
$result = co_catalog_extract($adjacent, 0, mb_strlen($adjacent), 'owner');
$check('four independent adjacent URLs', array_column($result['cands'], 'name'), ['https://one.example.org/a', 'https://two.example.org/b', 'https://three.example.org/c', 'https://four.example.org/d']);
exit($failed ? 1 : 0);
