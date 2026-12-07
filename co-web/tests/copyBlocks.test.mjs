// SPDX-License-Identifier: AGPL-3.0-or-later
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'vite';
import { chromium } from 'playwright';

const server = await createServer({ cacheDir: resolve(tmpdir(), 'copy-blocks-vite-' + process.pid), server: { host: '127.0.0.1', port: 0 }, plugins: [{
  name: 'copy-test-page', configureServer(s) {
    s.middlewares.use('/__copy-test', async (_req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end(await s.transformIndexHtml('/__copy-test', `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body>
        <main style="padding:16px;max-width:760px;margin:auto"><div id="root"></div></main>
        <script type="module">
          import React from 'react';
          import {createRoot} from 'react-dom/client';
          import {Markdown} from '/src/Markdown.tsx';
          import {extractQuickReplies} from '/src/quickReplies.ts';
          import {extractCards} from '/src/messageCards.ts';
          import {stripTitleMarker} from '/src/chatTitle.ts';
          import '/src/styles.css';
          const root = createRoot(document.getElementById('root'));
          window.renderCopy = text => {
            const quick = extractQuickReplies(stripTitleMarker(text));
            const shown = extractCards(quick.text);
            window.extracted = {quick, shown};
            root.render(React.createElement(React.StrictMode, null, React.createElement(Markdown, {text: shown.text})));
          };
          window.renderCopy('Ready');
        </script></body></html>`));
    });
  },
}] });
await server.listen();
const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await chromium.launch({channel: 'msedge'});
const screenshots = process.env.COPY_BLOCK_SCREENSHOTS;
if (screenshots) mkdirSync(screenshots, {recursive: true});
let checks = 0;
const eq = (actual, expected, label) => { assert.deepEqual(actual, expected, label); checks++; };
try {
  for (const mobile of [false, true]) {
    const context = await browser.newContext({viewport: mobile ? {width: 390, height: 844} : {width: 1080, height: 900},
      isMobile: mobile, hasTouch: mobile, locale: 'ru-RU', permissions: ['clipboard-read', 'clipboard-write']});
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(origin + '/__copy-test');
    await page.waitForFunction(() => window.renderCopy);
    const render = async text => {
      await page.evaluate(text => window.renderCopy(text), text);
      await page.waitForTimeout(120);
    };
    const text = 'Здравствуйте!\n\nСпасибо за ваше сообщение.\nhttps://example.org/a?x=1&y=2\n€50, $x$, *буквально*, <b>текст</b> и "кавычки".\n\nС уважением,\nАлексей';
    await render('Текст для отправки:\n\n```copy\n' + text + '\n```\n\nПояснение вне рамки.\n\n```copy\nSecond variant\n```\n\n```js\nconsole.log(1)\n```');
    eq(await page.evaluate(() => innerWidth), mobile ? 390 : 1080, 'actual CSS viewport');
    eq(await page.locator('.copy-block').count(), 2, 'two distinct frames');
    eq(await page.locator('.copy-block-text').first().inputValue(), text, 'literal text');
    eq(await page.locator('pre code.language-js').count(), 1, 'ordinary code unchanged');
    await page.locator('.copy-block-button').first().click();
    eq(await page.evaluate(() => navigator.clipboard.readText()).then(text => text.replace(/\r\n/g, '\n')), text, 'actual clipboard only block');
    eq(await page.locator('.copy-block-status').first().innerText(), 'Скопировано', 'success feedback');
    await page.locator('.copy-block-button').nth(1).click();
    eq(await page.evaluate(() => navigator.clipboard.readText()), 'Second variant', 'independent buttons');
    await page.locator('.copy-block-text').first().focus();
    await page.keyboard.press('Control+A');
    eq(await page.locator('.copy-block-text').first().evaluate(e => e.value.slice(e.selectionStart, e.selectionEnd)), text, 'select all scoped to field');
    eq(await page.locator('.copy-block-text').first().evaluate(e => e.readOnly), true, 'readonly');
    eq(await page.locator('.copy-block-text').first().evaluate(e => e.scrollHeight <= e.clientHeight + 2), true, 'full text visible');
    eq(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no horizontal overflow');
    eq(await page.locator('.copy-block-button').first().evaluate(e => e.getBoundingClientRect().height >= 44), true, 'touch target');
    await page.locator('.copy-block-text').first().evaluate(e => { e.setSelectionRange(0, 0); e.blur(); });
    if (screenshots) await page.screenshot({path: resolve(screenshots, mobile ? 'copy-block-mobile.png' : 'copy-block-desktop.png'), fullPage:true});

    // Denied async API uses real browser selection-copy; both failing must never claim success.
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {configurable: true, value: {writeText: async () => {throw Error('denied')}}}));
    await page.locator('.copy-block-button').first().click();
    eq(await page.locator('.copy-block-status').first().innerText(), 'Скопировано', 'legacy copy fallback');
    await page.evaluate(() => {document.execCommand = () => false;});
    await page.locator('.copy-block-button').first().click();
    eq(await page.locator('.copy-block-status').first().innerText(), 'Не удалось скопировать. Выделите текст и скопируйте вручную.', 'truthful denied feedback');
    eq(await page.locator('.copy-block-text').first().evaluate(e => e.selectionStart === 0 && e.selectionEnd === e.value.length), true, 'manual fallback selected');

    const literal = 'First\n\n\nFourth\n[[chat-title: literal title]]\n[[options: keep | literal]]\n[[card calendar/event id=literal]]\naiwb://demo/co/chat/EXAMPLE';
    await render('```copy\n' + literal + '\n```\n\n[[options: Continue | Stop]]\n\n[[card calendar/event id=outside]]\n\n[[chat-title: Outside title]]');
    eq(await page.locator('.copy-block-text').inputValue(), literal, 'preprocessors preserve exact content');
    eq(await page.evaluate(() => window.extracted.quick.options), ['Continue', 'Stop'], 'only outside options');
    eq(await page.locator('.copy-block .obj-chip').count(), 0, 'address in copy stays literal');

    await render('```copy\nAdjacent\n```\n[[card calendar/event id=adjacent]]');
    eq(await page.evaluate(() => window.extracted.shown.cards.length), 1, 'card directly after fence');
    await render('- Code:\n\n  ```js\n  x\n  ```\n\n- [[ask: Question? | A | B]]');
    eq(await page.evaluate(() => window.extracted.quick.asks.length), 1, 'question next to code in list');
    await render('- Draft:\n\n  ```copy\n  First\n\n\n  Last\n  [[chat-title: literal]]\n  ```\n\n- [[ask: Question? | A | B]]');
    eq(await page.evaluate(() => window.extracted.quick.asks.length), 1, 'question next to copy in list');
    eq(await page.locator('.copy-block-text').inputValue(), 'First\n\n\nLast\n[[chat-title: literal]]', 'nested copy remains literal');
    await render('- Code:\n\n  ```copy\n  x\n  ```\n\n  [[card calendar/event id=nested]]');
    eq(await page.evaluate(() => window.extracted.shown.cards.length), 0, 'nested card remains text');
    const longFence = 'Keep ``` and $x$ and \\(a+b\\) literal\n\nEnd\n';
    await render('````copy\n' + longFence + '\n````');
    eq(await page.locator('.copy-block-text').inputValue(), longFence, 'longer fence and final blank line');
    await render('```copy\n</code></pre><img src=x onerror="window.xss=1"><script>window.xss=1</script>\n```');
    eq(await page.evaluate(() => window.xss || 0), 0, 'HTML inert');
    eq(await page.locator('.copy-block img, .copy-block script').count(), 0, 'no HTML nodes');
    await render('```copy\npartial');
    eq(await page.locator('.copy-block-text').inputValue(), 'partial', 'streaming fence');
    await render('```copy\ncompleted\n```');
    eq(await page.locator('.copy-block-text').inputValue(), 'completed', 'updated text');
    await render('No block');
    eq(await page.locator('.copy-block').count(), 0, 'unmount cleanup');
    eq(errors, [], 'no runtime errors');
    await context.close();
  }
  console.log(`PASS copy blocks: ${checks} browser checks (desktop + mobile emulation)`);
} finally { await browser.close(); await server.close(); }
