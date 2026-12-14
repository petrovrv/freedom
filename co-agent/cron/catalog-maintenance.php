<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
declare(strict_types=1);
require_once __DIR__ . '/boot.php';
require_once CO_AGENT_WEB . '/db-lib.php';
require_once CO_AGENT_WEB . '/catalog-lib.php';

// Local operator CLI only, never HTTP. Defaults to a read-only, bounded reaudit page.
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
$args = getopt('', ['env:', 'mode:', 'id:', 'after:', 'limit:', 'by:', 'reason:', 'apply', 'all']);
$in = $args;
unset($in['env'], $in['all']);
$in['apply'] = array_key_exists('apply', $args);
if (isset($in['limit'])) $in['limit'] = ctype_digit((string)$in['limit']) ? (int)$in['limit'] : 0;
do {
    $result = co_catalog_maintenance(co_db(), (string)($args['env'] ?? ''), $in);
    echo json_encode($result, JSON_UNESCAPED_SLASHES), "\n";
    if (!$result['ok']) exit(1);
    $in['after'] = $result['next'];
} while (array_key_exists('all', $args) && $result['next'] !== null);
