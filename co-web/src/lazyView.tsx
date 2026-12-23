// SPDX-License-Identifier: AGPL-3.0-or-later
import { Component, lazy, Suspense, type ComponentType, type ReactNode } from 'react';
import { dropShellCache, reloadOnceForNewBuild } from './staleBuild';

// vNEXT: a lazy screen that fails to load (the chunk is gone after a deploy) must not blank the whole page.
export class ViewBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="banner" role="alert">
        <span>This screen could not be loaded: CO was probably updated.</span>
        <button className="btn small" onClick={() => void dropShellCache().finally(() => window.location.reload())}>Refresh</button>
      </div>
    );
  }
}

// vNEXT: keep the surrounding shell visible while a non-startup view loads.
export function lazyView<P extends object>(load: () => Promise<{ default: ComponentType<P> }>): ComponentType<P> {
  // the reload guard is not cleared by other chunks that load fine: a chunk that keeps failing must end at the button
  const View = lazy(() => load().catch(
    (e) => {
      // one reload (flag in sessionStorage) fetches the new build; after that the boundary shows the button
      if (reloadOnceForNewBuild()) return new Promise<never>(() => undefined);
      throw e;
    },
  ));
  return function DeferredView(props: P) {
    return <ViewBoundary><Suspense fallback={<div className="muted small pad" role="status">Loading…</div>}><View {...props} /></Suspense></ViewBoundary>;
  };
}
