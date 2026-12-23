// SPDX-License-Identifier: AGPL-3.0-or-later
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { categorize } from './errors';
import { livePath } from './FileMenu';
import { coreViewKind, fileChatPath } from './fileOpen';
import { askAboutFile, type OpenFileArgs } from './FileViewer';
const TEXT_MAX = 2_000_000;

export default function FileViewer({ f, onClose }: { f: OpenFileArgs; onClose: () => void }) {
  const go = useNavigate();
  const kind = coreViewKind(f.name);
  const [img, setImg] = useState<string | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [cut, setCut] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState('');
  const body = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const downOnBack = useRef(false);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    return () => before?.focus?.();
  }, []);

  useEffect(() => {
    let gone = false;
    let url = '';
    f.load().then((bytes) => {
      if (gone) return;
      if (kind === 'image' && /\.svg$/i.test(f.name)) {
        // a data: URL, not a blob of CO's origin: "open image in new tab" must not run its scripts as CO (review 10g-B)
        const b = new Uint8Array(bytes);
        let s = '';
        for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
        setImg(`data:image/svg+xml;base64,${btoa(s)}`);
      } else if (kind === 'image') {
        url = URL.createObjectURL(new Blob([bytes]));
        setImg(url);
      } else {
        setCut(bytes.byteLength > TEXT_MAX);
        setText(new TextDecoder('utf-8').decode(bytes.slice(0, TEXT_MAX)));
      }
    }).catch((e) => { if (!gone) setErr(categorize(e).message); });
    return () => { gone = true; if (url) URL.revokeObjectURL(url); };
  }, [f, kind]);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); onClose(); } };
    const pick = () => {
      const s = window.getSelection();
      const inside = !!s && s.rangeCount > 0 && !!body.current?.contains(s.getRangeAt(0).commonAncestorContainer);
      setSel(inside ? s!.toString() : '');
    };
    document.addEventListener('keydown', esc);
    document.addEventListener('selectionchange', pick);
    return () => { document.removeEventListener('keydown', esc); document.removeEventListener('selectionchange', pick); };
  }, [onClose]);

  const canAsk = !!f.path && !!fileChatPath(decodeURIComponent(/^\/e\/([^/]+)/.exec(window.location.pathname)?.[1] || ''),
    livePath(f.path), window.location.pathname);
  return (
    // closes on a click that also began on the backdrop: a selection dragged out of the text must not close it
    <div className="modal-back file-viewer-back" onMouseDown={(e) => { downOnBack.current = e.target === e.currentTarget; }}
      onClick={(e) => { if (e.target === e.currentTarget && downOnBack.current) onClose(); }}>
      <div className="modal file-viewer" role="dialog" aria-modal="true" aria-label={f.name} tabIndex={-1} ref={dialog}>
        <div className="file-viewer-bar">
          <strong className="file-viewer-name" title={f.path || f.name}>{f.name}</strong>
          {kind === 'text' && canAsk && (
            <button type="button" className="btn small" disabled={!sel.trim()} title="Select text first; it goes with the file's path into the chat's message box"
              onClick={() => { if (f.path && askAboutFile(go, f.path, sel)) onClose(); }}>Ask in chat</button>
          )}
          <button type="button" className="btn small ghost" onClick={f.fallback}>Download</button>
          <button type="button" className="btn small ghost" aria-label="Close" onClick={onClose}>✕</button>
        </div>
        <div className="file-viewer-body" ref={body}>
          {err ? <div className="error-text small">{err}</div>
            : img ? <img src={img} alt={f.name} />
              : text !== null ? <pre className="file-viewer-text">{text}{cut ? '\n… (the rest of the file is not shown; download it)' : ''}</pre>
                : <div className="muted small">Loading…</div>}
        </div>
      </div>
    </div>
  );
}
