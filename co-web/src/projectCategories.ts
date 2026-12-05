// SPDX-License-Identifier: AGPL-3.0-or-later
// Categories of projects on Home (personal presentation only: never the permissions or the kind of a project). Kept in
// this browser per environment; a project without the person's own category gets one guessed from its title.
// Shared by Home of the amber and Grunge skins (ProjectOverview.tsx) and the desk widget Projects by category (0.170.0).
import type { Project } from './types';

export const categoryKey = (env: string): string => 'co.projectTypes.v1.' + encodeURIComponent(env);

export function readCategories(env: string): Record<string, string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(categoryKey(env)) || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([, v]) => typeof v === 'string' && v.length <= 40));
  } catch { return {}; }
}

/** Saves one category; false when this browser keeps nothing (private mode, storage full). */
export function saveCategory(env: string, types: Record<string, string>, id: string, value: string): Record<string, string> | null {
  const next = { ...types, [id]: value.trim().slice(0, 40) };
  try { localStorage.setItem(categoryKey(env), JSON.stringify(next)); return next; } catch { return null; }
}

export function categoryOf(p: Project, types: Record<string, string>): string {
  if (Object.hasOwn(types, p.projectId)) return (types[p.projectId] || '').trim() || 'Other';
  const text = p.title.toLowerCase();
  if (/\b(mac|macbook|software|computer)\b/.test(text)) return 'This Mac';
  if (/\b(university|universiteit|course|exam|lecture|stud(?:y|ies)|bachelor|master|thesis)\b/.test(text)) return 'University';
  return document.documentElement.dataset.skinStyle === 'grunge' ? 'Personal' : 'Other';
}

/** The projects Home shows: not archived, not the family room, not the Inbox. */
export const homeProjects = (projects: Project[] | null): Project[] => (projects || []).filter((p) => !p.archived && !p.family && !p.inbox);
