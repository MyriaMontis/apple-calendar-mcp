/** MCP サーバー本体（読み取り専用のツール3つ） */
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
  content: [{ type: "text", text: e instanceof Error ? e.message : "エラーが起きました" }],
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
    // 日付だけの end は「その日を含む」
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
        "iCloud（Apple純正）カレンダーを読み取り専用で読むサーバーです。予定の作成・変更・削除はできません。" +
        "日時は既定で Asia/Tokyo。日付は YYYY-MM-DD、日時は YYYY-MM-DDTHH:mm で渡してください。",
    },
  );

  server.registerTool(
    "list_calendars",
    {
      title: "カレンダー一覧",
      description: "iCloud カレンダーの一覧（名前・ID・色）を返す。iCloud と同期していないカレンダーは出ない。",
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
    .describe("絞り込むカレンダーの名前かID。省略で全部");

  server.registerTool(
    "get_events",
    {
      title: "期間の予定を取得",
      description:
        `指定期間の予定を返す（繰り返し予定は展開済み、開始順）。start/end 省略時は今日から7日間。` +
        `end に日付だけを渡すとその日を含む。期間は最大${MAX_RANGE_DAYS}日、最大${MAX_EVENTS}件。`,
      inputSchema: {
        start: z.string().optional().describe("開始。例: 2026-12-12 / 2026-12-12T09:00"),
        end: z.string().optional().describe("終了。例: 2026-12-18（その日を含む）/ 2026-12-12T18:00"),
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
      title: "予定をキーワード検索",
      description:
        "タイトル・場所・メモにキーワードを含む予定を探す。start/end 省略時は30日前から180日後まで。",
      inputSchema: {
        query: z.string().min(1).describe("探す言葉"),
        start: z.string().optional().describe("開始。例: 2026-11-01"),
        end: z.string().optional().describe("終了。例: 2027-03-31（その日を含む）"),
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

/** OAuth を通った /mcp へのリクエストを処理する（毎回使い捨ての、状態を持たないサーバー） */
export const mcpApiHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // OAuthProvider がトークンを確かめたうえで ctx.auth を入れてくる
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
