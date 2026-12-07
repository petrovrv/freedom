// SPDX-License-Identifier: AGPL-3.0-or-later
// Enhance sanitized copy fences; all content enters the DOM as plain text.
export const COPY_BLOCK_NOTE =
  '[CO copyable text] When you provide text the person will copy and paste (messages, letters, translations, commands), ' +
  'put only the exact text to paste in a fenced Markdown block whose language is copy: opening line ```copy, then the text, then closing line ```. ' +
  'CO shows it in a frame with its own Copy button on desktop and phone. Keep labels, explanations and language names outside; ' +
  'use one block per alternative/language. Write plain text inside: no added quotation marks or Markdown formatting. ' +
  'For text containing triple backticks, use a longer backtick fence. Use the existing live draft card when a draft was created, without duplicating it.';

export function mountCopyBlocks(root: HTMLElement): () => void {
  const cleanups: (() => void)[] = [];
  for (const pre of root.querySelectorAll<HTMLPreElement>('pre[data-copy-block]')) {
    const code = pre.querySelector('code');
    if (!code) continue;
    const text = code.textContent || '';
    const ru = (navigator.language || document.documentElement.lang).toLowerCase().startsWith('ru');
    const labels = ru
      ? { copy: 'Копировать', done: 'Скопировано', fail: 'Не удалось скопировать. Выделите текст и скопируйте вручную.', field: 'Текст для копирования' }
      : { copy: 'Copy', done: 'Copied', fail: 'Could not copy. Select the text and copy it manually.', field: 'Text to copy' };
    const box = document.createElement('section');
    box.className = 'copy-block';
    const bar = document.createElement('div');
    bar.className = 'copy-block-bar';
    const status = document.createElement('span');
    status.className = 'copy-block-status';
    status.setAttribute('role', 'status');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'copy-block-button';
    button.textContent = labels.copy;
    const field = document.createElement('textarea');
    field.className = 'copy-block-text';
    field.readOnly = true;
    field.rows = 1;
    field.spellcheck = false;
    field.setAttribute('aria-label', labels.field);
    field.dir = 'auto';
    field.defaultValue = text;
    bar.append(status, button);
    box.append(bar, field);
    pre.replaceWith(box);
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let width = -1;
    const fit = () => {
      if (!active) return;
      field.style.height = 'auto';
      field.style.height = `${field.scrollHeight + 2}px`;
    };
    fit();
    const observer = new ResizeObserver(() => {
      if (field.clientWidth !== width) { width = field.clientWidth; fit(); }
    });
    observer.observe(field);
    void document.fonts.ready.then(fit);
    const copy = async () => {
      clearTimeout(timer);
      status.textContent = '';
      let ok = false;
      try { await navigator.clipboard.writeText(text); ok = true; } catch { /* selection fallback below */ }
      if (!active) return;
      if (!ok) {
        field.focus({ preventScroll: true });
        field.select();
        field.setSelectionRange(0, text.length);
        try { ok = document.execCommand('copy'); } catch { /* keep selected for manual copy */ }
        if (ok) button.focus({ preventScroll: true });
      }
      status.textContent = ok ? labels.done : labels.fail;
      if (ok) timer = setTimeout(() => { if (active) status.textContent = ''; }, 2500);
    };
    button.addEventListener('click', copy);
    cleanups.push(() => {
      active = false;
      clearTimeout(timer);
      observer.disconnect();
      button.removeEventListener('click', copy);
      box.replaceWith(pre); // React StrictMode can run the effect again on the same HTML.
    });
  }
  return () => cleanups.forEach((cleanup) => cleanup());
}
