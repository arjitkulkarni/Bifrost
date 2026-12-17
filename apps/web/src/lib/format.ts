/**
 * Display formatting helpers. Pure and locale-pinned ('en') so output is deterministic in tests
 * and identical for every reviewer looking at the same evidence. Missing values render as an
 * em dash, never as 0, so "no data" is never mistaken for "zero".
 */

export const EMPTY = '—';

type DateInput = string | number | Date | null | undefined;

export function toDate(value: DateInput): Date | null {
  if (value === null || value === undefined || value === '') return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto', style: 'long' });
const dateFmt = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' });
const dateYearFmt = new Intl.DateTimeFormat('en', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
const dateTimeFmt = new Intl.DateTimeFormat('en', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
const numberFmt = new Intl.NumberFormat('en');
const compactFmt = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });

/** "just now", "5 minutes ago", "yesterday", "3 days ago", then "Dec 3" / "Dec 3, 2025". */
export function formatRelativeTime(value: DateInput, now: number = Date.now()): string {
  const d = toDate(value);
  if (!d) return EMPTY;
  const diffMs = d.getTime() - now;
  const abs = Math.abs(diffMs);
  const sign = diffMs < 0 ? -1 : 1;
  if (abs < 45_000) return 'just now';
  if (abs < 45 * 60_000) return rtf.format(sign * Math.max(1, Math.round(abs / 60_000)), 'minute');
  if (abs < 22 * 3_600_000) return rtf.format(sign * Math.round(abs / 3_600_000), 'hour');
  if (abs < 7 * 86_400_000)
    return rtf.format(sign * Math.max(1, Math.round(abs / 86_400_000)), 'day');
  return formatDate(d, now);
}

/** "Dec 3" for this year, "Dec 3, 2025" otherwise. */
export function formatDate(value: DateInput, now: number = Date.now()): string {
  const d = toDate(value);
  if (!d) return EMPTY;
  return d.getFullYear() === new Date(now).getFullYear()
    ? dateFmt.format(d)
    : dateYearFmt.format(d);
}

/** "Dec 15, 2026, 14:03" (24-hour clock, local time zone). */
export function formatDateTime(value: DateInput): string {
  const d = toDate(value);
  return d ? dateTimeFmt.format(d) : EMPTY;
}

/** "850 ms", "12.4 s", "3 min 05 s", "1 h 12 min", "2 d 4 h". */
export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return EMPTY;
  if (ms < 1_000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) {
    const s = ms / 1_000;
    return `${s < 10 ? s.toFixed(1) : Math.round(s)} s`;
  }
  const totalSeconds = Math.round(ms / 1_000);
  if (totalSeconds < 3_600) {
    const m = Math.floor(totalSeconds / 60);
    const s = totalSeconds % 60;
    return `${m} min ${String(s).padStart(2, '0')} s`;
  }
  const totalMinutes = Math.round(totalSeconds / 60);
  if (totalMinutes < 24 * 60) {
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;
    return m ? `${h} h ${m} min` : `${h} h`;
  }
  const totalHours = Math.round(totalMinutes / 60);
  const d = Math.floor(totalHours / 24);
  const h = totalHours % 24;
  return h ? `${d} d ${h} h` : `${d} d`;
}

/** Duration from minutes (e.g. analytics mean time to decision). */
export const formatMinutes = (minutes: number | null | undefined) =>
  minutes === null || minutes === undefined ? EMPTY : formatDuration(minutes * 60_000);

/**
 * Percent from a 0–100 value: `formatPercent(82.4)` -> "82%".
 * Pass `{ ratio: true }` for 0–1 values, `{ digits: 1 }` for decimals.
 */
export function formatPercent(
  value: number | null | undefined,
  opts: { digits?: number; ratio?: boolean } = {},
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return EMPTY;
  const pct = opts.ratio ? value * 100 : value;
  return `${pct.toFixed(opts.digits ?? 0)}%`;
}

/** USD with 4 decimals by default — AI calls cost fractions of a cent. "$0.0123". */
export function formatUsd(value: number | null | undefined, digits = 4): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return EMPTY;
  return new Intl.NumberFormat('en', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(value);
}

/** "12,345". */
export function formatNumber(value: number | null | undefined, digits?: number): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return EMPTY;
  if (digits !== undefined) {
    return new Intl.NumberFormat('en', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(value);
  }
  return numberFmt.format(value);
}

/** "12.3K", "4.1M". */
export function formatCompact(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return EMPTY;
  return compactFmt.format(value);
}

/**
 * Risk scores have one decimal, as the model reports them: "41.1", "75". Rounding to whole numbers
 * would show 74.6 as 75, which is where the default policy starts to block.
 */
export function formatScore(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return EMPTY;
  return String(Math.round(value * 10) / 10);
}

/** Signed number for deltas and contributions: "+19.5", "−3". */
export function formatSigned(value: number, digits = 0): string {
  const fixed = Math.abs(value).toFixed(digits);
  if (Number(fixed) === 0) return fixed;
  return `${value > 0 ? '+' : '−'}${fixed}`;
}

/** First 7 characters of a commit SHA. */
export function shortSha(sha: string | null | undefined, length = 7): string {
  if (!sha) return EMPTY;
  return sha.slice(0, length);
}

/** `pluralize(3, 'component')` -> "3 components". */
export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${formatNumber(count)} ${count === 1 ? singular : plural}`;
}

/** "1.2 KB", "3.4 MB". */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return EMPTY;
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/** Turns snake_case enum values into sentence case: "api_contract" -> "Api contract". */
export function humanize(value: string): string {
  const spaced = value.replace(/[_-]+/g, ' ').trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}
