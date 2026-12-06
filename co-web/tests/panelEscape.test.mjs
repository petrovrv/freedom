import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { chromium } from 'playwright';
const properties = readFileSync(new URL('../src/Properties.tsx', import.meta.url), 'utf8');
assert(!/addEventListener\(['"]keydown/.test(properties), 'Shell alone owns panel Escape');
const helper = ts.transpile(readFileSync(new URL('../src/drawerEscape.ts', import.meta.url), 'utf8'),
  { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 }).replace(/export /g, '');
const browser = await chromium.launch({channel: 'msedge'});
try {
  const page = await browser.newPage();
  for (const pinned of [false, true]) {
    await page.setContent(`<button id="opener">Properties</button><aside class="right side ${pinned ? 'pinned' : 'overlay'}" style="position:absolute"><div class="side-panel" role="dialog"><button id="pin">Pin</button></div></aside>`);
    await page.addScriptTag({content: helper + `
      const opener = document.querySelector('#opener');
      opener.focus();
      window.addEventListener('keydown', e => {
        const overlay = document.querySelector('aside.right.side');
        const blocked = drawerEscapeBlocked(document.querySelectorAll('[role="dialog"], dialog[open]'), overlay);
        dismissDrawer(e, drawerOverlays().side, e.target.tagName === 'INPUT', blocked,
          () => { overlay.remove(); return true; }, () => opener.focus());
      }, {signal: (window.testController = new AbortController()).signal});
    `});
    await page.locator('#pin').focus();
    await page.evaluate(() => document.querySelector('.side-panel').insertAdjacentHTML('beforeend', '<div id="nested" role="dialog">Nested</div>'));
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('aside').count(), 1);
    await page.locator('#nested').evaluate(el => el.remove());
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('aside').count(), 0);
    assert.equal(await page.locator('#opener').evaluate(el => el === document.activeElement), true);
    await page.evaluate(() => window.testController.abort());
    await page.goto('about:blank');
  }
  console.log('PASS panel Escape browser: unpinned and pinned mobile overlays, nested dialog priority, opener focus (6 checks)');
} finally { await browser.close(); }
