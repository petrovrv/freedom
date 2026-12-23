// SPDX-License-Identifier: AGPL-3.0-or-later
import { lazy, Suspense, type ComponentType } from 'react';

// vNEXT: keep the surrounding shell visible while a non-startup view loads.
export function lazyView<P extends object>(load: () => Promise<{ default: ComponentType<P> }>): ComponentType<P> {
  const View = lazy(load);
  return function DeferredView(props: P) {
    return <Suspense fallback={<div className="muted small pad" role="status">Loading…</div>}><View {...props} /></Suspense>;
  };
}
