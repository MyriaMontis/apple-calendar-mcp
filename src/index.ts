/**
 * apple-calendar-mcp
 * iCloud（Apple純正）カレンダーを CalDAV で読み、MCP（読み取り専用）として Claude に渡す Worker。
 *
 *   Claude ──OAuth──▶ この Worker（/mcp）──App用パスワード──▶ iCloud CalDAV
 *
 * 予定の中身はどこにも保存せず、ログにも出さない。KV に入るのは OAuth のトークン類だけ。
 */
import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { defaultHandler } from "./auth";
import type { Env } from "./env";
import { mcpApiHandler, REQUIRED_SCOPE } from "./mcp";

// resource の URL はデプロイ先（xxx.workers.dev）で決まるので、来たリクエストの origin から作る
const providers = new Map<string, OAuthProvider<Env>>();

function providerFor(origin: string): OAuthProvider<Env> {
  let p = providers.get(origin);
  if (!p) {
    p = new OAuthProvider<Env>({
      apiRoute: "/mcp",
      apiHandler: mcpApiHandler,
      defaultHandler,
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/oauth/token",
      clientRegistrationEndpoint: "/oauth/register",
      clientIdMetadataDocumentEnabled: true,
      scopesSupported: [REQUIRED_SCOPE, "offline_access"],
      requiredScopes: [REQUIRED_SCOPE],
      resourceMetadata: {
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        resource_name: "Apple Calendar (read-only)",
      },
      accessTokenTTL: 3600, // 1時間
      refreshTokenTTL: 90 * 24 * 3600, // 最初の承認から90日
      refreshTokenIdleTTL: 30 * 24 * 3600, // 30日使わなければ失効
      // エラー時もリクエストの中身はログに出さない
      onError: () => {},
    });
    providers.set(origin, p);
  }
  return p;
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
      return Promise.resolve(new Response("https で接続してください", { status: 400 }));
    }
    return providerFor(url.origin).fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
