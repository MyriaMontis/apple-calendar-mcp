/** iCalendar（.ics）を読んで、期間内の予定（繰り返しは展開）にする */
import ICAL from "ical.js";
import { formatDate, formatDateTime, isValidTimeZone, zonedWallTimeToDate } from "./time";

export interface CalendarEvent {
  calendar: string;
  title: string;
  /** 終日なら "YYYY-MM-DD"、それ以外は "YYYY-MM-DDTHH:mm+09:00" */
  start: string;
  /** 終日なら最終日（その日を含む）、それ以外は終了時刻 */
  end: string;
  allDay: boolean;
  location?: string;
  notes?: string;
  recurring?: boolean;
  /** 並べ替え用（出力しない） */
  startMs: number;
  endMs: number;
}

/** 1つの予定ファイルから、繰り返しを最大でいくつ展開するか（CPU時間の上限対策） */
const MAX_ITERATIONS = 20000;
/** メモの長さの上限 */
const MAX_NOTES = 1000;

function text(v: unknown): string | undefined {
  if (v === null || v === undefined) return undefined;
  const s = String(v).trim();
  return s.length > 0 ? s : undefined;
}

/**
 * ICAL.Time を UTC の瞬間にする。
 * - Z付き / VTIMEZONE が同じファイルにある → そのまま
 * - TZID はあるが定義がない → TZID を IANA 名として解釈（だめなら表示用タイムゾーン）
 * - 浮動時刻・終日 → 表示用タイムゾーンの壁時計として解釈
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
    // DTEND なしの終日予定は1日
    endDate = new Date(startDate.getTime() + 24 * 3600 * 1000);
  }
  if (endDate.getTime() < startDate.getTime()) endDate = startDate;

  const notes = text(item.description);
  const ev: CalendarEvent = {
    calendar: calendarName,
    title: text(item.summary) ?? "（タイトルなし）",
    allDay,
    start: allDay ? formatDate(startDate, displayTz) : formatDateTime(startDate, displayTz),
    end: allDay
      ? // 終日は「その日を含む最終日」で見せる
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
  const e = ev.endMs === ev.startMs ? ev.startMs + 1 : ev.endMs; // 長さ0の予定も拾う
  return s < rangeEnd.getTime() && e > rangeStart.getTime();
}

function isCancelled(comp: ICAL.Component): boolean {
  return String(comp.getFirstPropertyValue("status") ?? "").toUpperCase() === "CANCELLED";
}

/**
 * 1つの予定ファイル（VCALENDAR）を、期間 [rangeStart, rangeEnd) に重なる予定の一覧にする。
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

  // 親（RECURRENCE-ID なし）がない例外は、それぞれ単独の予定として扱う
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

  const slackMs = 366 * 24 * 3600 * 1000; // 前後に大きく動かされた例外も拾うための余裕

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
