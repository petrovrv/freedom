// SPDX-License-Identifier: AGPL-3.0-or-later
// 0.162.0: browsers name every image pasted from the clipboard "image.png" (screenshot tools: "Screenshot …", "blob").
// Such a name says nothing about the content: a paste gets its own name paste-YYYYMMDD-HHMMSS[-N].<ext>, and a file
// with a generated name is never taken as a new version of a chat file of the same name.

const IMAGE_EXT = /^\.(png|jpe?g|gif|webp|bmp|avif|heic|heif|tiff?)$/i;
const GENERIC =/^(image|img|blob|untitled|clipboard|pasted ?image|paste-\d{8}-\d{6}(-\d+)?|screen ?shot.*|снимок экрана.*|скриншот.*)$/iu;

// "image.png", "image (3).png", "Screenshot 2026-12-02 101112.png", "blob", "paste-20261202-101112-2.png"
export function isGenericUploadName(name: string): boolean {
  const base = (name.split(/[\\/]/).pop() || name).normalize('NFC').trim();
  const dot = base.lastIndexOf('.');
  if (dot > 0 && !IMAGE_EXT.test(base.slice(dot))) return false; // "image.docx", "Screenshot notes.txt" keep their versions
  const stem = (dot > 0 ? base.slice(0, dot) : base).replace(/\s*\(\d+\)$/, '').trim();
  return GENERIC.test(stem);
}

const EXT: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp', 'image/avif': 'avif',
  'image/svg+xml': 'svg', 'image/heic': 'heic', 'image/tiff': 'tif', 'application/pdf': 'pdf', 'text/plain': 'txt',
};

// Files of one paste: generic names become paste-<local time>[-N].<ext by MIME>, real file names (copied in Explorer) stay.
export function namePasted(list: FileList | File[], now = new Date()): File[] {
  const arr = Array.from(list);
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  const renamed = arr.filter((f) => isGenericUploadName(f.name)).length;
  let n = 0;
  return arr.map((f) => {
    if (!isGenericUploadName(f.name)) return f;
    const dot = f.name.lastIndexOf('.');
    const ext = EXT[f.type] || (dot > 0 ? f.name.slice(dot + 1).toLowerCase() : 'bin');
    const name = `paste-${stamp}${renamed > 1 ? `-${++n}` : ''}.${ext}`;
    return new File([f], name, { type: f.type, lastModified: f.lastModified });
  });
}
