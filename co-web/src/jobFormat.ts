// SPDX-License-Identifier: AGPL-3.0-or-later
export function fmtMs(ms: number | null | undefined): string {
  if (ms == null) return '—';
  if (ms < 1000) return `${ms} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(s < 10 ? 1 : 0)} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${Math.round(s - m * 60)} s`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

export function fmtTok(n: number | null | undefined): string {
  if (n == null) return '—';
  return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n);
}

export function fmtUsd(stats: { costUsd: number | null; apiUsd: number | null }): string {
  if (stats.apiUsd == null) return '';
  const v = stats.apiUsd >= 10 ? stats.apiUsd.toFixed(0) : stats.apiUsd.toFixed(2);
  return stats.costUsd != null ? `$${v} API-equivalent` : `≈$${v} API-equivalent (price table)`;
}

