// SPDX-License-Identifier: AGPL-3.0-or-later
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import './styles.css';
import { rememberMirrorHash } from './objMirror';
import { SKIN_EVENT } from './skins';
import { reloadOnceForNewBuild } from './staleBuild';
// vNEXT: a preloaded chunk that is gone after a deploy: reload once (the boundary of lazyView shows the button if that does not help)
window.addEventListener('vite:preloadError', (e) => { if (reloadOnceForNewBuild()) e.preventDefault(); });
function loadSkinCss() {
  const { skin, skinStyle, skinIcons, skinFont } = document.documentElement.dataset;
  if (skin?.startsWith('amber')) void import('./amber.css');
  // grunge.css also carries the drawn icons and the Grenze font, which any v2 skin may pick on its own
  if (skinStyle === 'grunge' || skinIcons === 'drawn' || skinFont === 'grenze') void import('./grunge.css');
  if (skin && skin !== 'system') void import('./skin-v2.css');
}
window.addEventListener(SKIN_EVENT, loadSkinCss);
loadSkinCss();

// F16b-3: a /o/#… link opened before sign-in keeps its address over the sign-in redirect
rememberMirrorHash(location.pathname, location.hash);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  });
}
