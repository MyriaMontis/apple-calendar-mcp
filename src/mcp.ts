/** The MCP server itself (three read-only tools) */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { insufficientScope, type OAuthResourceContext } from "@cloudflare/workers-oauth-provider";
import { z } from "zod";
import { getEvents, listCalendars, displayTz, MAX_EVENTS, MAX_RANGE_DAYS } from "./calendar-service";
import type { Env } from "./env";
import { addDays, formatDateTime, parseUserDate, startOfDay } from "./time";

export const REQUIRED_SCOPE = "calendar:read";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const ok = (data: unknown): ToolResult => ({
  content: [{ type: "text", text: JSON.stringify(data, null, 1) }],
});
const fail = (e: unknown): ToolResult => ({
  content: [{ type: "text", text: e instanceof Error ? e.message : "An error occurred" }],
  isError: true,
});

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

function resolveRange(env: Env, start: string | undefined, end: string | undefined, defaultBackDays: number, defaultForwardDays: number) {
  const tz = displayTz(env);
  const now = new Date();
  const s = start ? parseUserDate(start, tz) : addDays(startOfDay(now, tz), -defaultBackDays, tz);
  let e: Date;
  if (end) {
    e = parseUserDate(end, tz);
    // A date-only end is inclusive of that day
    if (/^\d{4}-\d{2}-\d{2}$/.test(end.trim())) e = addDays(e, 1, tz);
  } else {
    e = addDays(start ? startOfDay(s, tz) : startOfDay(now, tz), defaultForwardDays, tz);
  }
  return { start: s, end: e, tz };
}

export function createServer(env: Env): McpServer {
  const server = new McpServer(
    { name: "apple-calendar-mcp", version: "1.0.0" },
    {
      instructions:
        "Read-only access to iCloud (Apple) Calendar. Events cannot be created, changed or deleted. " +
        `Times use the ${displayTz(env)} time zone. Pass dates as YYYY-MM-DD and date-times as YYYY-MM-DDTHH:mm.`,
    },
  );

  server.registerTool(
    "list_calendars",
    {
      title: "List calendars",
      description: "Lists iCloud calendars (name, ID, color). Calendars not synced with iCloud are not included.",
      inputSchema: {},
      annotations: readOnly,
    },
    async () => {
      try {
        const cals = await listCalendars(env, true);
        return ok({
          calendars: cals.map((c) => ({
            name: c.name,
            id: c.id,
            ...(c.color ? { color: c.color } : {}),
            ...(c.description ? { description: c.description } : {}),
          })),
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  const calendarsArg = z
    .array(z.string())
    .optional()
    .describe("Calendar names or IDs to filter by. Omit for all calendars");

  server.registerTool(
    "get_events",
    {
      title: "Get events in a range",
      description:
        `Returns events in the given range (recurring events expanded, sorted by start). Defaults to the next 7 days from today when start/end are omitted. ` +
        `A date-only end includes that day. Maximum range is ${MAX_RANGE_DAYS} days and at most ${MAX_EVENTS} events are returned.`,
      inputSchema: {
        start: z.string().optional().describe("Start. e.g. 2026-12-12 / 2026-12-12T09:00"),
        end: z.string().optional().describe("End. e.g. 2026-12-18 (inclusive) / 2026-12-12T18:00"),
        calendars: calendarsArg,
      },
      annotations: readOnly,
    },
    async ({ start, end, calendars }) => {
      try {
        const r = resolveRange(env, start, end, 0, 7);
        const res = await getEvents(env, { start: r.start, end: r.end, calendars });
        return ok({
          timezone: r.tz,
          range: { start: formatDateTime(r.start, r.tz), end: formatDateTime(r.end, r.tz) },
          count: res.events.length,
          ...(res.truncated ? { truncated: true } : {}),
          ...(res.calendarErrors.length ? { calendarErrors: res.calendarErrors } : {}),
          events: res.events,
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    "search_events",
    {
      title: "Search events by keyword",
      description:
        "Finds events whose title, location or notes contain the keyword. Defaults to 30 days ago through 180 days ahead when start/end are omitted.",
      inputSchema: {
        query: z.string().min(1).describe("Text to search for"),
        start: z.string().optional().describe("Start. e.g. 2026-11-01"),
        end: z.string().optional().describe("End. e.g. 2027-03-31 (inclusive)"),
        calendars: calendarsArg,
      },
      annotations: readOnly,
    },
    async ({ query, start, end, calendars }) => {
      try {
        const r = resolveRange(env, start, end, 30, 180);
        const res = await getEvents(env, { start: r.start, end: r.end, calendars, keyword: query });
        return ok({
          timezone: r.tz,
          query,
          range: { start: formatDateTime(r.start, r.tz), end: formatDateTime(r.end, r.tz) },
          count: res.events.length,
          ...(res.truncated ? { truncated: true } : {}),
          ...(res.calendarErrors.length ? { calendarErrors: res.calendarErrors } : {}),
          events: res.events,
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  return server;
}

/** Handles authenticated requests to /mcp (a fresh, stateless server per request) */
export const mcpApiHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // OAuthProvider validates the token and then sets ctx.auth
    const auth = (ctx as Partial<OAuthResourceContext<unknown>>).auth;
    if (!auth) return new Response("Unauthorized", { status: 401 });
    if (!auth.scope.includes(REQUIRED_SCOPE)) {
      return insufficientScope(auth, [REQUIRED_SCOPE]);
    }
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    const server = createServer(env);
    await server.connect(transport);
    try {
      return await transport.handleRequest(request);
    } finally {
      ctx.waitUntil(server.close());
    }
  },
};
