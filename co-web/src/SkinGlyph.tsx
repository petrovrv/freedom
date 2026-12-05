// SPDX-License-Identifier: AGPL-3.0-or-later
import { calmLine } from './InterfaceIcon';
const drawings: Record<string, React.ReactNode> = {
"eye": <><path d="M2 13Q11 2 22 12Q13 23 2 13ZM3 12Q12 4 21 13M5 8 3 5M10 6 9 2M16 7 18 3M20 10 23 7"/><path d="M14 9c-5-3-7 6-2 7 5 1 5-6 2-7Z"/><path d="m12 11 1 3"/></>,
"galaxy": <><path d="M12 11c5-5 10 0 6 5-5 6-15 2-13-5C7 3 20 2 22 9M12 13c-5 5-10 0-6-5 5-6 15-2 13 5-2 8-15 9-17 2"/><path d="m12 9 1 3-2 2-1-2Z M3 2v3M1.5 3.5h3M21 19v3M19.5 20.5h3"/></>,
"home": <><path d="M17 3C3 0-3 19 12 22c5 0 8-3 10-7C9 19 6 7 17 3Z M19 2l1 3 3 1-3 1-1 3-1-3-3-1 3-1Z"/></>,
"star": <><path d="m12 2 2 7 8 1-6 5 2 7-7-4-7 3 3-8-5-5 8 1Z"/></>,
"pin": <><path d="M12 22S3 13 5 7C7-1 21 1 20 10c-1 5-8 12-8 12ZM12 6c-5 0-4 7 1 6 4-1 3-6-1-6"/></>,
"settings": <><path d="m5 3-1 18M12 2l1 20M20 3l-1 18M1 8l7 1M9 16l8-1M16 7l7-1"/></>,
"file": <><path d="m5 2 10 1 5 5-1 14-15-1ZM14 3v6l6-1M8 13l8-1M7 17h8"/></>,
"plus": <><path d="m12 3-1 18M3 11l18 1"/></>,
"arrow": <><path d="m5 19 14-14M8 4l12 1-1 12"/></>,
"moon": <><path d="M17 3C3 0-3 19 12 22c5 0 8-3 10-7C9 19 6 7 17 3Z"/></>,
};
drawings.speak = <><path d="M3 12c4-5 14-5 18 0-5 6-13 6-18 0ZM3 12c6 2 12 2 18 0M5 5 3 3M12 4V1M19 5l2-2"/></>;
drawings.search = <><path d="M15 4C5-2-2 12 7 16c10 5 16-9 8-12ZM15 15l7 7M17 15l5 5"/></>;
drawings.datebook = <><path d="m4 5 16-1 1 17-18 1ZM8 2v6M16 1v6M4 10l16-1M7 14l3-1M14 13h3M7 18h3M14 17h3"/></>;
drawings.close = <path d="m5 4 15 16M19 4 5 17"/>;
drawings.mail = <path d="m2 5 19 1 1 14-20-1ZM3 6l9 8 9-7"/>;
drawings.check = <path d="m3 12 6 7L21 4M4 12l5 5"/>;
drawings.chevron = <path d="m8 3 9 9-10 9"/>;
drawings.menu = <path d="m3 6 18-1M4 12l16 1M3 19l18-1"/>;
drawings.hourglass = <path d="m5 3 14-1M6 3c0 6 12 12 12 18M18 3c0 6-12 12-12 18M4 22l16-1M9 18l3-3 3 3"/>;
drawings.shield = <path d="M12 2 3 6c0 9 4 14 9 16 6-3 9-9 9-16ZM7 12l3 4 7-8"/>;
drawings.sparkle = <path d="m12 2 3 7 7 3-8 3-2 7-3-8-7-2 8-3Z"/>;
drawings.bell = <path d="m3 18 18-1M5 16c-1-12 15-12 14 0ZM10 5l4-1M12 2v3M2 21l20-1"/>;
drawings.house = <path d="m2 11 10-9 10 10M5 10l-1 12 16-1-1-11M10 21v-7l5-1v8M17 3v4"/>;
drawings.book = <path d="M12 5Q6 1 2 4l1 16q5-3 10 1 4-4 9-2L21 3q-5-1-9 2Zm0 0 1 16M5 8l4 1M16 8l3-1"/>;
drawings.globe = <path d="M12 2C-2 2-1 22 12 22S26 2 12 2ZM12 2c-7 6-6 14 0 20 6-6 7-14 0-20ZM3 8l18 1M3 16l18-1"/>;
drawings.clip = <path d="m8 13 8-8c5-4 9 2 5 6L10 22c-6 4-11-3-7-8L14 3M7 15l8-8c2-2 4 0 2 2l-8 9"/>;
drawings.picture = <path d="m3 3 18 1-1 18L2 21ZM4 18l5-7 5 5 3-4 3 6M15 7h1"/>;
drawings.device = <path d="m7 2 12 1-1 19-12-1ZM7 17h11M11 20h3"/>;
const aliases: Record<string,string> = {"\ud83d\udcac": "eye", "\u25f7": "eye", "\ud83d\udd58": "eye", "\ud83d\udcc1": "galaxy", "\ud83d\udcc2": "galaxy", "\ud83d\uddc2": "galaxy", "\u25b1": "galaxy", "\u2302": "home", "\ud83c\udfe0": "home", "\u25a6": "star", "\u2699": "settings", "\u2699\ufe0f": "settings", "\ud83d\udccd": "pin", "\u2193": "arrow", "\u25ad": "eye"};
export function SkinGlyph({icon, fallback}: {icon:string; fallback?:string}) {
 const extra: Record<string,string> = {'🛎':'bell','🔔':'bell','🏠':'house','🏡':'house','📚':'book','🎓':'book','🌐':'globe','📎':'clip','🖼':'picture','🎨':'picture','📱':'device','📮':'mail','🔎':'search','🔊':'speak','🔈':'speak','☰':'menu','🖥':'file','🧩':'star','⏳':'hourglass','📥':'mail','⏰':'datebook','🕘':'eye','🛡':'shield','🎤':'speak','🎙':'speak','🗣':'speak','🔍':'search','📅':'datebook','🗓':'datebook','✉':'mail','📧':'mail','+':'plus','×':'close','✕':'close','✓':'check','↗':'arrow','⚙':'settings','🗂':'galaxy','💻':'file','📄':'file','⌃':'chevron'};
 const clean=icon.replace(/\ufe0f/g,'');
 const drawing=drawings[extra[clean] || aliases[icon] || aliases[clean] || clean] || (fallback ? drawings[fallback] : undefined);
 // CO Web 0.168.0: the Amber Calm outline line rides on the same layer; each skin hides only the original it replaces.
 const line=calmLine(icon);
 if (!drawing && !line) return <>{icon}</>;
 const original=[drawing ? 'skin-original' : '', line ? 'interface-icon-original' : ''].filter(Boolean).join(' ');
 return <><span className={original}>{icon}</span>{drawing && <svg className="grunge-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">{drawing}</svg>}{line}</>;
}
