// ---------------------------------------------------------------------------
// Config + time helpers.
//
// We treat all times as *naive local wall-clock* in America/New_York and pin
// the runtime to UTC so the numeric arithmetic is stable and reproducible
// regardless of where the app runs. This keeps the prototype simple while
// still being explicit about the single-timezone assumption (documented in
// the README under "what I'd improve").
// ---------------------------------------------------------------------------

import 'dotenv/config';

// Pin arithmetic to UTC before any Date math happens elsewhere.
process.env.TZ = 'UTC';

export const CONFIG = {
  port: Number(process.env.PORT ?? 3000),
  mockNow: process.env.MOCK_NOW ?? '2026-05-08T09:00:00',
  displayTz: 'ET',
  anthropicApiKey: process.env.ANTHROPIC_API_KEY,
  anthropicModel: process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-4-6',
  defaultDurationMinutes: 60,
};

const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];

/** Parse a naive local ISO ("YYYY-MM-DDTHH:mm[:ss]") into UTC-based epoch ms. */
export function toEpoch(localIso: string): number {
  const m = localIso.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return NaN;
  const [, y, mo, d, h, mi, s] = m;
  return Date.UTC(+y, +mo - 1, +d, +h, +mi, s ? +s : 0);
}

/** Build a Date (UTC-backed) usable as a chrono reference. */
export function refDate(): Date {
  return new Date(toEpoch(CONFIG.mockNow));
}

/** Convert a UTC-backed Date to a naive local ISO string. */
export function toLocalIso(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}-${p(date.getUTCMonth() + 1)}-${p(date.getUTCDate())}T${p(date.getUTCHours())}:${p(date.getUTCMinutes())}:00`;
}

export function dayKey(localIso: string): string {
  const d = new Date(toEpoch(localIso));
  return DAY_KEYS[d.getUTCDay()];
}

/** "HH:MM" (24h) portion. */
export function timeHHMM(localIso: string): string {
  const d = new Date(toEpoch(localIso));
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

/** Minutes past midnight for a "HH:MM" string. */
export function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

/** Human display, e.g. "Tuesday, May 12, 2026 at 2:00 PM ET". */
export function formatLocal(localIso: string): string {
  const d = new Date(toEpoch(localIso));
  const day = DAY_NAMES[d.getUTCDay()];
  const month = MONTHS[d.getUTCMonth()];
  let h = d.getUTCHours();
  const min = d.getUTCMinutes();
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${day}, ${month} ${d.getUTCDate()}, ${d.getUTCFullYear()} at ${h}:${p(min)} ${ampm} ${CONFIG.displayTz}`;
}

export function addMinutes(localIso: string, mins: number): string {
  return toLocalIso(new Date(toEpoch(localIso) + mins * 60000));
}

/** True if [aStart,aEnd) overlaps [bStart,bEnd). */
export function overlaps(aStart: string, aDur: number, bStart: string, bDur: number): boolean {
  const a1 = toEpoch(aStart);
  const a2 = a1 + aDur * 60000;
  const b1 = toEpoch(bStart);
  const b2 = b1 + bDur * 60000;
  return a1 < b2 && b1 < a2;
}
