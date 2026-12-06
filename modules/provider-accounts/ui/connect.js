// SPDX-License-Identifier: AGPL-3.0-or-later
// Connect page of provider-accounts (0.2.0): a person connects their own Google account from any device. The page asks
// the home server (through home-relay, sealed) for the consent address, sends the whole window to Google, and Google sends
// it back here (/x/provider-accounts/connect?code=...&state=...); the code goes sealed to the home server, which exchanges
// it with the verifier and the client secret it alone holds. Query: want=calendar.read,calendar.write preselects rights.
'use strict';
const $ = id => document.getElementById(id);
const RU = /^(ru|uk|be)/i.test(navigator.language || '');
const T = RU ? {
  title: 'Аккаунты', checking: 'Проверяю подключение…', saving: 'Сохраняю доступ на домашнем сервере…',
  connect: 'Подключить Google', add: 'Добавить доступ', reconnect: 'Подключить заново', capsTitle: 'Что разрешить', connected: 'Google подключён: ',
  none: 'Google ещё не подключён.', done: 'Готово. Доступ сохранён на домашнем сервере: ', refused: 'Не разрешено: ',
  close: 'Эту вкладку можно закрыть и вернуться в приложение.', granted: 'уже разрешено',
  hint: 'Google покажет окно входа. Войдите своим аккаунтом и отметьте все галочки.',
  unverified: 'Если Google напишет «приложение не проверено», нажмите «Дополнительно» → «Перейти».',
  caps: {'mail.read': 'Читать почту', 'mail.modify': 'Сортировать почту (метки, прочитано)', 'mail.compose': 'Черновики писем',
    'mail.send': 'Отправлять письма', 'calendar.read': 'Видеть календарь', 'calendar.write': 'Создавать и менять события',
    'drive.appfiles': 'Файлы, созданные приложениями', 'contacts.read': 'Контакты'},
  errors: {not_paired: 'Домашний сервер ещё не связан с вашим окружением: это делает хозяин (relayctl pair).',
    offline: 'Домашний сервер сейчас не отвечает. Повторите позже.', not_served: 'Домашний сервер ещё не умеет подключать аккаунты (accountctl deploy).',
    web_not_set_up: 'Вход с любого устройства ещё не настроен: хозяин выполняет accountctl web-client.',
    not_expected: 'Хозяин ещё не записал, какой аккаунт Google ваш (accountctl expect). Попросите его.',
    not_bound: 'Аккаунт на домашнем сервере принадлежит другому окружению.', wrong_account: 'Вы вошли другим аккаунтом Google, не тем, что записан для вас. Повторите и выберите свой.',
    scopes_lost: 'В окне Google были сняты галочки, которые уже были разрешены раньше. Повторите и отметьте все.',
    no_consent: 'Эта ссылка уже использована или устарела. Нажмите кнопку ещё раз.', expired: 'Вход занял больше 15 минут. Нажмите кнопку ещё раз.',
    access_denied: 'Вы не разрешили доступ в окне Google.', no_refresh_token: 'Google не выдал постоянный доступ. Повторите.',
    too_many: 'Слишком много попыток за час. Повторите позже.', timeout: 'Сервер не успел ответить.', changed: 'Пока шёл вход, аккаунт изменился. Повторите.',
    service_down: 'Служба аккаунтов на домашнем сервере не запущена.', page_action_not_enabled: 'Домашний сервер ещё не обновлён (accountctl deploy).'},
  failed: 'Не получилось: ', retry: 'Повторить'
} : {
  title: 'Accounts', checking: 'Checking the connection…', saving: 'Saving the access on your home server…',
  connect: 'Connect Google', add: 'Add access', reconnect: 'Connect again', capsTitle: 'What to allow', connected: 'Google connected: ',
  none: 'Google is not connected yet.', done: 'Done. The access is saved on your home server: ', refused: 'Not allowed: ',
  close: 'You can close this tab and go back to the app.', granted: 'already allowed',
  hint: 'Google shows its sign-in. Sign in with your own account and tick every box.',
  unverified: 'If Google says the app is not verified, choose Advanced → Go to the app.',
  caps: {'mail.read': 'Read mail', 'mail.modify': 'Sort mail (labels, read state)', 'mail.compose': 'Mail drafts', 'mail.send': 'Send mail',
    'calendar.read': 'See the calendar', 'calendar.write': 'Create and change events', 'drive.appfiles': 'Files made by the apps',
    'contacts.read': 'Contacts'},
  errors: {not_paired: 'The home server is not linked to your environment yet; the owner does that (relayctl pair).',
    offline: 'The home server does not answer right now. Try again later.', not_served: 'The home server cannot connect accounts yet (accountctl deploy).',
    web_not_set_up: 'Connecting from any device is not set up yet; the owner runs accountctl web-client.',
    not_expected: 'The owner has not recorded which Google account is yours yet (accountctl expect). Ask them.',
    not_bound: 'The account on the home server belongs to another environment.', wrong_account: 'You signed in with another Google account than the one recorded for you. Try again and pick yours.',
    scopes_lost: 'Boxes that were allowed before were unticked in the Google window. Try again and tick all of them.',
    no_consent: 'This link was used already or is too old. Press the button again.', expired: 'The sign-in took longer than 15 minutes. Press the button again.',
    access_denied: 'Access was not allowed in the Google window.', no_refresh_token: 'Google gave no lasting access. Try again.',
    too_many: 'Too many attempts this hour. Try again later.', timeout: 'The server did not answer in time.', changed: 'The account changed during the sign-in. Try again.',
    service_down: 'The account service of the home server is not running.', page_action_not_enabled: 'The home server is not updated yet (accountctl deploy).'},
  failed: 'It did not work: ', retry: 'Try again'
};
let st = null, relay = null, params = {}, acc = null;

function say(text, cls) { const s = $('state'); s.textContent = text; s.className = cls || ''; }
function why(err) { const c = String((err && err.message) || err || ''); return T.errors[c] || T.failed + c; }
function theme(ctx) { document.documentElement.dataset.theme = ['light', 'dark'].includes(ctx.theme) ? ctx.theme : ''; }

async function link() {
  const s = await coExt.call('acct_status', {});
  if (s.error) throw new Error(s.error);
  if (!s.paired) throw new Error('not_paired');
  if (!s.online) throw new Error('offline');
  if (!s.served) throw new Error('not_served');
  if (!relay || !st || st.env !== s.env) relay = HomeRelay((op, args, opts) => coExt.call(op, args, opts), {env: s.env, module: 'provider-accounts', op: 'acct_call'});
  st = s;
}
const call = (action, args) => relay.call(action, args, st.pub, 25000);
const wait = ms => new Promise(r => setTimeout(r, ms));

function render(note) {
  const granted = new Set(acc.capabilities || []);
  const want = new Set(String(params.want || '').split(',').map(x => x.trim()).filter(x => (acc.known || []).includes(x)));
  if (!want.size && !granted.size) ['calendar.read'].forEach(x => (acc.known || []).includes(x) && want.add(x));
  say(acc.connected ? T.connected + acc.account : T.none, acc.connected ? 'ok' : '');
  const list = $('caps-list');
  list.replaceChildren();
  for (const cap of acc.known || []) {
    const row = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox'; box.value = cap;
    box.checked = granted.has(cap) || want.has(cap);
    box.disabled = granted.has(cap) || !acc.web;
    row.append(box, document.createTextNode(' ' + (T.caps[cap] || cap) + (granted.has(cap) ? ' (' + T.granted + ')' : '')));
    list.append(row);
  }
  $('caps-title').textContent = T.capsTitle;
  $('caps').hidden = false;
  const go = $('go');
  const update = () => {
    const missing = [...list.querySelectorAll('input')].some(b => b.checked && !granted.has(b.value));
    // reconnect: everything is asked again (a grant revoked at Google still looks granted on the home server)
    go.dataset.reconnect = !missing ? '1' : '';
    go.hidden = !acc.web || (!missing && !acc.connected);
    go.textContent = missing ? (acc.connected ? T.add : T.connect) : T.reconnect;
    go.className = missing || params.reconnect === '1' ? '' : 'plain';
  };
  list.onchange = update;
  update();
  $('note').textContent = note || (acc.web ? T.hint + ' ' + T.unverified : T.errors.web_not_set_up);
}

async function refresh(note) {
  acc = await call('status', {provider: 'google'});
  render(note);
}

async function connect() {
  const go = $('go');
  go.disabled = true;
  try {
    const want = [...$('caps-list').querySelectorAll('input')].filter(b => b.checked).map(b => b.value);
    const res = await call('start', {provider: 'google', want, reconnect: go.dataset.reconnect === '1'});
    if (res.already) { await refresh(); return; }
    if (typeof res.url !== 'string' || !res.url.startsWith('https://accounts.google.com/')) throw new Error('bad_answer');
    coExt.navigate(res.url, 'self');
  } catch (err) {
    say(why(err), 'err');
  } finally {
    go.disabled = false;
  }
}

async function finish() {
  say(T.saving);
  let res = null, err = null;
  try {
    res = await call('finish', {provider: 'google', state: String(params.state), code: String(params.code)});
  } catch (e) { err = e; }
  if (res) {
    acc = await call('status', {provider: 'google'});
    render();
    const refused = (res.refused || []).map(c => T.caps[c] || c);
    say(T.done + res.account + (refused.length ? '. ' + T.refused + refused.join(', ') : ''), refused.length ? '' : 'ok');
    $('note').textContent = T.close;
    return;
  }
  // a slow answer may still have been saved: look before saying it failed
  if (err && err.message === 'timeout') await wait(4000);
  await refresh();
  say(why(err), 'err');
}

async function main(ctx) {
  theme(ctx);
  params = ctx.params || {};
  $('title').textContent = T.title;
  document.title = T.title;
  $('go').onclick = connect;
  say(T.checking);
  try {
    await link();
    if (params.error) { await refresh(); say(why(new Error(params.error === 'access_denied' ? 'access_denied' : params.error)), 'err'); return; }
    if (params.code && params.state) { await finish(); return; }
    await refresh();
  } catch (err) {
    say(why(err), 'err');
    const again = document.createElement('button');
    again.className = 'plain'; again.type = 'button'; again.textContent = T.retry;
    again.onclick = () => { again.remove(); main(ctx); };
    $('state').append(' ', again);
  }
}

coExt.ready.then(ctx => {
  main(ctx);
  coExt.on('context', next => theme(next));
});
