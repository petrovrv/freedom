// SPDX-License-Identifier: AGPL-3.0-or-later
(() => {
'use strict';
const $ = id => document.getElementById(id);
const names = {INBOX:'Входящие', STARRED:'Помеченные', IMPORTANT:'Важные', SENT:'Отправленные', DRAFT:'Черновики', SPAM:'Спам', TRASH:'Корзина', ALL:'Вся почта'};
const privateNote = 'Письмо с кодом входа или ссылкой для сброса пароля — содержимое не хранится';
let st = {}, relay, queue = Promise.resolve(), timer, statusTicket = 0, listTicket = 0, readTicket = 0;
let label = 'INBOX', query = '', labels = [], threads = [], next = null, selected = -1, listBusy = false, initialized = false;
// 0.12.0 correspondence of chats: the chats that have threads here, and the chat shown as a folder (null: a label)
let chats = [], chatView = null;
// 0.14.0: the viewer next to a chat opened from its folder (ui/chat-part.js): "Почта t-<thread>" / "Почта c" show the
// correspondence of that chat, the first with that thread open
let pendingThread = null, wanted = null;
// The folder embeds this same reader/composer, but never falls back to the whole mailbox.
let folderMode = false, folderChat = null, folderDirty = false;
// 0.17.0 message card (ext/1 ui.messageCard): this same composer for one Gmail draft named by the agent's answer. Each
// write carries the draft's revision (its Gmail message id): a draft changed or removed in Gmail or ✉ is never overwritten,
// deleted or sent from here. A draft gone without a send from here is shown as gone, never as sent.
let cardMode = false, cardId = '', cardDraft = '', cardTimer = 0, cardTicket = 0, wantDraft = '';
function folderOf(ctx) {
  const c = ctx.chat;
  return c && typeof c.chatId === 'string' && c.chatId && typeof c.projectId === 'string' && c.projectId
    ? {chat: c.chatId, project: c.projectId, title: c.title || 'Переписка чата'} : null;
}
// the chats with threads also give the counts of the Correspondence part of their folders in CO (ext/1 chat.partCounts)
function reportCounts(list) {
  coExt.req('chat.partCounts', {part: 'correspondence', counts: Object.fromEntries(list.map(c => [c.chat, Math.max(0, Number(c.threads) || 0)]))}).catch(() => {});
}
function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}
function button(text, action) { const b = el('button', '', text); b.type = 'button'; b.addEventListener('click', action); return b; }
function theme(ctx) { document.documentElement.dataset.theme = ['dark','light'].includes(ctx.theme) ? ctx.theme : ''; }
function title(n) { coExt.title('Почта' + (n > 0 ? ' (' + n + ')' : '')); }
// The letter and the list are panes of one page, not steps of history: the page runs in a sandboxed frame (opaque
// origin) where a history traversal reloads the frame, and the shell closes a frame that reloaded itself (0.11.1 put
// the letter into history - "← ", Esc and "В архив" closed the whole app). "←", Esc and "u" return to the list; Back of
// the browser or of Android leaves the app (the shell's own entry). The header button is "←" only in a letter; in the
// list it shows the folders (🗂) - leaving the app is the shell's "← Chats".
function pane(name) {
  closeAI();
  document.body.dataset.pane = name; $('link-bar').hidden = true;
  const b = $('back');
  b.textContent = name === 'reader' ? '←' : '🗂';
  b.hidden = folderMode && name !== 'reader';
  b.setAttribute('aria-label', name === 'reader' ? 'К списку писем' : name === 'labels' ? 'Скрыть папки' : 'Папки');
}
// Esc in a letter (outside a text field) goes to the list; in the list it is left to the shell (= leave the app)
document.addEventListener('keydown', e => {
  if (aiMenu) return;
  if (e.key !== 'Escape' || document.body.dataset.pane !== 'reader' || !$('composer').hidden || !$('link-bar').hidden) return;
  if (e.composedPath().some(n => n.matches?.('input,textarea,select,[contenteditable="true"]'))) return;
  e.preventDefault(); e.stopPropagation(); back();
}, true);
function error(target, err, retry) {
  const messages = {offline:'Домашний сервер не отвечает', timeout:'Сервер не успел ответить', not_paired:'Почта ещё не подключена', not_served:'Домашний сервер не обслуживает почту', not_bound:'Ящик на домашнем сервере принадлежит другому окружению', bad_request:'Не удалось прочитать запрос', worker_error:'Не удалось получить почту', no_webcrypto:'Шифрование недоступно в этом браузере', busy:'Слишком много запросов, повторите'};
  target.replaceChildren(el('span', '', messages[err.message] || 'Не удалось загрузить почту'), button('Повторить', retry));
}
// Serialize calls: relay.js holds a mutable peer key. Do not rotate it mid-response.
function call(action, args) {
  const env = st.env, active = relay;
  const task = queue.catch(() => {}).then(() => {
    if (env !== st.env || active !== relay) throw new Error('not_paired');
    if (!st.paired) throw new Error('not_paired');
    if (!st.online) throw new Error('offline');
    return active.call(action, args, st.pub);
  });
  queue = task.catch(() => {});
  return task;
}
function reset() {
  closeAI();
  listTicket++; readTicket++; initialized = false; listBusy = false;
  threads = []; labels = []; next = null; selected = -1; chats = []; chatView = null;
  $('labels').replaceChildren(); $('threads').replaceChildren(); $('list-note').replaceChildren(); $('more').hidden = true;
  $('reading').replaceChildren(el('p', 'empty', 'Выберите письмо')); $('link-bar').hidden = true;
}
async function status() {
  clearTimeout(timer);
  const ticket = ++statusTicket;
  try {
    const fresh = await coExt.call('mail_status', {});
    if (ticket !== statusTicket) return;
    if (fresh.error) throw new Error(fresh.error);
    const changed = fresh.env !== st.env || fresh.account !== st.account;
    if (changed || !fresh.paired) { reset(); relay = null; }
    st = fresh; title(st.unread);
    if (!st.paired) $('connection').textContent = 'Почта ещё не подключена: хозяин подключает ваш ящик на домашнем сервере.';
    else if (!st.online) error($('connection'), new Error('offline'), status);
    else {
      if (!relay) relay = HomeRelay((op, args, opts) => coExt.call(op, args, opts), {env: st.env, module: 'concierge-mail', op: 'mail_call'});
      $('connection').textContent = st.account || 'Почта подключена';
      if (st.synced) $('connection').append(document.createTextNode(' · Синхронизация: ' + st.synced));
      if (!initialized) {
        initialized = true;
        if (wanted) { chatView = wanted.view; pendingThread = wanted.thread; wanted = null; }
        if (folderMode) chatView = folderChat;
        if (cardMode) loadCard();
        else { overview(); loadList(); resumeOutbox(); if (wantDraft) { openDraft(wantDraft); wantDraft = ''; } }
      }
    }
  } catch (err) {
    if (ticket !== statusTicket) return;
    st = {...st, online:false}; error($('connection'), err, status);
  } finally {
    if (ticket === statusTicket) timer = setTimeout(status, st.online || st.paired === false ? 60000 : 15000);
  }
}
async function overview() {
  if (folderMode) return; // no unrelated folders, counts or pending sends in a chat folder
  const env = st.env, account = st.account;
  try {
    const data = await call('overview', {});
    if (env !== st.env || account !== st.account || !st.paired) return;
    labels = data.labels || []; renderLabels(); title(data.unread); loadChats();
    if (threads.length) renderThreads(); // the label chips need the names, which may come after the list
  } catch (err) { if (env === st.env && account === st.account) error($('labels'), err, overview); }
}
// a label of the person keeps one muted hue (by its id) in the folder list and on the rows; system folders stay grey
function hue(id) { let h = 0; for (const c of String(id)) h = (h * 31 + c.codePointAt(0)) >>> 0; return 'h' + (h % 8); }
function userLabels() { return labels.filter(l => !l.system && !names[l.id]); }
function renderLabels() {
  $('labels').replaceChildren();
  const system = Object.keys(names).map(id => ({id, name:names[id], ...labels.find(l => l.id === id)}));
  const own = new Set(userLabels().map(l => l.id));
  for (const item of [...system, ...userLabels()]) {
    const b = button('', () => { label = item.id; query = ''; chatView = null; $('search').value = ''; renderLabels(); pane('list'); loadList(); });
    const name = el('span', 'name');
    if (own.has(item.id)) name.append(el('span', 'dot ' + hue(item.id)));
    name.append(el('span', '', names[item.id] || item.name));
    b.append(name);
    // only the inbox count is "new for you"; counts of other folders stay grey
    if (item.unread) b.append(el('span', 'small count' + (item.id === 'INBOX' ? ' fresh' : ''), item.unread));
    if (!query && !chatView && item.id === label) b.setAttribute('aria-current', 'page');
    $('labels').append(b);
  }
  // 0.12.0: chats with correspondence - each is a folder of its threads (the mail stays here, the chat only names it)
  if (chats.length) {
    const head = el('h3', 'chats-head', 'Чаты'); head.title = 'Переписка, которую вы положили в чаты CO';
    $('labels').append(head);
    for (const c of chats) {
      const b = button('', () => { chatView = c; query = ''; $('search').value = ''; renderLabels(); pane('list'); loadList(); });
      b.title = c.title;
      const name = el('span', 'name'); name.append(el('span', '', '🗂\uFE0E'), el('span', 'chat-title', c.title));
      b.append(name);
      if (c.unread) b.append(el('span', 'small count', c.unread));
      if (!query && chatView?.chat === c.chat) b.setAttribute('aria-current', 'page');
      $('labels').append(b);
    }
  }
}
async function loadChats() {
  const env = st.env, account = st.account;
  try {
    const data = await call('chats', {});
    if (env !== st.env || account !== st.account) return;
    chats = data.chats || [];
    reportCounts(chats);
    if (chatView) chatView = chats.find(c => c.chat === chatView.chat) || chatView;
    renderLabels();
  } catch (_) { /* the labels already show the error of the connection */ }
}
// open the chat in CO (core service chat.open: the shell moves to the chat; from an app window a new tab)
function openChat(c) { coExt.req('chat.open', {projectId: c.project, chatId: c.chat}).catch(() => note('Не удалось открыть чат')); }
function date(value, full = false) {
  const d = new Date(Number(value)), today = new Date();
  if (Number.isNaN(d.getTime())) return '';
  if (full) return d.toLocaleString('ru-RU');
  if (d.toDateString() === today.toDateString()) return d.toLocaleTimeString('ru-RU', {hour:'2-digit', minute:'2-digit'});
  return d.toLocaleDateString('ru-RU', {day:'numeric', month:'short', ...(d.getFullYear() !== today.getFullYear() ? {year:'numeric'} : {})});
}
// Gmail draft ids: the classic r-123… and the newer s:123… (0.24.1)
const DRAFT_ID = /^(?:[A-Za-z0-9_-]{1,64}|s:[0-9]{1,40})$/;
function sender(raw) { return String(raw).replace(/\s*<[^>]*>\s*$/, '').replace(/^"(.*)"$/, '$1').trim() || String(raw); }
// Drafts are not synced into the store: the folder lists the drafts at the provider (needs the writing consent)
async function loadDrafts(ticket) {
  try {
    const data = await call('compose_gmail_drafts', {limit: 50});
    if (ticket !== listTicket) return;
    $('threads').replaceChildren();
    for (const d of data.drafts || []) {
      const b = button('', () => openDraft(d.draft)); b.className = 'thread';
      const row = el('span', 'row');
      row.append(el('span', 'sender', d.to ? 'Кому: ' + d.to : '(без получателя)'), el('span', 'date', date(d.date)));
      b.append(row, el('span', 'subject', d.subject || '(без темы)'), el('span', 'snippet', d.snippet || ''));
      $('threads').append(b);
    }
    $('list-note').textContent = (data.drafts || []).length ? '' : 'Черновиков нет';
  } catch (err) { if (ticket === listTicket) $('list-note').textContent = writeError(err); }
  finally { if (ticket === listTicket) { listBusy = false; $('more').hidden = true; } }
}
function renderThreads() {
  // a redraw (e.g. the overview arriving) keeps the row the person moved to with j/k or Tab focused;
  // by position: rows are only appended or the list is emptied - remember the thread id if rows ever move in place
  const focused = [...$('threads').children].indexOf(document.activeElement);
  $('threads').replaceChildren();
  threads.forEach((t, index) => {
    const b = button('', () => openThread(index)); b.className = 'thread' + (t.unread ? ' unread' : '');
    b.setAttribute('aria-current', String(index === selected));
    if (!t.sensitive) bindAI(b, async () => {
      const data = await call('thread', {thread:t.thread});
      const messages = data.messages || [];
      const msg = [...messages].reverse().find(m => !m.sensitive && !(m.labels || []).includes('DRAFT'));
      return msg && {...msg, tainted:!!t.tainted || messages.some(m => m.tainted)};
    });
    const row = el('span', 'row'), marks = el('span', 'marks'), tl = t.labels || [];
    if (t.tainted) { const f = el('span', 'flag', '⚠\uFE0E'); f.title = 'read-guard: возможна попытка управлять ИИ'; marks.append(f); }
    if (tl.includes('STARRED')) { const s = el('span', 'star', '★'); s.title = 'Помечено'; marks.append(s); }
    marks.append(el('span', 'date', date(t.date)));
    row.append(el('span', 'sender', (t.from || []).map(sender).join(', ') + (t.count > 1 ? ' (' + t.count + ')' : '')), marks);
    b.append(row, el('span', 'subject', (t.attachments ? '📎 ' : '') + (t.sensitive ? 'Защищённое письмо' : t.subject || '(без темы)')),
      el('span', 'snippet', t.sensitive ? privateNote : t.snippet || ''));
    // the person's labels as chips (not the folder being shown), at most three
    const chips = userLabels().filter(l => tl.includes(l.id) && (query || chatView || l.id !== label)).slice(0, 3);
    const inChats = (t.chats || []).filter(c => c.chat !== chatView?.chat).slice(0, 2);
    if (chips.length || inChats.length) {
      const line = el('span', 'labels-row');
      for (const c of inChats) { const x = el('span', 'lbl in-chat', '🗂\uFE0E ' + c.title); x.title = 'В чате: ' + c.title; line.append(x); }
      for (const l of chips) line.append(el('span', 'lbl ' + hue(l.id), l.name));
      b.append(line);
    }
    $('threads').append(b);
  });
  if (focused >= 0) $('threads').children[focused]?.focus();
}
async function loadList(append = false) {
  closeAI();
  if (folderMode) {
    query = ''; chatView = folderChat;
    if (!chatView) { $('list-note').textContent = 'Нет чата для переписки'; return; }
    folderDirty = false;
  }
  if (append && (listBusy || next === null)) return;
  const ticket = ++listTicket;
  if (!append) { readTicket++; threads = []; next = null; selected = -1; renderThreads(); $('reading').replaceChildren(el('p', 'empty', 'Выберите письмо')); }
  listBusy = true; $('more').hidden = true; $('list-note').textContent = 'Загрузка…';
  $('list-title').textContent = query ? 'Поиск: ' + query : chatView ? '🗂\uFE0E ' + chatView.title : names[label] || labels.find(l => l.id === label)?.name || label;
  const args = query ? {q:query, limit:50} : chatView ? {chat:chatView.chat, limit:50} : {label, limit:50};
  if (append) args.before = next;
  if (!query && !chatView && label === 'DRAFT') return loadDrafts(ticket);
  try {
    const data = await call(query ? 'search' : chatView ? 'chat_threads' : 'list', args);
    if (ticket !== listTicket) return;
    const known = new Set(threads.map(t => t.thread));
    threads.push(...(data.threads || []).filter(t => !known.has(t.thread))); next = data.next ?? null;
    renderThreads(); $('list-note').textContent = threads.length ? '' : chatView ? 'В этом чате писем больше нет' : 'Писем нет';
    if (pendingThread) { const i = threads.findIndex(t => t.thread === pendingThread); pendingThread = null; if (i >= 0) openThread(i); }
  } catch (err) { if (ticket === listTicket) error($('list-note'), err, () => loadList(append)); }
  finally { if (ticket === listTicket) { listBusy = false; $('more').hidden = next === null; } }
}
function showLink(url) {
  $('link-url').value = url; $('copy-note').textContent = ''; $('link-bar').hidden = false;
  $('link-url').focus(); $('link-url').select();
}
// Rebuild an inert allowlist, dropping all email CSS (including obfuscated @import),
// custom elements, SVG/MathML, active controls and resource-bearing attributes.
function bodyHTML(html, host, images = {}) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const allowed = new Set('p div span br hr b strong i em u s del blockquote pre code ul ol li table thead tbody tfoot tr td th h1 h2 h3 h4 h5 h6 a img small sup sub center'.split(' '));
  const drop = new Set('script style iframe frame frameset object embed form link meta base input button textarea select option svg math template noscript video audio source'.split(' '));
  let remote = false;
  function clean(node) {
    if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.textContent);
    if (node.nodeType !== Node.ELEMENT_NODE) return document.createDocumentFragment();
    const tag = node.localName.toLowerCase();
    if (drop.has(tag)) return document.createDocumentFragment();
    const dest = allowed.has(tag) ? el(tag) : document.createDocumentFragment();
    if (tag === 'img') {
      const src = (node.getAttribute('src') || '').trim();
      // A remote picture shows only as the data: copy the home server fetched ("Показать картинки").
      const data = /^(https?:)?\/\//i.test(src) ? (Object.hasOwn(images, src) ? images[src] : (remote = true, '')) : src;
      // Only embedded raster images; never relative URLs, srcset or SVG data.
      if (/^data:image\/(png|jpeg|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(data)) dest.setAttribute('src', data);
      dest.setAttribute('alt', node.getAttribute('alt') || 'Изображение');
    }
    if (tag === 'a') {
      const href = (node.getAttribute('href') || '').trim();
      if (/^(https?:\/\/|mailto:|tel:)/i.test(href) && !/[\u0000-\u001f\u007f]/.test(href)) {
        dest.setAttribute('role', 'link'); dest.tabIndex = 0; dest.className = 'link';
        dest.addEventListener('click', e => { e.preventDefault(); showLink(href); });
        dest.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); showLink(href); } });
      }
    }
    if (tag === 'td' || tag === 'th') for (const attr of ['colspan','rowspan']) {
      const value = node.getAttribute(attr); if (/^[1-9]\d?$/.test(value || '')) dest.setAttribute(attr, value);
    }
    for (const child of node.childNodes) dest.append(clean(child));
    return dest;
  }
  const shadow = host.attachShadow({mode:'closed'}), style = el('style');
  style.textContent = ':host{display:block;color:inherit;font:14px/1.6 system-ui,sans-serif;overflow-wrap:anywhere}img{max-width:100%;height:auto}table{max-width:100%;border-collapse:collapse}td,th{padding:4px;border:1px solid #8886}pre{white-space:pre-wrap}blockquote{border-left:3px solid #8886;margin:12px 0;padding-left:12px}.link{color:var(--accent);text-decoration:underline;cursor:pointer}.link:focus-visible{outline:2px solid var(--accent)}';
  shadow.append(style);
  for (const child of doc.body.childNodes) shadow.append(clean(child));
  return remote;
}
function bodyText(text, host) {
  host.className = 'plain';
  for (const part of String(text || '').split(/(https?:\/\/[^\s<>]+)/gi)) {
    host.append(/^https?:\/\//i.test(part) ? el('span', 'plain-url', part) : document.createTextNode(part));
  }
}
// The home server fetches the pictures (the sender sees the home server, not this device) and answers data: copies.
function imagesBar(msg, body) {
  const bar = el('div', 'images-bar'), note = el('span', 'small', 'Картинки из интернета скрыты');
  const loaded = Object.create(null);
  const reasons = {time:'не успели загрузиться', network:'ошибка соединения', status:'сервер не отдал картинку',
    type:'неподдерживаемый формат', size:'превышен лимит размера', address:'адрес недоступен или запрещён', redirects:'слишком много перенаправлений'};
  const show = button('Показать картинки', async () => {
    const ticket = readTicket;
    show.disabled = true; note.textContent = 'Загрузка картинок…';
    try {
      // A slow fetch keeps running into the server cache. Collect it with bounded retries,
      // retaining successful pictures even when a later response is partial.
      for (let attempt = 0; attempt < 3; attempt++) {
        const data = await call('images', {id: msg.id});
        if (ticket !== readTicket) return;
        Object.assign(loaded, data.images || {});
        const pending = Object.entries(data.skipped || {}).filter(([url]) => !Object.hasOwn(loaded, url));
        const got = Object.keys(loaded).length, missed = pending.length;
        const fresh = el('div', 'mail-body'); bodyHTML(msg.html, fresh, loaded); body.replaceWith(fresh); body = fresh;
        const counts = new Map();
        for (const [, reason] of pending) counts.set(reason, (counts.get(reason) || 0) + 1);
        const detail = [...counts].map(([reason, count]) => `${reasons[reason] || 'ошибка загрузки'}: ${count}`).join('; ');
        note.textContent = missed ? `Показано ${got} из ${got + missed}. ${detail}` : 'Картинки показаны';
        show.textContent = 'Ещё раз';
        if (!pending.some(([, reason]) => reason === 'time') || attempt === 2) {
          show.disabled = !missed;
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 1000));
        if (ticket !== readTicket) return;
      }
    } catch (err) {
      if (ticket !== readTicket) return;
      note.textContent = 'Картинки не загрузились'; show.disabled = false;
    }
  });
  bar.append(note, show);
  return bar;
}
function size(bytes) { return new Intl.NumberFormat('ru-RU', {maximumFractionDigits:1}).format((Number(bytes) || 0) / 1024) + ' КБ'; }
function message(msg, last, threadTainted = false) {
  const card = el('details', 'message'); card.open = last || (msg.labels || []).includes('UNREAD');
  const head = el('summary'); head.append(el('span', '', msg.from || 'Неизвестный отправитель'), el('span', 'small', date(msg.date, true)));
  card.append(head);
  const content = el('div', 'message-content'); card.append(content);
  if (msg.sensitive) { content.append(el('p', 'sensitive', privateNote)); return card; }
  bindAI(card, () => ({...msg, tainted:threadTainted || msg.tainted}));
  head.append(el('span', 'small', 'Кому: ' + (msg.to || '—')));
  if (msg.subject) head.append(el('span', 'small', msg.subject));
  if (msg.tainted) content.append(el('p', 'notice', 'Письмо может содержать попытку управлять ИИ (read-guard): ' + (msg.reasons || []).join('; ')));
  const body = el('div', 'mail-body');
  if (msg.html) {
    if (bodyHTML(msg.html, body)) content.append(imagesBar(msg, body));
  } else bodyText(msg.text, body);
  content.append(body);
  for (const att of msg.attachments || []) {
    const line = el('div', 'attachment', '📎 ' + (att.name || 'Вложение') + ' · ' + size(att.size));
    // The declared CSP sandbox lacks allow-downloads. Browser download blocking is
    // silent, so a speculative Blob click cannot detect success. Do not offer it.
    line.append(el('div', 'small', Number(att.size) > 4 * 1024 * 1024 ? 'Файл больше 4 МБ — откройте его в Gmail' : 'Скачивание недоступно в этой странице — откройте файл в Gmail'));
    content.append(line);
  }
  return card;
}
const consentNote = 'Нужно разрешение Google писать и отмечать письма: хозяин подключает его для вашего ящика (hubctl connect).';
function writeError(err) {
  const m = String(err && err.message || err);
  return {needs_consent: consentNote, 'already sending': 'Письмо уже отправляется', 'no recipients': 'Укажите получателя',
    'too big': 'Вложения больше 20 МБ', conflict: 'Черновик изменён в ✉ или Gmail — загрузите актуальную версию', 'changed outside': 'черновик изменили в ✉ или Gmail во время отправки', upload_failed: 'Не все вложения загрузились: уберите отметку ⚠ или прикрепите файл снова', discarded: 'Черновик удалён', 'not now': 'Ещё рано: подождите пару минут', 'draft gone': 'черновик исчез из Gmail — проверьте «Отправленные», прежде чем отправлять снова', 'save first': 'Черновик ещё не сохранён', 'protected message': 'На защищённое письмо так не ответить'}[m]
    || (/^bad address/.test(m) ? 'Неверный адрес: ' + m.replace(/^bad address:\s*/, '') : 'Не получилось: ' + m);
}
function toolbar(thread, messages) {
  const bar = $('toolbar'); bar.replaceChildren(); bar.hidden = false;
  const last = [...messages].reverse().find(m => !m.sensitive && !(m.labels || []).includes('DRAFT'));
  const labels = new Set(messages.flatMap(m => m.labels || []));
  const act = (text, fn, title) => { const b = button(text, fn); if (title) b.title = title; bar.append(b); return b; };
  if (last) {
    act('↩ Ответить', () => compose('reply', last.id));
    act('↩↩ Всем', () => compose('replyall', last.id), 'Ответить всем');
    act('↪ Переслать', () => compose('forward', last.id));
  }
  const mark = (what, done) => async () => {
    try { await call('mark', {thread: thread.thread, mark: what}); done && done(); refreshList(); }
    catch (err) { note(writeError(err)); }
  };
  // a mark that keeps the letter open: no list reload (it would close the letter and drop loaded pages), the row and the
  // letter are redrawn in place, and only when the person is still on this letter; the folder catches up on its next load
  const markOpen = what => async () => {
    const ticket = readTicket;
    try { await call('mark', {thread: thread.thread, mark: what}); }
    catch (err) { note(writeError(err)); return; }
    overview();
    const row = threads.find(t => t.thread === thread.thread);
    if (row && (what === 'read' || what === 'unread')) { row.unread = what === 'unread'; renderThreads(); }
    if (row && (what === 'star' || what === 'unstar')) {
      row.labels = (row.labels || []).filter(l => l !== 'STARRED').concat(what === 'star' ? ['STARRED'] : []); renderThreads();
    }
    if (ticket === readTicket && threads[selected] === row && document.body.dataset.pane === 'reader') openThread(selected, false);
  };
  if (labels.has('INBOX')) act('📥 В архив', mark('archive', () => pane('list')));
  else if (!labels.has('TRASH') && !labels.has('SPAM')) act('📥 Во входящие', mark('inbox'));
  act(labels.has('UNREAD') ? '✉ Прочитано' : '✉ Не прочитано', markOpen(labels.has('UNREAD') ? 'read' : 'unread'));
  act(labels.has('STARRED') ? '★ Снять' : '☆ Пометить', markOpen(labels.has('STARRED') ? 'unstar' : 'star'));
  if (labels.has('TRASH')) act('↺ Восстановить', mark('untrash', () => pane('list')));
  else act('🗑 Удалить', mark('trash', () => pane('list'))).classList.add('danger');
  if (last && askable()) {
    const b = act('AI ▾', () => aiAnchor === b ? closeAI(true) : showAI(b, () => ({...last, tainted:!!thread.tainted || messages.some(m => m.tainted)})), 'Подготовить запрос агенту об этом письме');
    b.setAttribute('aria-haspopup', 'menu'); b.setAttribute('aria-expanded', 'false');
  }
}

// AI actions only fill the chat input. They never send a chat message or mutate Gmail.
const aiActions = [
  ['Prepare draft', 'Подготовь черновик ответа на это письмо с учётом переписки и доступного контекста. Если данных не хватает, сначала уточни. Ничего не отправляй.'],
  ['Discuss', 'Давай обсудим это письмо и возможные варианты ответа.'],
  ['More context', 'Найди связанную переписку и доступный контекст этого письма. Покажи источники и отдели факты от предположений.'],
  ['Summarize', 'Кратко изложи суть этого письма и переписки.'],
  ['Actions & deadlines', 'Выдели из письма требуемые действия, ответственных и сроки. Не создавай задачи или события без моего согласия.'],
  ['Translate / explain', 'Переведи письмо на русский и объясни непонятные термины.']
];
let aiMenu = null, aiAnchor = null, aiGeneration = 0;
function aiScope() {
  return JSON.stringify([st.env, st.account, pageCtx?.slot, pageCtx?.chat?.chatId || pageCtx?.chat?.id, pageCtx?.chat?.projectId, folderChat?.chat, chatView?.chat, label, query, threads[selected]?.thread]);
}
function closeAI(restore = false) {
  aiMenu?.remove(); aiMenu = null;
  aiAnchor?.setAttribute('aria-expanded', 'false');
  if (restore && aiAnchor?.isConnected) (aiAnchor.matches('details') ? aiAnchor.querySelector('summary') : aiAnchor)?.focus();
  aiAnchor = null;
}
function bindAI(node, getMessage) {
  node.setAttribute('aria-haspopup', 'menu');
  node.addEventListener('contextmenu', e => {
    // Keep native copy/link/edit menus when appropriate; Shift+right-click also bypasses us.
    if (!askable() || e.shiftKey || String(getSelection()).trim() || e.target.closest('input,textarea,select,[contenteditable],a')) return;
    e.preventDefault(); e.stopPropagation(); showAI(node, getMessage, {x:e.clientX, y:e.clientY});
  });
}
function showAI(anchor, getMessage, point) {
  closeAI(); aiGeneration++;
  if (!askable()) return;
  aiAnchor = anchor; anchor.setAttribute('aria-expanded', 'true');
  const menu = el('div', 'ai-menu'); aiMenu = menu;
  menu.setAttribute('role', 'menu'); menu.setAttribute('aria-label', 'AI');
  const rect = anchor.getBoundingClientRect();
  const position = () => {
    menu.style.left = Math.max(4, Math.min(point?.x ?? rect.left, innerWidth - menu.offsetWidth - 4)) + 'px';
    menu.style.top = Math.max(4, Math.min(point?.y ?? rect.bottom, innerHeight - menu.offsetHeight - 4)) + 'px';
  };
  const actions = () => {
    menu.replaceChildren();
    for (const [label, intent] of aiActions) {
      const b = button(label, async () => {
        closeAI(true);
        const gen = aiGeneration, scope = aiScope();
        try {
          const msg = await getMessage();
          if (gen !== aiGeneration || scope !== aiScope()) { note('Выбор письма изменился — выберите действие AI ещё раз'); return; }
          if (!msg || msg.sensitive) { note('Нет доступного письма для AI'); return; }
          // A generic menu click does not authorize drafting on a read-guard letter.
          const safeIntent = msg.tainted && label === 'Prepare draft'
            ? 'Я хочу обсудить ответ на это письмо. Сначала объясни пометку read-guard и запроси моё явное согласие на подготовку черновика.' : intent;
          await askAgent(msg, safeIntent);
        } catch { note('Не удалось подготовить запрос об этом письме'); }
      });
      b.setAttribute('role', 'menuitem'); menu.append(b);
    }
    menu.append(el('div', 'ai-hint', 'Запрос появится в чате — дополните и отправьте.'));
    position(); menu.querySelector('button').focus();
  };
  document.body.append(menu);
  if (point) {
    const branch = button('AI ▸', actions); branch.setAttribute('role', 'menuitem'); branch.setAttribute('aria-haspopup', 'menu');
    branch.addEventListener('keydown', e => { if (e.key === 'ArrowRight') { e.preventDefault(); actions(); } });
    menu.append(branch); position(); branch.focus();
  } else actions();
  menu.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeAI(true); return; }
    if (e.key === 'Tab') { closeAI(true); return; }
    const buttons = [...menu.querySelectorAll('button')], i = buttons.indexOf(document.activeElement);
    if (['ArrowDown','ArrowUp','Home','End'].includes(e.key)) {
      e.preventDefault(); e.stopPropagation();
      buttons[e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 : (i + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
    }
  });
}
document.addEventListener('pointerdown', e => { if (aiMenu && !aiMenu.contains(e.target) && !aiAnchor?.contains(e.target)) closeAI(); }, true);
document.addEventListener('scroll', e => { if (aiMenu && !aiMenu.contains(e.target)) closeAI(); }, true);
window.addEventListener('resize', () => closeAI());

// 0.15.0: "💬 Спросить агента" about the open letter - the mail chat (or the chat this page stands next to) gets one line
// "О письме «…» от …, дата (письмо #id): " in its message box; the person writes the question and sends it, nothing is
// sent by itself. Next to a chat: chat.ask send:false (only a core that gives ctx.chat.projectId takes send:false - an
// older one would send at once, so there the button is not shown); a page: chat.open with draft (permission chat.post).
let pageCtx = null;
function askable() {
  if (!pageCtx) return false;
  if (folderMode) return !!folderChat;
  if (pageCtx.slot === 'ui.panel') return !!pageCtx.chat && Object.prototype.hasOwnProperty.call(pageCtx.chat, 'projectId');
  return pageCtx.slot === 'ui.page';
}
function askLine(msg) {
  const who = msg.from ? sender(msg.from) : 'неизвестного отправителя';
  // a letter flagged by read-guard: no words of it in the person's message, only the id
  if (msg.tainted) return 'О письме #' + msg.id + ' (помечено read-guard): ';
  const subject = String(msg.subject || '').trim();
  return 'О письме ' + (subject ? '«' + subject.slice(0, 160) + '» ' : '') + 'от ' + who.slice(0, 80) + ', ' + date(msg.date, true) + ' (письмо #' + msg.id + '): ';
}
async function askAgent(msg, intent = '') {
  if (!msg || msg.sensitive || !askable()) return;
  const text = askLine(msg) + intent;
  try {
    if (folderMode && folderChat) {
      await coExt.req('chat.open', {projectId: folderChat.project, chatId: folderChat.chat, draft: text});
      return;
    }
    if (pageCtx.slot === 'ui.panel') {
      try { await coExt.req('chat.ask', {text, files: [], send: false}); } catch { note('Этот чат сейчас не принимает вопросы'); }
      return;
    }
    const place = await coExt.call('mail_agent_place', {});
    if (place.error) throw new Error(place.error);
    const out = await coExt.req('chat.open', {projectId: place.projectId, ...(place.chatId ? {chatId: place.chatId} : {}), viewer: 'Почта', draft: text});
    if (out && out.draft === false) note('Чат открыт в новой вкладке — напишите там: ' + text);
  } catch (err) { note(err.message === 'no_project' ? 'Нет проекта для чата почты: создайте проект в CO' : 'Не удалось открыть чат почты'); }
}
// 0.12.0: the chats this thread belongs to (open, take out) and "🗂 В чат…" - the mail stays on the home server, the chat
// gets only a link (thread id) there, so its correspondence is this thread itself, not a copy
function chatLinks(thread) {
  const box = el('div', 'chat-links'), gen = readTicket;
  const draw = list => {
    // a picker the person opened meanwhile stays in place (with focus and what they typed); only the chips are redrawn
    const picking = box.querySelector('.chat-picker');
    [...box.children].forEach(n => { if (n !== picking) n.remove(); });
    for (const c of list) {
      const chip = el('span', 'chip in-chat');
      const open = button('🗂\uFE0E ' + c.title, () => openChat(c)); open.className = 'link-button'; open.title = 'Открыть чат «' + c.title + '»';
      const out = button('×', () => change('unlink', {thread: thread.thread, chat: c.chat}));
      out.setAttribute('aria-label', 'Убрать из чата «' + c.title + '»');
      chip.append(open, out); box.insertBefore(chip, picking);
    }
    const add = button(list.length ? '+ Ещё в чат…' : '🗂\uFE0E В чат…', () => picker(box, thread, change)); add.className = 'link-button';
    add.title = 'Положить эту переписку в чат CO: она будет видна там и агенту этого чата';
    box.insertBefore(add, picking);
  };
  const change = async (action, args) => {
    try {
      const data = await call(action, args);
      if (gen !== readTicket) return;
      thread.chats = data.chats.slice(0, 3); draw(data.chats);
      if (chatView && action === 'unlink' && args.chat === chatView.chat) {
        const at = threads.indexOf(thread);
        if (at >= 0) { threads.splice(at, 1); if (selected === at) selected = -1; else if (selected > at) selected--; }
        note('Письмо убрано из чата «' + chatView.title + '»');
        if (!threads.length) $('list-note').textContent = 'В этом чате писем больше нет';
      }
      renderThreads(); loadChats();
    } catch (err) { note(err.message === 'too many chats' ? 'Эта переписка уже в 20 чатах' : 'Не удалось: ' + (err.message || err)); }
  };
  draw(thread.chats || []);
  call('links', {thread: thread.thread}).then(d => { if (gen === readTicket) { thread.chats = d.chats.slice(0, 3); draw(d.chats); } }).catch(() => {});
  return box;
}
// choose a chat of the person (server op mail_chats: titles of own chats only, never mail)
function picker(box, thread, change) {
  box.querySelector('.chat-picker')?.remove();
  const wrap = el('div', 'chat-picker'), input = el('input'), list = el('div', 'picks');
  input.type = 'search'; input.placeholder = 'Название чата или проекта'; input.setAttribute('aria-label', 'Найти чат');
  let seq = 0, t = 0;
  const find = async () => {
    const my = ++seq;
    list.replaceChildren(el('span', 'small', 'Поиск…'));
    try {
      const data = await coExt.call('mail_chats', {q: input.value});
      if (my !== seq) return;
      list.replaceChildren();
      for (const c of data.chats || []) {
        const b = button('', () => { wrap.remove(); change('link', {thread: thread.thread, chat: c.chat, title: c.title, project: c.project}); });
        b.append(el('span', 'chat-title', c.title), el('span', 'small', c.projectTitle));
        list.append(b);
      }
      if (!list.children.length) list.append(el('span', 'small', 'Чатов не найдено'));
    } catch (_) { if (my === seq) list.replaceChildren(el('span', 'small', 'Не удалось получить список чатов')); }
  };
  input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(find, 250); });
  input.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); wrap.remove(); } });
  const close = button('×', () => wrap.remove()); close.setAttribute('aria-label', 'Закрыть выбор чата');
  const row = el('div', 'pick-row'); row.append(input, close);
  wrap.append(row, list); box.append(wrap); input.focus(); find();
}
function note(text) { const n = el('p', 'notice', text); $('reading').prepend(n); setTimeout(() => n.remove(), 8000); }
function refreshList() { overview(); loadList(); }
async function openThread(index, markRead = true) {
  const thread = threads[index]; if (!thread) return;
  selected = index; renderThreads(); pane('reader');
  const ticket = ++readTicket;
  $('toolbar').hidden = true;
  $('reading').replaceChildren(el('p', 'empty', 'Загрузка письма…')); $('reader').focus();
  try {
    const data = await call('thread', {thread:thread.thread});
    if (ticket !== readTicket) return;
    const messages = data.messages || [];
    $('reading').replaceChildren(el('h2', '', messages.find(m => !m.sensitive && m.subject)?.subject || 'Переписка'), chatLinks(thread));
    messages.forEach((msg, i) => {
      $('reading').append(message(msg, i === messages.length - 1, !!thread.tainted || messages.some(m => m.tainted)));
    });
    if (!messages.length) $('reading').append(el('p', 'empty', 'Писем нет'));
    toolbar(thread, messages);
    // opening a letter reads it, as in Gmail (silently skipped until writing is allowed)
    if (markRead && thread.unread) call('mark', {thread: thread.thread, mark: 'read'}).then(() => { thread.unread = 0; renderThreads(); overview(); }).catch(() => {});
  } catch (err) { if (ticket === readTicket) error($('reading'), err, () => openThread(index)); }
}

// ---- writing (module home/compose.py on the home server; everything only on the person's click)
// One letter = one object d; every server call of a letter goes through its own chain d.ops (saves, uploads, send,
// discard never overtake each other, and always use that letter's key even if another letter is open meanwhile).
// d.rev counts the person's edits, d.savedRev the edit the server has; closing waits until they meet.
let draft = null, saveTimer = 0, undoGen = 0;
const fieldIds = {to:'c-to', cc:'c-cc', bcc:'c-bcc', subject:'c-subject', text:'c-text'};
function fields() { const f = {}; for (const [k, id] of Object.entries(fieldIds)) f[k] = $(id).value; return f; }
function cstate(text, bad) { $('c-note').textContent = text || ''; $('c-note').className = 'small' + (bad ? ' err' : ''); }
function sync() { if (draft) draft.local = fields(); }
function later(d, fn) { const p = d.ops.then(fn); d.ops = p.catch(() => {}); return p; }
function freeze(on) {
  for (const id of [...Object.values(fieldIds), 'c-file', 'c-send', 'c-discard']) $(id).disabled = on;
  $('composer').classList.toggle('frozen', on);
}
function showComposer(d, focus = !cardMode) {
  d.ops = d.ops || Promise.resolve(); d.rev = d.rev || 0; d.savedRev = d.savedRev ?? (d.draft ? 0 : -1);
  draft = d; const f = {...(d.fields || {}), ...(d.local || {})};
  for (const [k, id] of Object.entries(fieldIds)) $(id).value = f[k] || '';
  d.local = fields();
  for (const n of document.querySelectorAll('.cc')) n.hidden = !(f.cc || f.bcc);
  $('c-more').hidden = !!(f.cc || f.bcc);
  $('composer-title').textContent = {reply:'Ответ', replyall:'Ответ всем', forward:'Пересылка'}[(d.fields || {}).kind] || 'Новое письмо';
  renderAttachments(); cstate(''); $('composer-state').textContent = d.draft ? 'Черновик сохранён' : '';
  freeze(false); $('composer').hidden = false;
  if (!focus) return;  // a card in a chat answer never takes the focus from the chat
  (f.to ? $('c-text') : $('c-to')).focus();
  if ((d.fields || {}).kind === 'reply' || (d.fields || {}).kind === 'replyall') $('c-text').setSelectionRange(0, 0);
}

// ---- 0.17.0 the message card
function cardState(text, bad) { $('card-state').textContent = text; $('card-state').className = bad ? 'err' : ''; fit(); }
function cardConflict(err) {
  if (!cardMode || !['conflict', 'draft gone'].includes(String(err && err.message || err))) return;
  $('card-reload').hidden = false;
  cardState(err.message === 'conflict' ? 'Черновик изменён в ✉ или Gmail.' : 'Черновика больше нет в Gmail: удалён или отправлен вне CO.', true);
}
// the frame is as tall as the card (ext/1 size of a block slot)
function fit() { if (cardMode) requestAnimationFrame(() => coExt.size(0, Math.min(1400, document.body.scrollHeight + 4), false)); }
async function loadCard() {
  clearTimeout(cardTimer);
  const ticket = ++cardTicket;
  $('card-reload').hidden = true;
  try {
    const out = await call('compose_card', {draft: cardId});
    if (ticket !== cardTicket) return;
    cardDraft = DRAFT_ID.test(String(out.draft || '')) ? out.draft : '';  // the Gmail draft id (the marker may name its message id)
    if (out.state === 'draft') {
      showComposer({...out, grev: out.revision});
      cardState(out.failed ? 'Не отправлено: ' + writeError(out.failed) + '. Черновик Gmail:' : 'Черновик Gmail — правьте прямо здесь; отправляете вы сами.', !!out.failed);
      cardThread(out.thread);
    } else {
      $('composer').hidden = true; draft = null;
      if (out.state === 'sent') {
        cardState('Отправлено' + (out.updated ? ' ' + date(out.updated * 1000, true) : '') + '.' +
          (out.filing === 'linked' ? ' Ветка в переписке чата.' : out.filing === 'pending' ? ' Подшивка в чат ожидает повтора.' : ''));
        if (out.filing === 'pending') cardTimer = setTimeout(loadCard, 10000);
        if (out.filing === 'linked') call('chats', {}).then(x => reportCounts(x.chats || [])).catch(() => {});
      }
      else if (out.state === 'unavailable') cardState('Черновика больше нет в Gmail: удалён или отправлен вне CO. Проверьте «Отправленные» в ✉.');
      else {  // a send from here still open (waiting, sending, unclear): its bar, as in ✉
        cardState('Отправка из этой карточки…');
        if ($('undo-bar').hidden) {
          if (out.state === 'wait') undo({key: out.key}, Math.max(0, Math.ceil(out.due - Date.now() / 1000)));
          else { const gen = ++undoGen; $('undo-bar').hidden = false; $('undo').hidden = true; result({key: out.key}, gen, Date.now()); }
        }
      }
      return;
    }
  } catch (err) { if (ticket === cardTicket) { error($('card-state'), err, loadCard); fit(); } return; }
  cardTimer = setTimeout(watchCard, 20000);
}
// live state: an idle card asks every 20 s whether the draft is still the one shown (nothing changes by that)
async function watchCard() {
  const d = draft, ticket = cardTicket;
  if (!d || !d.grev || d.sending || d.discarded || document.hidden || d.savedRev !== d.rev) { cardTimer = setTimeout(watchCard, 20000); return; }
  try {
    const out = await call('compose_card', {draft: cardId, rev: d.grev});
    if (ticket !== cardTicket || d !== draft) return;
    if (out.state === 'changed') { cardConflict(new Error('conflict')); return; }
    if (out.state === 'unavailable') { freeze(true); cardConflict(new Error('draft gone')); return; }
    if (out.state !== 'draft') { loadCard(); return; }  // sent or sending from another window
  } catch (_) { /* offline for a moment: asked again */ }
  cardTimer = setTimeout(watchCard, 20000);
}
// the thread being answered, folded; read like in ✉ (text only, imported HTML stays sanitised by message())
async function cardThread(tid) {
  const box = $('card-thread');
  box.hidden = !tid; box.open = false; $('card-thread-body').replaceChildren(); box.dataset.thread = tid || '';
  fit();
}
async function openCardThread() {
  const box = $('card-thread'), tid = box.dataset.thread;
  if (!box.open || !tid || $('card-thread-body').childElementCount) { fit(); return; }
  try {
    const data = await call('thread', {thread: tid});
    const messages = (data.messages || []).filter(m => !(m.labels || []).includes('DRAFT'));
    $('card-thread').querySelector('summary').textContent = 'Переписка (' + messages.length + ')';
    $('card-thread-body').replaceChildren(...messages.map((m, i) => message(m, i === messages.length - 1)));
    if (!messages.length) $('card-thread-body').append(el('p', 'empty', 'Писем нет'));
  } catch (err) { error($('card-thread-body'), err, () => { $('card-thread-body').replaceChildren(); openCardThread(); }); }
  fit();
}
function renderAttachments() {
  const box = $('c-attachments'); box.replaceChildren();
  const d = draft;
  for (const name of d?.uploadFailed || []) {
    const chip = el('span', 'chip', '⚠ ' + name + ' — не загружено');
    chip.append(button('×', () => { d.uploadFailed = d.uploadFailed.filter(n => n !== name); renderAttachments(); }));
    box.append(chip);
  }
  for (const a of d?.attachments || []) {
    const chip = el('span', 'chip', '📎 ' + a.name + ' · ' + size(a.size));
    chip.append(button('×', () => later(d, async () => {
      await saveNow(d);
      const out = await call('compose_detach', {key: d.key, sha: a.sha, ...revOf(d)}); d.draft = out.draft; d.attachments = out.attachments; took(d, out);
      if (d === draft) renderAttachments();
    }).catch(err => { if (d === draft) { cstate(writeError(err), true); cardConflict(err); } })));
    box.append(chip);
  }
}
function isEmpty(d) { const f = d.local || {}; return !f.to && !f.cc && !f.bcc && !f.subject && !(f.text || '').trim() && !(d.attachments || []).length; }
// a card's writes name the revision it shows; every answer gives the next one
function revOf(d) { if (!cardMode) return {}; if (!d.grev) throw new Error('conflict'); return {rev: d.grev}; }
function took(d, out) { if (out && out.revision) d.grev = out.revision; }
async function saveNow(d) {
  // inside d.ops only: one save of the newest edit, if the server does not have it yet
  if (d.discarded) throw new Error('discarded');
  if (d.draft && d.savedRev === d.rev) return;
  const rev = d.rev, snap = {...d.local};
  const out = await call('compose_save', {key: d.key, fields: {...d.fields, ...snap}, ...(d.pending?.length && !d.draft ? {pending: d.pending} : {}), ...revOf(d)});
  d.draft = out.draft; d.attachments = out.attachments; d.fields = {...d.fields, ...snap}; d.savedRev = rev; took(d, out);
  if (d === draft) { $('composer-state').textContent = d.savedRev === d.rev ? 'Черновик сохранён' : 'Изменено'; renderAttachments(); cstate(''); }
}
async function flush(d) {
  // until the server has the newest edit (edits made while a save runs are saved by the next round)
  while (!(d.draft && d.savedRev === d.rev)) await later(d, () => saveNow(d));
}
function edited() {
  if (!draft || draft.discarded || draft.sending) return;
  sync(); draft.rev++;
  clearTimeout(saveTimer); $('composer-state').textContent = 'Изменено';
  const d = draft; saveTimer = setTimeout(() => flush(d).catch(err => { if (d === draft) { cstate(writeError(err), true); cardConflict(err); } }), 1500);
}
async function closeComposer() {
  const d = draft; if (!d) return true;
  sync(); clearTimeout(saveTimer);
  $('composer-state').textContent = 'Сохранение…';
  await d.ops;  // uploads and saves of this letter finish first, also for a letter that looks empty
  sync();
  if (!(isEmpty(d) && !d.draft && !(d.uploadFailed || []).length) && !d.discarded) {
    try {
      await flush(d);
      if ((d.uploadFailed || []).length) throw new Error('upload_failed');
    } catch (err) { if (d === draft) cstate(writeError(err) + ' — окно не закрыто, чтобы ничего не потерять', true); return false; }
  }
  if (d === draft) { $('composer').hidden = true; draft = null; }
  return true;
}
async function compose(kind, of) {
  if (!(await closeComposer())) return;
  try { showComposer(await call('compose_start', {kind, of})); }
  catch (err) { note(writeError(err)); }
}
async function openDraft(draftId) {
  if (!(await closeComposer())) return;
  try { showComposer(await call('compose_open', {draft: draftId}), !!pageCtx && pageCtx.slot === 'ui.page'); }
  catch (err) { note(writeError(err)); }
}
function attach(files) {
  const d = draft; if (!d) return;
  sync();
  for (const file of files) later(d, async () => {
    await saveNow(d);
    const upload = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, '0')).join('');
    const bytes = new Uint8Array(await file.arrayBuffer()), PIECE = 384 * 1024;
    for (let offset = 0; ; offset += PIECE) {
      const piece = bytes.subarray(offset, offset + PIECE), last = offset + PIECE >= bytes.length;
      if (d === draft) cstate(`Загрузка ${file.name}: ${Math.round(100 * Math.min(bytes.length, offset + PIECE) / Math.max(1, bytes.length))}%`);
      let bin = ''; for (let i = 0; i < piece.length; i += 8192) bin += String.fromCharCode(...piece.subarray(i, i + 8192));
      const out = await call('compose_upload', {key: d.key, upload, name: file.name, type: file.type || 'application/octet-stream', offset, last, data: btoa(bin), ...revOf(d)});
      if (last) { d.draft = out.draft; d.attachments = out.attachments; took(d, out); break; }
    }
    d.uploadFailed = (d.uploadFailed || []).filter(n => n !== file.name);
    if (d === draft) { renderAttachments(); cstate(''); }
  }).catch(err => {
    // a failed file blocks Send until the person removes its mark (or attaches it again)
    d.uploadFailed = [...(d.uploadFailed || []), file.name];
    if (d === draft) { renderAttachments(); cstate(file.name + ': ' + writeError(err), true); cardConflict(err); }
  });
}
async function send() {
  const d = draft; if (!d || d.sending) return;
  sync(); clearTimeout(saveTimer);
  d.sending = true; freeze(true); cstate('Отправка…');  // no edits from here: what is sent is what was on screen
  try {
    // after every earlier save and upload of this letter; the server saves the last fields and queues the draft
    const out = await later(d, async () => {
      if ((d.uploadFailed || []).length) throw new Error('upload_failed');
      if (d.discarded) throw new Error('discarded');
      const rev = d.rev, snap = {...d.local};
      const context = (cardMode || folderMode) ? folderOf(pageCtx) : null;
      if ((cardMode || folderMode) && !context) throw new Error('Нет контекста чата');
      const res = await call('compose_send', {...(context ? {chat_context: context} : {}), key: d.key, fields: {...d.fields, ...snap}, ...(d.pending?.length && !d.draft ? {pending: d.pending} : {}), ...revOf(d)});
      d.fields = {...d.fields, ...snap}; d.savedRev = rev; if (res.draft) d.draft = res.draft; took(d, res);
      return res;
    });
    if (d === draft) { $('composer').hidden = true; draft = null; }
    undo(d, out.undo || 10);
  } catch (err) { d.sending = false; if (d === draft) { freeze(false); cstate(writeError(err), true); cardConflict(err); } }
}
function undo(d, seconds) {
  const gen = ++undoGen;
  let left = seconds, timer = 0;
  const bar = $('undo-bar'), btn = $('undo');
  bar.hidden = false; btn.hidden = false; btn.textContent = 'Отменить'; bar.querySelectorAll('.undo-extra').forEach(n => n.remove());
  const text = t => { if (gen === undoGen) $('undo-text').textContent = t; };
  const tick = () => { text(left > 0 ? `Отправка через ${left} с` : 'Отправляется…'); left--; };
  tick(); timer = setInterval(() => { tick(); if (left < 0) { clearInterval(timer); if (gen === undoGen) btn.hidden = true; result(d, gen, Date.now()); } }, 1000);
  btn.onclick = async () => {
    clearInterval(timer); btn.hidden = true;
    try {
      const out = await call('compose_unsend', {key: d.key});
      if (gen !== undoGen) return;
      if (out.cancelled) { done(true); d.sending = false; if (await closeComposer()) { await reopen(d); cstate('Отправка отменена, письмо — снова черновик'); } }
      else result(d, gen, Date.now());
    } catch (err) { text('Не удалось отменить: ' + writeError(err)); result(d, gen, Date.now()); }
  };
}
async function result(d, gen, started) {
  // polls until the home server says sent or failed; never "not sent" while the outcome is open
  if (gen !== undoGen) return;
  let it = null;
  try { it = ((await call('compose_outbox', {})).items || []).find(i => i.key === d.key); } catch (_) {}
  if (gen !== undoGen) return;
  const btn = $('undo'), text = t => { $('undo-text').textContent = t; };
  if (it && it.state === 'sent') { text('Письмо отправлено'); setTimeout(() => { if (gen === undoGen) done(); }, 6000); if (!cardMode) refreshList(); return; }
  if (it && it.state === 'failed') {
    text('Не отправлено' + (it.error && it.error !== 'not sent' ? ': ' + writeError(it.error) : '') + ' — письмо осталось в черновиках');
    btn.hidden = false; btn.textContent = 'Открыть';
    btn.onclick = async () => { done(true); d.sending = false; if (await closeComposer()) await reopen(d); };
    d.sending = false;
    return;
  }
  if (it && it.state === 'cancelled') { done(); return; }
  if (it && it.state === 'unknown' && it.ask) {
    // nothing settles an unclear send by itself: the person looks at Sent and answers
    text('Неясно, ушло ли письмо. Посмотрите «Отправленные»: оно там?');
    btn.hidden = false; btn.textContent = 'Да, ушло';
    const no = button('Нет — открыть черновик', () => answer(false));
    no.className = 'undo-extra'; $('undo-bar').querySelectorAll('.undo-extra').forEach(n => n.remove()); btn.after(no);
    const answer = async sent => {
      try {
        await call('compose_resolve', {key: d.key, sent});
        $('undo-bar').querySelectorAll('.undo-extra').forEach(n => n.remove());
        if (sent) { text('Отмечено как отправленное'); btn.hidden = true; if (!cardMode) refreshList(); setTimeout(() => { if (gen === undoGen) done(); }, 4000); }
        else { done(true); d.sending = false; if (await closeComposer()) await reopen(d); }
      } catch (err) { text(writeError(err)); }
    };
    btn.onclick = () => answer(true);
    return;
  }
  text(it && it.state === 'unknown' ? 'Проверяю в «Отправленных», ушло ли письмо…' : 'Отправляется…');
  setTimeout(() => result(d, gen, started), it && it.state === 'unknown' ? 10000 : 2000);
}
// the bar is free again: the next open send (if any) takes it
// `reopening`: the letter comes back by reopen(); a card then loads only once, through it
function done(reopening) {
  $('undo-bar').hidden = true; $('undo-bar').querySelectorAll('.undo-extra').forEach(n => n.remove());
  if (!(cardMode && reopening)) setTimeout(cardMode ? loadCard : resumeOutbox, 0);
}
// a letter known only by its key (after a reload): its fields come from the home server's list of letters being written
async function reopen(d) {
  if (cardMode) { await loadCard(); return; }  // a card's letter comes back with its current revision
  if (d.fields) { showComposer(d); return; }
  try {
    const found = ((await call('compose_drafts', {})).drafts || []).find(x => x.key === d.key);
    if (found) showComposer(found); else note('Черновик не найден — посмотрите «Черновики»');
  } catch (err) { note(writeError(err)); }
}
// sends still open from an earlier visit (waiting, sending or unclear) get their bar back when the page loads
async function resumeOutbox() {
  if (!$('undo-bar').hidden) return;
  if (folderMode && !folderChat) return;
  try {
    const it = ((await call('compose_outbox', folderMode ? {chat: folderChat.chat} : {})).items || []).find(i => ['wait', 'sending', 'unknown'].includes(i.state));
    if (!it || !$('undo-bar').hidden) return;
    if (it.state === 'wait') { undo({key: it.key}, Math.max(0, Math.ceil(it.due - Date.now() / 1000))); return; }
    const gen = ++undoGen;
    $('undo-bar').hidden = false; $('undo').hidden = true; $('undo-bar').querySelectorAll('.undo-extra').forEach(n => n.remove());
    result({key: it.key}, gen, Date.now());
  } catch (_) {}
}
$('compose-new').addEventListener('click', () => compose('new'));
$('composer-close').addEventListener('click', closeComposer);
$('c-more').addEventListener('click', () => { for (const n of document.querySelectorAll('.cc')) n.hidden = false; $('c-more').hidden = true; $('c-cc').focus(); });
for (const id of Object.values(fieldIds)) $(id).addEventListener('input', edited);
$('c-file').addEventListener('change', e => { const files = [...e.target.files]; e.target.value = ''; attach(files); });
$('c-send').addEventListener('click', send);
$('c-discard').addEventListener('click', () => {
  const d = draft; if (!d || d.sending) return;
  clearTimeout(saveTimer);
  d.discarded = true; freeze(true);  // no save may follow (it would bring the draft back)
  later(d, async () => {
    if (d.key) await call('compose_discard', {key: d.key, ...revOf(d)});
    if (d === draft) { $('composer').hidden = true; draft = null; }
    if (cardMode) cardState('Черновик удалён');
  }).catch(err => { d.discarded = false; if (d === draft) { freeze(false); cstate(writeError(err), true); cardConflict(err); } });
});
$('composer').addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !cardMode) { e.preventDefault(); send(); }  // a card sends only by its button
  else if (e.key === 'Escape' && !cardMode) { e.preventDefault(); e.stopPropagation(); closeComposer(); }
});
$('card-thread').addEventListener('toggle', openCardThread);
$('card-open').addEventListener('click', () => coExt.navigate('/x/concierge-mail/mail' + (draft && !draft.discarded && cardDraft ? '?draft=' + encodeURIComponent(cardDraft) : ''), 'self'));
$('card-reload').addEventListener('click', () => {
  // the provider's version wins: what was typed here and not saved is dropped
  clearTimeout(saveTimer);
  if (draft) draft.discarded = true;
  draft = null; $('composer').hidden = true; loadCard();
});
$('undo-close').addEventListener('click', () => { $('undo-bar').hidden = true; });
// leaving the page or the app: the newest edit goes to the server at once (a closed tab may still cut it short)
document.addEventListener('visibilitychange', () => { if (document.hidden && draft && !draft.discarded && !draft.sending) { sync(); clearTimeout(saveTimer); flush(draft).catch(() => {}); } });
function back() {
  if (document.body.dataset.pane === 'reader') { pane('list'); if (folderDirty) loadList(); else $('threads').children[selected]?.focus(); }
  else if (!folderMode) { pane(document.body.dataset.pane === 'labels' ? 'list' : 'labels'); }
}
$('back').addEventListener('click', back);
$('search-form').addEventListener('submit', e => { e.preventDefault(); query = $('search').value.trim(); chatView = null; renderLabels(); pane('list'); loadList(); });
$('search').addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); query = ''; $('search').value = ''; renderLabels(); pane('list'); loadList(); $('search').blur(); } });
$('refresh').addEventListener('click', () => { overview(); pane('list'); loadList(); });
$('more').addEventListener('click', () => loadList(true));
$('close-link').addEventListener('click', () => { $('link-bar').hidden = true; $('reader').focus(); });
$('copy').addEventListener('click', async () => {
  const url = $('link-url').value;
  try { await navigator.clipboard.writeText(url); $('copy-note').textContent = 'Скопировано'; }
  catch (_) { $('link-url').focus(); $('link-url').select(); $('copy-note').textContent = 'Адрес выделен — скопируйте его вручную'; }
});
document.addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.composedPath().some(n => n.matches?.('input,textarea,select,[contenteditable="true"]'))) return;
  if (e.key === '/' && !folderMode) { e.preventDefault(); $('search').focus(); }
  else if (e.key === 'u') { e.preventDefault(); back(); }
  else if (e.key === 'j' || e.key === 'k') {
    e.preventDefault(); if (!threads.length) return;
    const index = Math.max(0, Math.min(threads.length - 1, selected < 0 ? 0 : selected + (e.key === 'j' ? 1 : -1)));
    if (document.body.dataset.pane === 'reader') openThread(index);
    else { selected = index; renderThreads(); $('threads').children[index]?.focus(); }
  } else if (e.key === 'Enter' && !e.composedPath().some(n => n.matches?.('button,summary,[role="link"]')) && selected >= 0) { e.preventDefault(); openThread(selected); }
});
// 0.13.0: the mail chat - the person's chat in mode "Почта" with this page as its viewer on the left
$('agent').addEventListener('click', async () => {
  try {
    const place = await coExt.call('mail_agent_place', {});
    if (place.error) throw new Error(place.error);
    await coExt.req('chat.open', {projectId: place.projectId, ...(place.chatId ? {chatId: place.chatId} : {}), viewer: 'Почта'});
  } catch (err) { note(err.message === 'no_project' ? 'Нет проекта для чата почты: создайте проект в CO' : 'Не удалось открыть чат почты'); }
});
coExt.ready.then(ctx => {
  pageCtx = ctx; theme(ctx); title(0);
  folderMode = ctx.slot === 'ui.chatPart';
  cardMode = ctx.slot === 'ui.messageCard';
  if (cardMode) {
    cardId = ctx.card && DRAFT_ID.test(String(ctx.card.id || '')) ? ctx.card.id : '';
    document.body.classList.add('in-card');
    $('card-bar').hidden = false;
    new ResizeObserver(fit).observe(document.body);
    if (!cardId) { cardState('Неверная ссылка на черновик', true); return; }
  }
  // ✉ opened from a card: that draft in the composer
  const want = DRAFT_ID.exec(String(ctx.params?.draft || ''));
  if (ctx.slot === 'ui.page' && want) wantDraft = want[0];
  // 0.24.0: the desk widget asks for one thread of the Inbox (coExt.storage 'openThread', or ?thread=<id> on the bare page)
  const wantThread = /^[A-Za-z0-9_-]{1,64}$/.exec(String(ctx.params?.thread || ''));
  if (ctx.slot === 'ui.page' && wantThread && !want) pendingThread = wantThread[0];
  if (ctx.slot === 'ui.page' && !want) takeAsked(false);
  if (folderMode) {
    folderChat = folderOf(ctx);
    document.body.classList.add('in-folder');
    document.querySelector('.topbar h1').textContent = 'Переписка';
    pane('list');
    coExt.size(0, 620, false);
  }
  $('agent').hidden = ctx.slot !== 'ui.page';  // next to the chat (viewer) the chat is already there
  const doc = /^Почта (?:t-([A-Za-z0-9_-]{1,64})|c)$/.exec(String(ctx.params?.mail || ''));
  const here = ctx.chat && typeof ctx.chat.id === 'string' ? ctx.chat : null;
  if (ctx.slot === 'ui.panel' && doc && here) wanted = {view: {chat: here.id, title: here.title || 'Этот чат'}, thread: doc[1] || null};
  coExt.on('context', nextCtx => {
    closeAI();
    // The core keys this frame by chat id. Never reuse a draft or reader for a different chat.
    if (folderMode && JSON.stringify(folderOf(nextCtx)) !== JSON.stringify(folderChat)) { location.reload(); return; }
    if (cardMode && ((nextCtx.card || {}).id !== cardId || JSON.stringify(folderOf(nextCtx)) !== JSON.stringify(folderOf(pageCtx)))) { location.reload(); return; }
    if (folderMode && nextCtx.count !== pageCtx.count) {
      folderDirty = true;
      if (!draft && document.body.dataset.pane === 'list') loadList();
    }
    // the app shown again (it stays alive while hidden): a thread the desk widget asked for meanwhile
    const shown = nextCtx.visible === true && pageCtx.visible !== true;
    pageCtx = nextCtx; theme(nextCtx); status();
    if (shown && ctx.slot === 'ui.page') takeAsked(true);
  });
  status();
}).catch(err => error($('connection'), err, () => location.reload()));
// 0.24.0: a thread the desk widget asked for in the last 2 minutes, taken once; live: Mail is already loaded (open it now)
function takeAsked(live) {
  if (!coExt.storage) return;
  coExt.storage.get('openThread').then(raw => {
    if (!raw) return;
    coExt.storage.set('openThread', null).catch(() => {});
    let ask = null;
    try { ask = JSON.parse(raw); } catch (_) { return; }
    const id = /^[A-Za-z0-9_-]{1,64}$/.test(String(ask && ask.thread || '')) ? ask.thread : '';
    if (!id || !(Date.now() - Number(ask.t) < 120000)) return;
    pendingThread = id;
    if (!live) return;
    const i = !query && !chatView && label === 'INBOX' ? threads.findIndex(t => t.thread === id) : -1;
    if (i >= 0) { pendingThread = null; pane('list'); openThread(i); return; }
    label = 'INBOX'; query = ''; chatView = null; $('search').value = ''; renderLabels(); pane('list'); loadList();
  }).catch(() => {});
}
window.addEventListener('pagehide', () => { if (draft && !draft.discarded && !draft.sending) { sync(); flush(draft).catch(() => {}); } clearTimeout(timer); statusTicket++; listTicket++; readTicket++; });
})();
