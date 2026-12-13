<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
declare(strict_types=1);

const CO_BATCH_READ_OPS = ['members', 'app_events', 'family_state', 'modules_list', 'watchers_list', 'executors', 'activity', 'inbox', 'folder_get', 'own_widgets', 'look_get', 'projects', 'models_list', 'webdev_mine', 'shares_get', 'templates_get', 'chats', 'desk_get', 'followup_list', 'events', 'job_events', 'job_get', 'recent_chats'];

// Host dispatch precedes member dispatch in db.php; a module must never shadow these names in a batch.
const CO_BATCH_HOST_OPS = ['put', 'stats', 'shas', 'append_event', 'chat_read', 'find_chats', 'family_chats', 'family_post',
    'job_claim', 'job_drive_claim', 'job_post_events', 'job_result', 'job_reject', 'followup_ack', 'executor_put',
    'executors_host', 'host_event', 'dossier_host', 'browser_settings', 'webdev_list', 'webdev_call_put', 'webdev_call_get',
    'relay_devices_put', 'relay_devices', 'relay_call_put', 'relay_call_get', 'relay_claim', 'relay_result', 'relay_cancel',
    'relay_token', 'sandbox_put', 'sandbox_list', 'modules_host', 'app_list', 'app_action', 'app_action_status',
    'app_relay_status', 'app_relay_call', 'app_relay_propose', 'app_relay_result', 'catalog_job_list', 'obj_job_get',
    'obj_job_about', 'obj_job_search', 'models_host', 'model_register', 'model_unregister', 'subtask_spawn', 'subtask_poll'];

/** Each dispatch uses the ordinary session handler, including all of its access checks. */
function co_batch_run(mixed $calls, callable $allowed, callable $dispatch): array
{
    if (!is_array($calls) || !array_is_list($calls) || count($calls) < 1 || count($calls) > 25) {
        throw new InvalidArgumentException('batch needs 1..25 calls');
    }
    $results = [];
    foreach ($calls as $call) {
        if (!is_array($call) || !is_string($call['op'] ?? null) || $call['op'] === 'batch'
            || isset($call['gz']) || in_array($call['op'], CO_BATCH_HOST_OPS, true)) {
            $results[] = ['status' => 400, 'body' => ['error' => 'batch_op_not_allowed']];
            continue;
        }
        $previous = CoJsonResponse::$capture;
        CoJsonResponse::$capture = true;
        try {
            if (!$allowed($call['op'])) co_json(400, ['error' => 'batch_op_not_allowed']);
            $dispatch($call);
            $results[] = ['status' => 500, 'body' => ['error' => 'server_error']];
        } catch (CoJsonResponse $r) {
            $results[] = ['status' => $r->status, 'body' => $r->body];
        } catch (InvalidArgumentException $e) {
            $results[] = ['status' => 400, 'body' => ['error' => 'bad_request', 'detail' => $e->getMessage()]];
        } catch (Throwable $e) {
            if (!$e instanceof CoDbConnectFailure) error_log('batch item failed: ' . get_class($e));
            $results[] = ['status' => 500, 'body' => ['error' => 'server_error']];
        } finally {
            CoJsonResponse::$capture = $previous;
        }
    }
    return ['results' => $results];
}
