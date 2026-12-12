/** Test samples (shaped like iCloud responses; not real events) */
export const VTIMEZONE_TOKYO = `BEGIN:VTIMEZONE
TZID:Asia/Tokyo
BEGIN:STANDARD
DTSTART:19390101T000000
TZOFFSETFROM:+0900
TZOFFSETTO:+0900
TZNAME:JST
END:STANDARD
END:VTIMEZONE`;

export const SIMPLE_EVENT = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Apple Inc.//macOS 15.0//EN
CALSCALE:GREGORIAN
${VTIMEZONE_TOKYO}
BEGIN:VEVENT
UID:simple-1
DTSTAMP:20261201T000000Z
DTSTART;TZID=Asia/Tokyo:20261215T130000
DTEND;TZID=Asia/Tokyo:20261215T143000
SUMMARY:Final exam
LOCATION:Room A
DESCRIPTION:Bring: student ID\\npens
END:VEVENT
END:VCALENDAR`;

export const ALL_DAY_EVENT = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Apple Inc.//macOS 15.0//EN
BEGIN:VEVENT
UID:allday-1
DTSTAMP:20261201T000000Z
DTSTART;VALUE=DATE:20261223
DTEND;VALUE=DATE:20261225
SUMMARY:IPE
END:VEVENT
END:VCALENDAR`;

// Every Wednesday at 10:00, with one occurrence rescheduled and one deleted
export const WEEKLY_EVENT = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Apple Inc.//macOS 15.0//EN
${VTIMEZONE_TOKYO}
BEGIN:VEVENT
UID:weekly-1
DTSTAMP:20261101T000000Z
DTSTART;TZID=Asia/Tokyo:20261104T100000
DTEND;TZID=Asia/Tokyo:20261104T110000
RRULE:FREQ=WEEKLY;BYDAY=WE
EXDATE;TZID=Asia/Tokyo:20261209T100000
SUMMARY:Seminar
END:VEVENT
BEGIN:VEVENT
UID:weekly-1
DTSTAMP:20261101T000000Z
RECURRENCE-ID;TZID=Asia/Tokyo:20261216T100000
DTSTART;TZID=Asia/Tokyo:20261216T150000
DTEND;TZID=Asia/Tokyo:20261216T160000
SUMMARY:Seminar (rescheduled)
END:VEVENT
END:VCALENDAR`;

// A TZID without a VTIMEZONE (a sloppy file), plus a UTC time
export const NO_VTIMEZONE = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:notz-1
DTSTAMP:20261201T000000Z
DTSTART;TZID=America/Los_Angeles:20261214T090000
DTEND;TZID=America/Los_Angeles:20261214T100000
SUMMARY:SF call
END:VEVENT
BEGIN:VEVENT
UID:utc-1
DTSTAMP:20261201T000000Z
DTSTART:20261214T000000Z
DTEND:20261214T010000Z
SUMMARY:UTC meeting
END:VEVENT
END:VCALENDAR`;

const xmlEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const PRINCIPAL_XML = `<?xml version="1.0" encoding="UTF-8"?>
<multistatus xmlns="DAV:"><response><href>/</href><propstat><prop><current-user-principal><href>/1234567/principal/</href></current-user-principal></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`;

export const homeXml = (homeUrl: string) => `<?xml version="1.0" encoding="UTF-8"?>
<multistatus xmlns="DAV:"><response><href>/1234567/principal/</href><propstat><prop><calendar-home-set xmlns="urn:ietf:params:xml:ns:caldav"><href xmlns="DAV:">${homeUrl}</href></calendar-home-set></prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`;

export const CALENDAR_LIST_XML = `<?xml version="1.0" encoding="UTF-8"?>
<multistatus xmlns="DAV:">
 <response><href>/1234567/calendars/</href><propstat><prop><resourcetype><collection/></resourcetype><displayname>home</displayname></prop><status>HTTP/1.1 200 OK</status></propstat></response>
 <response><href>/1234567/calendars/home/</href>
  <propstat><prop>
   <resourcetype><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype>
   <displayname>School</displayname>
   <supported-calendar-component-set xmlns="urn:ietf:params:xml:ns:caldav"><comp name="VEVENT"/></supported-calendar-component-set>
   <calendar-color xmlns="http://apple.com/ns/ical/" symbolic-color="blue">#1BADF8FF</calendar-color>
  </prop><status>HTTP/1.1 200 OK</status></propstat>
  <propstat><prop><calendar-description xmlns="urn:ietf:params:xml:ns:caldav"/></prop><status>HTTP/1.1 404 Not Found</status></propstat>
 </response>
 <response><href>/1234567/calendars/work%20cal/</href>
  <propstat><prop>
   <resourcetype><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype>
   <displayname>Work</displayname>
   <supported-calendar-component-set xmlns="urn:ietf:params:xml:ns:caldav"><comp name="VEVENT"/></supported-calendar-component-set>
  </prop><status>HTTP/1.1 200 OK</status></propstat>
 </response>
 <response><href>/1234567/calendars/tasks/</href>
  <propstat><prop>
   <resourcetype><collection/><calendar xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype>
   <displayname>Reminders</displayname>
   <supported-calendar-component-set xmlns="urn:ietf:params:xml:ns:caldav"><comp name="VTODO"/></supported-calendar-component-set>
  </prop><status>HTTP/1.1 200 OK</status></propstat>
 </response>
 <response><href>/1234567/calendars/inbox/</href><propstat><prop><resourcetype><collection/><schedule-inbox xmlns="urn:ietf:params:xml:ns:caldav"/></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat></response>
</multistatus>`;

/** iCloud-style: mix calendar-data returned as CDATA and with line breaks as &#13; */
export const reportXml = (objects: { href: string; ics: string; style?: "cdata" | "escaped" }[]) =>
  `<?xml version="1.0" encoding="UTF-8"?>
<multistatus xmlns="DAV:">${objects
    .map(
      (o) => `<response><href>${o.href}</href><propstat><prop><getetag>"x"</getetag><calendar-data xmlns="urn:ietf:params:xml:ns:caldav">${
        o.style === "cdata"
          ? `<![CDATA[${o.ics.replace(/\n/g, "\r\n")}]]>`
          : xmlEscape(o.ics).replace(/\n/g, "&#13;\n")
      }</calendar-data></prop><status>HTTP/1.1 200 OK</status></propstat></response>`,
    )
    .join("")}</multistatus>`;
