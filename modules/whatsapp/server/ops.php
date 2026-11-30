<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
// Server entry of the module whatsapp: the handlers modules-lib.php calls.
//   host: wa_ask, wa_answer - the WhatsApp service on the home PC (host key) puts a contact's message into the chosen
//         chat as an isolated job and reads the answer it sends back
//   user: wa_status - the tray chip: is the service alive (heartbeat of wa_pushes), are my pushes on
//   host: wa_pushes - the same service fetches copies of the pushes of the envs it writes to on WhatsApp
//   user: wa_draft_create (agent action, only keeps a draft), wa_draft_get/save/send/cancel/discard (the card page, the
//         person's clicks) and host: wa_outbox, wa_outbox_done (home PC sends what is due) - see whatsapp-draft.php
//   notify: push - copies of the server's pushes for those envs (state/modules/whatsapp/pushes.json);
//           status - whether the service writes pushes to an env now (core push.php op=channels)
declare(strict_types=1);

require_once __DIR__ . '/whatsapp-lib.php';
require_once __DIR__ . '/whatsapp-draft.php';

$coWaSafe = static function (callable $f): array {
    try {
        return $f();
    } catch (InvalidArgumentException $e) {
        return ['error' => $e->getMessage()];
    }
};

return [
    'user' => [
        'wa_status' => static fn(array $c, array $in): array => co_wa_status($c),
        'wa_draft_create' => static fn(array $c, array $in): array => $coWaSafe(static fn(): array => co_wa_draft_create($c, $in)),
        'wa_draft_get' => static fn(array $c, array $in): array => $coWaSafe(static fn(): array => co_wa_draft_get($c, $in)),
        'wa_draft_save' => static fn(array $c, array $in): array => $coWaSafe(static fn(): array => co_wa_draft_save($c, $in)),
        'wa_draft_send' => static fn(array $c, array $in): array => $coWaSafe(static fn(): array => co_wa_draft_send($c, $in)),
        'wa_draft_cancel' => static fn(array $c, array $in): array => $coWaSafe(static fn(): array => co_wa_draft_cancel($c, $in)),
        'wa_draft_discard' => static fn(array $c, array $in): array => $coWaSafe(static fn(): array => co_wa_draft_discard($c, $in)),
    ],
    'push' => [],
    'host' => [
        'wa_ask' => static fn(array $c, array $in): array => $coWaSafe(static fn(): array => co_wa_ask($c['db'], $in)),
        'wa_answer' => static fn(array $c, array $in): array => $coWaSafe(static fn(): array => co_wa_answer($c['db'], $in)),
        'wa_pushes' => static fn(array $c, array $in): array => co_wa_pushes($c, $in),
        'wa_outbox' => static fn(array $c, array $in): array => $coWaSafe(static fn(): array => co_wa_outbox($c, $in)),
        'wa_outbox_done' => static fn(array $c, array $in): array => $coWaSafe(static fn(): array => co_wa_outbox_done($c, $in)),
    ],
    'notify' => [
        'whatsapp' => ['push' => static fn(array $c, array $in) => co_wa_push_hook($c, $in),
            'status' => static fn(array $c, array $in): array => co_wa_push_status($c, $in)],
    ],
];
