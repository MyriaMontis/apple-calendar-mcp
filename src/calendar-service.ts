/** Calendar list cache, and fetching events by range or keyword */
import { CalDavClient, type CalendarInfo } from "./caldav";
import { expandCalendarObject, type CalendarEvent } from "./ical";
import type { Env } from "./env";
import { DEFAULT_TZ, isValidTimeZone } from "./time";

/** Maximum number of events returned per call */
export const MAX_EVENTS = 300;
/** Maximum range that can be queried at once (days) */
export const MAX_RANGE_DAYS = 400;

// Briefly keep the calendar list in memory (names and URLs only, no event contents)
let calendarCache: { key: string; at: number; calendars: CalendarInfo[] } | null = null;
const CACHE_MS = 10 * 60 * 1000;

export function displayTz(env: Env): string {
  return isValidTimeZone(env.DISPLAY_TZ) ? env.DISPLAY_TZ : DEFAULT_TZ;
}

function client(env: Env): CalDavClient {
  if (!env.ICLOUD_USERNAME || !env.ICLOUD_APP_PASSWORD) {
    throw new Error("The ICLOUD_USERNAME / ICLOUD_APP_PASSWORD secrets are not set.");
  }
  return new CalDavClient({
    username: env.ICLOUD_USERNAME,
    password: env.ICLOUD_APP_PASSWORD,
    baseUrl: env.CALDAV_BASE_URL || undefined,
  });
}

async function cacheKey(env: Env): Promise<string> {
  const raw = new TextEncoder().encode(`${env.CALDAV_BASE_URL ?? ""}|${env.ICLOUD_USERNAME}`);
  const digest = await crypto.subtle.digest("SHA-256", raw);
  return btoa(String.fromCharCode(...new Uint8Array(digest)));
}

export async function listCalendars(env: Env, refresh = false): Promise<CalendarInfo[]> {
  const key = await cacheKey(env);
  if (!refresh && calendarCache && calendarCache.key === key && Date.now() - calendarCache.at < CACHE_MS) {
    return calendarCache.calendars;
  }
  const calendars = await client(env).listCalendars();
  calendarCache = { key, at: Date.now(), calendars };
  return calendars;
}

function pickCalendars(all: CalendarInfo[], wanted?: string[]): CalendarInfo[] {
  if (!wanted || wanted.length === 0) return all;
  const norm = (s: string) => s.normalize("NFKC").trim().toLowerCase();
  const wantedSet = wanted.map(norm);
  const picked = all.filter((c) => wantedSet.includes(norm(c.name)) || wantedSet.includes(norm(c.id)));
  if (picked.length === 0) {
    throw new Error(
      `Calendar not found: ${wanted.join(", ")}. Available calendars: ${all.map((c) => c.name).join(", ")}`,
    );
  }
  return picked;
}

export interface EventQuery {
  start: Date;
  end: Date;
  calendars?: string[];
  /** When set, only events whose title, location or notes contain it */
  keyword?: string;
}

export interface EventResult {
  events: Omit<CalendarEvent, "startMs" | "endMs">[];
  truncated: boolean;
  calendarErrors: string[];
}

export async function getEvents(env: Env, q: EventQuery): Promise<EventResult> {
  if (q.end.getTime() <= q.start.getTime()) throw new Error("end must be after start.");
  if (q.end.getTime() - q.start.getTime() > MAX_RANGE_DAYS * 24 * 3600 * 1000) {
    throw new Error(`The range must be ${MAX_RANGE_DAYS} days or less.`);
  }
  const tz = displayTz(env);
  const dav = client(env);
  const calendars = pickCalendars(await listCalendars(env), q.calendars);

  const all: CalendarEvent[] = [];
  const calendarErrors: string[] = [];
  await Promise.all(
    calendars.map(async (cal) => {
      try {
        const objects = await dav.fetchEvents(cal.url, q.start, q.end);
        for (const obj of objects) {
          try {
            all.push(...expandCalendarObject(obj.ics, cal.name, q.start, q.end, tz));
          } catch {
            // Never log event contents. Skip a single malformed event
          }
        }
      } catch (e) {
        calendarErrors.push(`${cal.name}: ${e instanceof Error ? e.message : "failed to load"}`);
      }
    }),
  );

  let filtered = all;
  if (q.keyword) {
    const needle = q.keyword.normalize("NFKC").toLowerCase();
    filtered = all.filter((ev) =>
      [ev.title, ev.location, ev.notes].some((f) => f?.normalize("NFKC").toLowerCase().includes(needle)),
    );
  }
  filtered.sort((a, b) => a.startMs - b.startMs || a.title.localeCompare(b.title));
  const truncated = filtered.length > MAX_EVENTS;
  const events = filtered.slice(0, MAX_EVENTS).map(({ startMs: _s, endMs: _e, ...rest }) => rest);
  return { events, truncated, calendarErrors };
}
