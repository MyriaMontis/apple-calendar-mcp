import { afterEach, describe, expect, it, vi } from "vitest";
import { CalDavClient } from "../src/caldav";
import { expandCalendarObject } from "../src/ical";
import { parseUserDate } from "../src/time";
import { CALENDAR_LIST_XML, homeXml, PRINCIPAL_XML, reportXml, SIMPLE_EVENT, WEEKLY_EVENT } from "./fixtures";

const ms = (body: string) => new Response(body, { status: 207, headers: { "Content-Type": "application/xml" } });

afterEach(() => vi.unstubAllGlobals());

describe("CalDavClient", () => {
  it("keeps the auth header across redirects and finds calendars", async () => {
    const seen: { url: string; auth: string | null }[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const auth = new Headers(init?.headers).get("authorization");
      seen.push({ url, auth });
      if (url === "https://caldav.icloud.com/") {
        return new Response(null, { status: 301, headers: { Location: "https://p99-caldav.icloud.com/" } });
      }
      if (url === "https://p99-caldav.icloud.com/") return ms(PRINCIPAL_XML);
      if (url === "https://p99-caldav.icloud.com/1234567/principal/") {
        return ms(homeXml("https://p99-caldav.icloud.com:443/1234567/calendars/"));
      }
      if (url === "https://p99-caldav.icloud.com:443/1234567/calendars/" || url === "https://p99-caldav.icloud.com/1234567/calendars/") {
        return ms(CALENDAR_LIST_XML);
      }
      return new Response("not found", { status: 404 });
    });

    const c = new CalDavClient({ username: "someone@example.com", password: "abcd-efgh-ijkl-mnop" });
    const cals = await c.listCalendars();
    expect(cals.map((x) => x.name)).toEqual(["School", "Work"]);
    expect(cals[0]).toMatchObject({ id: "home", color: "#1BADF8FF" });
    expect(cals[1]?.id).toBe("work cal");
    expect(seen.every((s) => s.auth?.startsWith("Basic "))).toBe(true);
  });

  it("blocks redirects to hosts other than iCloud", async () => {
    vi.stubGlobal("fetch", async () =>
      new Response(null, { status: 302, headers: { Location: "https://evil.example.net/" } }),
    );
    const c = new CalDavClient({ username: "u", password: "p" });
    await expect(c.listCalendars()).rejects.toThrow(/unexpected host/);
  });

  it("turns 401 into a clear error", async () => {
    vi.stubGlobal("fetch", async () => new Response("", { status: 401 }));
    const c = new CalDavClient({ username: "u", password: "p" });
    await expect(c.listCalendars()).rejects.toThrow(/authentication failed/);
  });

  it("reads REPORT calendar-data (CDATA and &#13;)", async () => {
    let body = "";
    vi.stubGlobal("fetch", async (_: RequestInfo | URL, init?: RequestInit) => {
      body = String(init?.body);
      return ms(
        reportXml([
          { href: "/1234567/calendars/home/a.ics", ics: SIMPLE_EVENT, style: "escaped" },
          { href: "/1234567/calendars/home/b.ics", ics: WEEKLY_EVENT, style: "cdata" },
        ]),
      );
    });
    const c = new CalDavClient({ username: "u", password: "p" });
    const start = parseUserDate("2026-12-14", "Asia/Tokyo");
    const end = parseUserDate("2026-12-17", "Asia/Tokyo");
    const objs = await c.fetchEvents("https://p99-caldav.icloud.com/1234567/calendars/home/", start, end);
    expect(body).toContain('start="20261213T150000Z"');
    expect(objs).toHaveLength(2);
    const evs = objs.flatMap((o) => expandCalendarObject(o.ics, "School", start, end, "Asia/Tokyo"));
    expect(evs.map((e) => e.title).sort()).toEqual(["Final exam", "Seminar (rescheduled)"]);
  });
});
