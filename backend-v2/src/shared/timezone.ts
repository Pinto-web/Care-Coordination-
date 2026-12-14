export const DEFAULT_TIMEZONE = 'Asia/Kolkata';

export interface LocalClock {
  timeZone: string;
  dateStr: string;      // YYYY-MM-DD in patient's local timezone
  yesterdayStr: string; // YYYY-MM-DD for previous calendar day
  hour: number;         // 0-23
  minute: number;       // 0-59
  minutesSinceMidnight: number;
}

/** Validate an IANA timezone identifier (e.g. 'Asia/Kolkata', 'America/New_York'). */
export function isValidTimeZone(tz?: string | null): boolean {
  if (!tz || typeof tz !== 'string' || !tz.trim()) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz.trim() });
    return true;
  } catch {
    return false;
  }
}

/** Return the given timezone if valid, otherwise fall back to DEFAULT_TIMEZONE. */
export function resolveTimeZone(tz?: string | null): string {
  return isValidTimeZone(tz) ? tz!.trim() : DEFAULT_TIMEZONE;
}

const DATE_STR_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Strictly validate a YYYY-MM-DD calendar date string (rejects malformed or impossible dates like 2026-02-30). */
export function isValidDateStr(dateStr?: string | null): boolean {
  if (!dateStr || typeof dateStr !== 'string') return false;
  const m = DATE_STR_RE.exec(dateStr.trim());
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/** Shift a YYYY-MM-DD calendar date by `deltaDays` using UTC arithmetic (DST-safe). */
export function shiftDateStr(dateStr: string, deltaDays: number): string {
  if (!isValidDateStr(dateStr)) {
    throw new Error(`Invalid date string "${dateStr}". Expected YYYY-MM-DD.`);
  }
  const [y, m, d] = dateStr.trim().split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/** Return short English weekday ('Mon', 'Tue', ...) for a YYYY-MM-DD calendar date without host-TZ drift. */
export function weekdayShort(dateStr: string): string {
  if (!isValidDateStr(dateStr)) return '';
  const [y, m, d] = dateStr.trim().split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
}

/** Compute local calendar date, yesterday's date, hour, and minutes since midnight for an IANA timezone. */
export function getLocalClock(now = new Date(), timeZone?: string | null): LocalClock {
  const tz = resolveTimeZone(timeZone);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);

  const map = new Map(parts.map((p) => [p.type, p.value]));
  const year = map.get('year') ?? String(now.getUTCFullYear());
  const month = map.get('month') ?? String(now.getUTCMonth() + 1).padStart(2, '0');
  const day = map.get('day') ?? String(now.getUTCDate()).padStart(2, '0');
  const rawHour = Number(map.get('hour') ?? '0');
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(map.get('minute') ?? '0');

  const dateStr = `${year}-${month}-${day}`;
  const yesterdayStr = shiftDateStr(dateStr, -1);

  return {
    timeZone: tz,
    dateStr,
    yesterdayStr,
    hour,
    minute,
    minutesSinceMidnight: hour * 60 + minute,
  };
}
