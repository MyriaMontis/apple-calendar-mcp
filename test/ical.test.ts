import { describe, expect, it } from "vitest";
import { expandCalendarObject } from "../src/ical";
import { parseUserDate } from "../src/time";
import { ALL_DAY_EVENT, NO_VTIMEZONE, SIMPLE_EVENT, WEEKLY_EVENT } from "./fixtures";

const TZ = "Asia/Tokyo";
const range = (s: string, e: string) => [parseUserDate(s, TZ), parseUserDate(e, TZ)] as const;

describe("expandCalendarObject", () => {
  it("returns a regular TZID event in Japan time", () => {
    const [s, e] = range("2026-12-15", "2026-12-16");
    const evs = expandCalendarObject(SIMPLE_EVENT, "School", s, e, TZ);
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({
      calendar: "School",
      title: "Final exam",
      start: "2026-12-15T13:00+09:00",
      end: "2026-12-15T14:30+09:00",
      allDay: false,
      location: "Room A",
      notes: "Bring: student ID\npens",
    });
  });

  it("skips events outside the range", () => {
    const [s, e] = range("2026-12-16", "2026-12-17");
    expect(expandCalendarObject(SIMPLE_EVENT, "School", s, e, TZ)).toHaveLength(0);
  });

  it("returns all-day events with an inclusive end date", () => {
    const [s, e] = range("2026-12-24", "2026-12-25");
    const evs = expandCalendarObject(ALL_DAY_EVENT, "School", s, e, TZ);
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ start: "2026-12-23", end: "2026-12-24", allDay: true });
  });

  it("expands weekly events and applies deletions and reschedules", () => {
    const [s, e] = range("2026-12-01", "2026-12-24");
    const evs = expandCalendarObject(WEEKLY_EVENT, "School", s, e, TZ);
    const starts = evs.map((x) => `${x.start} ${x.title}`).sort();
    expect(starts).toEqual([
      "2026-12-02T10:00+09:00 Seminar",
      "2026-12-16T15:00+09:00 Seminar (rescheduled)",
      "2026-12-23T10:00+09:00 Seminar",
    ]);
    expect(evs.every((x) => x.recurring)).toBe(true);
  });

  it("converts a TZID without VTIMEZONE and UTC times correctly", () => {
    const [s, e] = range("2026-12-14", "2026-12-16");
    const evs = expandCalendarObject(NO_VTIMEZONE, "Work", s, e, TZ);
    const byTitle = Object.fromEntries(evs.map((x) => [x.title, x]));
    // LA 9:00 (PST, UTC-8) = 2:00 JST the next day
    expect(byTitle["SF call"]?.start).toBe("2026-12-15T02:00+09:00");
    expect(byTitle["UTC meeting"]?.start).toBe("2026-12-14T09:00+09:00");
  });
});

describe("parseUserDate", () => {
  it("parses date-only, local date-time and offset forms", () => {
    expect(parseUserDate("2026-12-12", TZ).toISOString()).toBe("2026-12-11T15:00:00.000Z");
    expect(parseUserDate("2026-12-12T09:30", TZ).toISOString()).toBe("2026-12-12T00:30:00.000Z");
    expect(parseUserDate("2026-12-12T09:30Z", TZ).toISOString()).toBe("2026-12-12T09:30:00.000Z");
    expect(() => parseUserDate("tomorrow", TZ)).toThrow();
  });
});
