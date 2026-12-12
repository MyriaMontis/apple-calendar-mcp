import { describe, expect, it } from "vitest";
import { expandCalendarObject } from "../src/ical";
import { parseUserDate } from "../src/time";
import { ALL_DAY_EVENT, NO_VTIMEZONE, SIMPLE_EVENT, WEEKLY_EVENT } from "./fixtures";

const TZ = "Asia/Tokyo";
const range = (s: string, e: string) => [parseUserDate(s, TZ), parseUserDate(e, TZ)] as const;

describe("expandCalendarObject", () => {
  it("TZID 付きの普通の予定を日本時間で返す", () => {
    const [s, e] = range("2026-12-15", "2026-12-16");
    const evs = expandCalendarObject(SIMPLE_EVENT, "大学", s, e, TZ);
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({
      calendar: "大学",
      title: "病理学各論 試験",
      start: "2026-12-15T13:00+09:00",
      end: "2026-12-15T14:30+09:00",
      allDay: false,
      location: "講義室A",
      notes: "持ち物: 学生証\n筆記用具",
    });
  });

  it("期間外なら返さない", () => {
    const [s, e] = range("2026-12-16", "2026-12-17");
    expect(expandCalendarObject(SIMPLE_EVENT, "大学", s, e, TZ)).toHaveLength(0);
  });

  it("終日予定は最終日を含む日付で返す", () => {
    const [s, e] = range("2026-12-24", "2026-12-25");
    const evs = expandCalendarObject(ALL_DAY_EVENT, "大学", s, e, TZ);
    expect(evs).toHaveLength(1);
    expect(evs[0]).toMatchObject({ start: "2026-12-23", end: "2026-12-24", allDay: true });
  });

  it("毎週の予定を展開し、削除・時間変更を反映する", () => {
    const [s, e] = range("2026-12-01", "2026-12-24");
    const evs = expandCalendarObject(WEEKLY_EVENT, "大学", s, e, TZ);
    const starts = evs.map((x) => `${x.start} ${x.title}`).sort();
    expect(starts).toEqual([
      "2026-12-02T10:00+09:00 ゼミ",
      "2026-12-16T15:00+09:00 ゼミ（時間変更）",
      "2026-12-23T10:00+09:00 ゼミ",
    ]);
    expect(evs.every((x) => x.recurring)).toBe(true);
  });

  it("VTIMEZONE がない TZID と UTC 指定を正しく変換する", () => {
    const [s, e] = range("2026-12-14", "2026-12-16");
    const evs = expandCalendarObject(NO_VTIMEZONE, "開発", s, e, TZ);
    const byTitle = Object.fromEntries(evs.map((x) => [x.title, x]));
    // LA 9:00 (PST, UTC-8) = 翌日 JST 2:00
    expect(byTitle["SF call"]?.start).toBe("2026-12-15T02:00+09:00");
    expect(byTitle["UTC meeting"]?.start).toBe("2026-12-14T09:00+09:00");
  });
});

describe("parseUserDate", () => {
  it("日付だけ・ローカル日時・オフセット付きを読める", () => {
    expect(parseUserDate("2026-12-12", TZ).toISOString()).toBe("2026-12-11T15:00:00.000Z");
    expect(parseUserDate("2026-12-12T09:30", TZ).toISOString()).toBe("2026-12-12T00:30:00.000Z");
    expect(parseUserDate("2026-12-12T09:30Z", TZ).toISOString()).toBe("2026-12-12T09:30:00.000Z");
    expect(() => parseUserDate("あした", TZ)).toThrow();
  });
});
