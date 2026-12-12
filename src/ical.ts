/** Parse iCalendar (.ics) data into events within a range (with recurrences expanded) */
import ICAL from "ical.js";
import { formatDate, formatDateTime, isValidTimeZone, zonedWallTimeToDate } from "./time";

export interface CalendarEvent {
  calendar: string;
  title: string;
  /** "YYYY-MM-DD" for all-day events, otherwise "YYYY-MM-DDTHH:mm+09:00" */
  start: string;
  /** Last day (inclusive) for all-day events, otherwise the end time */
  end: string;
  allDay: boolean;
  location?: string;
  notes?: string;
  recurring?: boolean;
  /** For sorting (not included in output) */
  startMs: number;
  endMs: number;
}

/** Maximum recurrences to expand per event object (to stay within CPU time limits) */
const MAX_ITERATIONS = 20000;
/** Maximum length of notes */
const MAX_NOTES = 1000;

function text(v: unknown): string | undefined {
  if (v === null || v === undefined) return undefined;
  const s = String(v).trim();
  return s.length > 0 ? s : undefined;
}

/**
 * Convert an ICAL.Time to a UTC instant.
 * - UTC (Z) or a VTIMEZONE in the same file → use as is
 * - TZID without a definition → treat the TZID as an IANA name (falling back to the display time zone)
 * - Floating times and all-day dates → treat as wall-clock time in the display time zone
 */
function toDate(t: ICAL.Time, tzidHint: string | undefined, displayTz: string): Date {
  const zone = t.zone;
  const floating = !zone || zone === ICAL.Timezone.localTimezone || zone.tzid === "floating";
  if (!t.isDate && !floating) {
    return new Date(t.toUnixTime() * 1000);
  }
  const tz = !t.isDate && isValidTimeZone(tzidHint) ? tzidHint : displayTz;
  return zonedWallTimeToDate(
    {
      year: t.year,
      month: t.month,
      day: t.day,
      hour: t.isDate ? 0 : t.hour,
      minute: t.isDate ? 0 : t.minute,
      second: t.isDate ? 0 : t.second,
    },
    tz,
  );
}

function buildEvent(
  item: ICAL.Event,
  start: ICAL.Time,
  end: ICAL.Time | null,
  calendarName: string,
  recurring: boolean,
  displayTz: string,
): CalendarEvent {
  const allDay = start.isDate;
  const tzStart = item.component.getFirstProperty("dtstart")?.getParameter("tzid") as string | undefined;
  const tzEnd =
    (item.component.getFirstProperty("dtend")?.getParameter("tzid") as string | undefined) ?? tzStart;

  const startDate = toDate(start, tzStart, displayTz);
  let endDate = end ? toDate(end, tzEnd, displayTz) : startDate;
  if (allDay && endDate.getTime() <= startDate.getTime()) {
    // An all-day event without DTEND lasts one day
    endDate = new Date(startDate.getTime() + 24 * 3600 * 1000);
  }
  if (endDate.getTime() < startDate.getTime()) endDate = startDate;

  const notes = text(item.description);
  const ev: CalendarEvent = {
    calendar: calendarName,
    title: text(item.summary) ?? "(No title)",
    allDay,
    start: allDay ? formatDate(startDate, displayTz) : formatDateTime(startDate, displayTz),
    end: allDay
      ? // For all-day events, show the last day inclusively
        formatDate(new Date(endDate.getTime() - 1), displayTz)
      : formatDateTime(endDate, displayTz),
    startMs: startDate.getTime(),
    endMs: endDate.getTime(),
  };
  const location = text(item.location);
  if (location) ev.location = location;
  if (notes) ev.notes = notes.length > MAX_NOTES ? notes.slice(0, MAX_NOTES) + "…" : notes;
  if (recurring) ev.recurring = true;
  return ev;
}

function overlaps(ev: CalendarEvent, rangeStart: Date, rangeEnd: Date): boolean {
  const s = ev.startMs;
  const e = ev.endMs === ev.startMs ? ev.startMs + 1 : ev.endMs; // include zero-length events
  return s < rangeEnd.getTime() && e > rangeStart.getTime();
}

function isCancelled(comp: ICAL.Component): boolean {
  return String(comp.getFirstPropertyValue("status") ?? "").toUpperCase() === "CANCELLED";
}

/**
 * Turn one event object (VCALENDAR) into the list of events overlapping [rangeStart, rangeEnd).
 */
export function expandCalendarObject(
  icsText: string,
  calendarName: string,
  rangeStart: Date,
  rangeEnd: Date,
  displayTz: string,
): CalendarEvent[] {
  const vcal = new ICAL.Component(ICAL.parse(icsText));
  const vevents = vcal.getAllSubcomponents("vevent");
  if (vevents.length === 0) return [];

  const masters = vevents.filter((c) => !c.hasProperty("recurrence-id"));
  const exceptions = vevents.filter((c) => c.hasProperty("recurrence-id"));
  const out: CalendarEvent[] = [];

  // Exceptions without a master (no RECURRENCE-ID-less event) are treated as standalone events
  const orphanExceptions: ICAL.Component[] = [];
  const masterByUid = new Map<string, ICAL.Event>();

  for (const comp of masters) {
    const ev = new ICAL.Event(comp, { strictExceptions: false });
    masterByUid.set(ev.uid, ev);
  }
  for (const comp of exceptions) {
    const uid = String(comp.getFirstPropertyValue("uid") ?? "");
    const master = masterByUid.get(uid);
    if (master && master.isRecurring()) {
      master.relateException(comp);
    } else {
      orphanExceptions.push(comp);
    }
  }

  const slackMs = 366 * 24 * 3600 * 1000; // slack to catch exceptions moved far from their original date

  for (const master of masterByUid.values()) {
    if (!master.isRecurring()) {
      if (isCancelled(master.component)) continue;
      const ev = buildEvent(master, master.startDate, master.endDate, calendarName, false, displayTz);
      if (overlaps(ev, rangeStart, rangeEnd)) out.push(ev);
      continue;
    }

    const tzHint = master.component.getFirstProperty("dtstart")?.getParameter("tzid") as string | undefined;
    const iter = master.iterator();
    let next: ICAL.Time | null;
    let count = 0;
    while ((next = iter.next()) && count++ < MAX_ITERATIONS) {
      const originalStart = toDate(next, tzHint, displayTz).getTime();
      if (originalStart >= rangeEnd.getTime() + slackMs) break;
      if (originalStart + slackMs < rangeStart.getTime()) continue;
      const details = master.getOccurrenceDetails(next);
      if (isCancelled(details.item.component)) continue;
      const ev = buildEvent(details.item, details.startDate, details.endDate, calendarName, true, displayTz);
      if (overlaps(ev, rangeStart, rangeEnd)) out.push(ev);
    }
  }

  for (const comp of orphanExceptions) {
    if (isCancelled(comp)) continue;
    const item = new ICAL.Event(comp);
    const ev = buildEvent(item, item.startDate, item.endDate, calendarName, true, displayTz);
    if (overlaps(ev, rangeStart, rangeEnd)) out.push(ev);
  }

  return out;
}
