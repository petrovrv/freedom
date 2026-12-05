// SPDX-License-Identifier: AGPL-3.0-or-later
const drawings: Record<string, React.ReactNode> = {
"eye": <><path d="M2 13Q11 2 22 12Q13 23 2 13ZM3 12Q12 4 21 13M5 8 3 5M10 6 9 2M16 7 18 3M20 10 23 7"/><path d="M14 9c-5-3-7 6-2 7 5 1 5-6 2-7Z"/><path d="m12 11 1 3"/></>,
"galaxy": <><path d="M12 11c5-5 10 0 6 5-5 6-15 2-13-5C7 3 20 2 22 9M12 13c-5 5-10 0-6-5 5-6 15-2 13 5-2 8-15 9-17 2"/><path d="m12 9 1 3-2 2-1-2Z M3 2v3M1.5 3.5h3M21 19v3M19.5 20.5h3"/></>,
"home": <><path d="m2 11 10-8 10 9M5 10l-1 11 6-1 1-7 4 1v7l5-1-1-10M4 6 3 3"/></>,
"star": <><path d="m12 2 2 7 8 1-6 5 2 7-7-4-7 3 3-8-5-5 8 1Z"/></>,
"pin": <><path d="M12 22S3 13 5 7C7-1 21 1 20 10c-1 5-8 12-8 12ZM12 6c-5 0-4 7 1 6 4-1 3-6-1-6"/></>,
"settings": <><path d="m5 3-1 18M12 2l1 20M20 3l-1 18M1 8l7 1M9 16l8-1M16 7l7-1"/></>,
"file": <><path d="m5 2 10 1 5 5-1 14-15-1ZM14 3v6l6-1M8 13l8-1M7 17h8"/></>,
"plus": <><path d="m12 3-1 18M3 11l18 1"/></>,
"arrow": <><path d="m5 19 14-14M8 4l12 1-1 12"/></>,
"moon": <><path d="M17 3C3 0-3 19 12 22c5 0 8-3 10-7C9 19 6 7 17 3Z"/></>,
};
const aliases: Record<string,string> = {"\ud83d\udcac": "eye", "\u25f7": "eye", "\ud83d\udd58": "eye", "\ud83d\udcc1": "galaxy", "\ud83d\udcc2": "galaxy", "\ud83d\uddc2": "galaxy", "\u25b1": "galaxy", "\u2302": "home", "\ud83c\udfe0": "home", "\u25a6": "star", "\u2699": "settings", "\u2699\ufe0f": "settings", "\ud83d\udccd": "pin", "\u2193": "arrow", "\u25ad": "eye"};
export function SkinGlyph({icon}: {icon:string}) {
 const drawing=drawings[aliases[icon]];
 return drawing ? <><span className="skin-original">{icon}</span><svg className="grunge-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">{drawing}</svg></> : <>{icon}</>;
}
