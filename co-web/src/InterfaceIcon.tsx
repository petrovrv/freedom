// SPDX-License-Identifier: AGPL-3.0-or-later
// Theme presentation only: stored icon strings and custom images remain intact.
const paths: Record<string, string> = {"chat": "M4 4h16v12H9l-5 4V4z M8 8h8 M8 12h5", "folder": "M3 6h7l2 3h9v11H3V6z", "settings": "M4 6h16 M4 12h16 M4 18h16 M8 3v6 M16 9v6 M10 15v6", "home": "M3 11l9-8 9 8 M6 9v12h12V9 M10 21v-7h4v7", "recent": "M5 5a9 9 0 1 1-2 9 M3 3v5h5 M12 7v5l3 2", "inbox": "M3 5h18v15H3V5z M3 14h5l2 3h4l2-3h5", "apps": "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z", "monitor": "M3 4h18v13H3z M12 17v4 M8 21h8", "file": "M5 3h9l5 5v13H5z M14 3v6h5 M8 13h8 M8 17h6", "info": "M12 11v6 M12 7h.01 M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0", "arrow": "M6 18L18 6 M6 6h12v12", "back": "M20 12H4 M10 6l-6 6 6 6", "menu": "M4 6h16 M4 12h16 M4 18h16"};
const names: Record<string, string> = {"💬": "chat", "📁": "folder", "📂": "folder", "🗂": "folder", "▱": "folder", "⚙": "settings", "⌂": "home", "◷": "recent", "▭": "recent", "🕘": "recent", "↓": "inbox", "⏳": "inbox", "▦": "apps", "🧩": "apps", "🖥": "monitor", "💻": "monitor", "📄": "file", "ⓘ": "info", "↗": "arrow", "←": "back", "☰": "menu"};
/** Amber Calm outline drawing of a known interface symbol, or null; shown only under amber-calm skins (amber.css). */
export function calmLine(icon: string) {
  const path = paths[names[icon.replace(/️/g, '')]];
  return path ? <svg className="interface-icon-line" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d={path} /></svg> : null;
}

/** Only the Amber Calm layer (Settings tiles); everything else goes through SkinGlyph, which adds it too. */
export function InterfaceIcon({ icon }: { icon: string }) {
  const line = calmLine(icon);
  return line ? <><span className="interface-icon-original">{icon}</span>{line}</> : <>{icon}</>;
}
