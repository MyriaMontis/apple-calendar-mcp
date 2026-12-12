/** Small time zone helpers (Intl only, no external libraries) */

export const DEFAULT_TZ = "Asia/Tokyo";

const dtfCache = new Map<string, Intl.DateTimeFormat>();

function dtf(tz: string): Intl.DateTimeFormat {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    dtfCache.set(tz, f);
  }
  return f;
}

export function isValidTimeZone(tz: string | undefined | null): tz is string {
  if (!tz) return false;
  try {
    dtf(tz);
    return true;
  } catch {
    return false;
  }
}

interface WallTime {
  year: number;
  month: number; // 1-12
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** Break a UTC instant into wall-clock fields in the given time zone */
export function wallTimeInZone(date: Date, tz: string): WallTime {
  const parts = dtf(tz).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour") % 24,
    minute: get("minute"),
    second: get("second"),
  };
}

/** Offset from UTC at that instant (milliseconds) */
export function zoneOffsetMs(date: Date, tz: string): number {
  const w = wallTimeInZone(date, tz);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** Convert a wall-clock time in the given time zone to a UTC instant */
export function zonedWallTimeToDate(w: WallTime, tz: string): Date {
  const guess = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  let result = guess - zoneOffsetMs(new Date(guess), tz);
  // Adjust once more to handle daylight saving transitions
  const second = guess - zoneOffsetMs(new Date(result), tz);
  if (second !== result) result = second;
  return new Date(result);
}

const pad = (n: number, len = 2) => String(n).padStart(len, "0");

function offsetString(ms: number): string {
  const sign = ms >= 0 ? "+" : "-";
  const abs = Math.abs(ms) / 60000;
  return `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** e.g. 2026-12-12T14:00+09:00 */
export function formatDateTime(date: Date, tz: string): string {
  const w = wallTimeInZone(date, tz);
  return `${w.year}-${pad(w.month)}-${pad(w.day)}T${pad(w.hour)}:${pad(w.minute)}${offsetString(zoneOffsetMs(date, tz))}`;
}

/** e.g. 2026-12-12 */
export function formatDate(date: Date, tz: string): string {
  const w = wallTimeInZone(date, tz);
  return `${w.year}-${pad(w.month)}-${pad(w.day)}`;
}

/** Midnight at the start of that day (in the given time zone) */
export function startOfDay(date: Date, tz: string): Date {
  const w = wallTimeInZone(date, tz);
  return zonedWallTimeToDate({ year: w.year, month: w.month, day: w.day, hour: 0, minute: 0, second: 0 }, tz);
}

export function addDays(date: Date, days: number, tz: string): Date {
  const w = wallTimeInZone(date, tz);
  return zonedWallTimeToDate({ ...w, day: w.day + days }, tz);
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const LOCAL_DATETIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;

/**
 * Parse a user-supplied date or date-time.
 * - "2026-12-12" → midnight of that day (in tz)
 * - "2026-12-12T09:00" → 09:00 in tz
 * - "2026-12-12T09:00+09:00" or "...Z" → as is
 */
export function parseUserDate(input: string, tz: string): Date {
  const s = input.trim();
  let m = DATE_ONLY.exec(s);
  if (m) {
    return zonedWallTimeToDate(
      { year: +m[1]!, month: +m[2]!, day: +m[3]!, hour: 0, minute: 0, second: 0 },
      tz,
    );
  }
  m = LOCAL_DATETIME.exec(s);
  if (m) {
    return zonedWallTimeToDate(
      { year: +m[1]!, month: +m[2]!, day: +m[3]!, hour: +m[4]!, minute: +m[5]!, second: +(m[6] ?? 0) },
      tz,
    );
  }
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`Not a valid date: "${input}" (e.g. 2026-12-12 or 2026-12-12T09:00)`);
  }
  return d;
}

/** For CalDAV time-range (e.g. 20261212T000000Z) */
export function toCalDavUtc(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}
