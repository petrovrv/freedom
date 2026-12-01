// SPDX-License-Identifier: AGPL-3.0-or-later
// Message card of a WhatsApp draft (ui.messageCard "draft", whatsapp 0.6.0): `[[card whatsapp/draft id=<id>]]` in an agent
// answer. The agent only filed the draft (app action wa_draft_create); the person edits recipient, text and purpose here and
// clicks Send: the keeper at home holds it 10 s (Cancel), then the home PC sends it through the workbench's own WhatsApp
// account (tool whatsapp-agent). The person's personal WhatsApp is never used. An unclear result is `unknown` and never retried.
// 0.7.0: the draft is never on the site: every call is sealed end to end to the keeper on the home server (module home-relay,
// ui/relay.js); the site carries ciphertext only.
(() => {
'use strict';
const $ = id => document.getElementById(id);
const fields = ['to', 'text', 'purpose'];
const messages = {conflict: 'Черновик изменён в другом месте: загрузите заново', not_found: 'Черновик не найден (удалён или устарел)',
  owner_only: 'Отправка доступна только владельцу', tainted_chat: 'Чат читал подозрительный текст: черновик не создан', not_a_draft: 'Сообщение уже в очереди или отправлено', not_queued: 'Сообщение уже не в очереди',
  too_late: 'Уже поздно: сообщение передано на отправку', no_recipient: 'Укажите, кому', empty_text: 'Текст пустой',
  too_many_drafts: 'Слишком много черновиков', bad_id: 'Метка черновика повреждена', person_only: 'Отправляет только человек',
  offline: 'Домашний сервер не отвечает: черновик хранится там, повторите позже', not_paired: 'Домашний сервер ещё не подключён к этому окружению',
  not_served: 'Домашний сервер не обслуживает карточки WhatsApp', not_bound: 'Хранитель черновиков принадлежит другому окружению',
  timeout: 'Сервер не успел ответить', bad_request: 'Не удалось прочитать запрос', worker_error: 'Ошибка хранителя черновиков',
  no_webcrypto: 'Шифрование недоступно в этом браузере', busy: 'Слишком много запросов, повторите', 'unknown action': 'Хранитель не знает такой операции'};
let id = '', d = null, ticket = 0, timer = 0, tick = 0, busy = false;
let edits = 0, saved = 0;  // typed edits and the edit count the server has: newer edits are never overwritten by a save's answer

function fit() { requestAnimationFrame(() => coExt.size(0, Math.min(700, document.body.scrollHeight + 4), false)); }
function theme(ctx) { document.documentElement.dataset.theme = ['light', 'dark'].includes(ctx.theme) ? ctx.theme : ''; }
function say(text, cls) { const s = $('state'); s.textContent = text; s.className = cls || ''; fit(); }
const errText = e => messages[e && e.message] || 'Не удалось выполнить: ' + (e && e.message || 'ошибка связи');
// The draft lives at the keeper on the home server: sealed calls through the person's relay worker. relay.js keeps one
// peer key, so the calls run one after another (queue); the worker's status (its public key) is refreshed every 30 s
// and after any failure.
let relay = null, worker = null, workerAt = 0, queue = Promise.resolve();
async function ready() {
  if (worker && Date.now() - workerAt < 30000) return;
  const fresh = await coExt.call('wa_draft_status', {});
  if (!fresh || fresh.error) throw new Error(fresh && fresh.error || 'offline');
  if (!fresh.paired) throw new Error('not_paired');
  if (!fresh.online) throw new Error('offline');
  if (!worker || fresh.env !== worker.env || fresh.pub !== worker.pub) relay = null;
  worker = fresh; workerAt = Date.now();
  if (!relay) relay = HomeRelay((o, a, opts) => coExt.call(o, a, opts), {env: worker.env, module: 'whatsapp', op: 'wa_draft_call'});
}
function op(name, args) {
  const task = queue.catch(() => {}).then(async () => {
    await ready();
    try { return await relay.call(name, {id, ...args}, worker.pub); }
    catch (e) { if (!messages[e.message] || ['offline', 'timeout', 'not_served', 'bad_request'].includes(e.message)) workerAt = 0; throw e; }
  });
  queue = task.catch(() => {});
  return task;
}

function show(v) {
  d = v;
  const open = v.state === 'draft';
  $('form').hidden = !['draft', 'queued', 'sending'].includes(v.state);  // a final state keeps no text on the server
  for (const f of fields) { if (edits === saved || !open) $(f).value = v[f]; $(f).disabled = !open || busy; }
  $('send').hidden = !open; $('send').disabled = busy;
  $('discard').hidden = !open; $('discard').disabled = busy;
  $('cancel').hidden = v.state !== 'queued';
  $('cancel').disabled = busy;
  const to = v.to ? ' → ' + v.to : '';
  clearInterval(tick);
  if (open && v.reason) say('Не отправлено: ' + v.reason + '. В WhatsApp ничего не передано, черновик сохранён — нажмите «Отправить» ещё раз.', 'err');
  else if (open) say('Черновик: правьте здесь, отправляете вы сами. Уйдёт от ассистента, не с вашего номера.');
  else if (v.state === 'queued') {
    const until = Date.now() + v.undo * 1000;
    const paint = () => {
      const left = Math.ceil((until - Date.now()) / 1000);
      if (left > 0) say('Отправится через ' + left + ' с' + to + ' — можно отменить', 'wait');
      else { $('cancel').hidden = true; say('В очереди на отправку' + to + ' (уйдёт в течение минуты)', 'wait'); }
    };
    paint(); tick = setInterval(paint, 500);
  } else if (v.state === 'sending') say('Отправляется' + to + '…', 'wait');
  else if (v.state === 'sent') say('Отправлено' + (v.sentTo ? ' → ' + v.sentTo + (v.sentTo !== v.to ? ' (вы указали «' + v.to + '»)' : '') : to) + ' · ' + new Date(v.sentAt * 1000).toLocaleString());
  else if (v.state === 'failed') say('Не отправлено' + to + ': ' + (v.reason || 'ошибка') + '. Отказ был до отправки, в WhatsApp ничего не передано; можно создать новый черновик.', 'err');
  else if (v.state === 'unknown') say('Неясно, ушло ли сообщение' + to + ' (' + (v.reason || 'нет ответа') + '). Проверьте чат аккаунта ассистента в WhatsApp: сообщение могло уйти. Повторно не отправляется и нового черновика не предлагаем, пока вы не проверили.', 'err');
  else if (v.state === 'discarded') say('Черновик удалён.');
  const live = ['queued', 'sending'].includes(v.state);
  clearTimeout(timer);
  if (live) timer = setTimeout(load, v.state === 'queued' && v.undo > 0 ? 2500 : 5000);
  fit();
}

async function load() {
  const mine = ++ticket;
  try {
    const v = await op('wa_draft_get', {});
    if (mine === ticket) show(v);
  } catch (e) { if (mine === ticket) { say(errText(e), 'err'); $('reload').hidden = false; fit(); } }
}

async function save() {
  const mark = edits;  // what was typed up to now; later typing stays "unsaved"
  const v = await op('wa_draft_save', {rev: d.rev, to: $('to').value, text: $('text').value, purpose: $('purpose').value});
  saved = mark; d = v; return v;
}
// server calls run one after another; a save (quiet) never disables a button, so a click on Send is never lost, and Send
// itself saves whatever is not saved yet before it sends the revision it just got
let chain = Promise.resolve();
function act(fn, quiet = false) { chain = chain.then(() => run(fn, quiet)); return chain; }
async function run(fn, quiet) {
  if (!quiet) { busy = true; clearTimeout(timer); for (const b of ['send', 'discard', 'cancel']) $(b).disabled = true; }
  try { show(await fn()); if (!quiet) { busy = false; show(d); } }
  catch (e) {
    busy = false;
    if (['conflict', 'not_found', 'not_a_draft'].includes(e.message)) $('reload').hidden = false;
    await load(); say(errText(e), 'err');
  }
}
async function flush() {
  let v = d;
  for (let i = 0; i < 3 && edits !== saved && d.state === 'draft'; i++) v = await save();
  if (edits !== saved) throw new Error('conflict');
  return v;
}

for (const f of fields) $(f).addEventListener('input', () => { edits++; });
for (const f of fields) $(f).addEventListener('change', () => { if (d && d.state === 'draft' && edits !== saved) act(() => d.state === 'draft' && edits !== saved ? save() : d, true); });
$('send').addEventListener('click', () => act(async () => { if (d.state !== 'draft') return d; const v = await flush(); return op('wa_draft_send', {rev: v.rev}); }));
$('cancel').addEventListener('click', () => act(() => d.state === 'queued' ? op('wa_draft_cancel', {}) : d));
$('discard').addEventListener('click', () => act(() => d.state === 'draft' ? op('wa_draft_discard', {}) : d));
$('reload').addEventListener('click', () => { saved = edits; $('reload').hidden = true; load(); });

coExt.ready.then(ctx => {
  theme(ctx); coExt.on('context', theme);
  id = String(ctx.card && ctx.card.id || '');
  if (!/^[A-Za-z0-9]{12,32}$/.test(id)) return say(messages.bad_id, 'err');
  load();
}).catch(e => say(errText(e), 'err'));
window.addEventListener('pagehide', () => { clearTimeout(timer); clearInterval(tick); ticket++; });
})();
