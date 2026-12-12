/**
 * apple-calendar-mcp
 * A Worker that reads iCloud (Apple) Calendar over CalDAV and exposes it to Claude as a read-only MCP server.
 *
 *   Claude ──OAuth──▶ this Worker (/mcp) ──app-specific password──▶ iCloud CalDAV
 *
 * Event contents are never stored or logged. Only OAuth tokens and related data go into KV.
 */
import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { defaultHandler } from "./auth";
import type { Env } from "./env";
import { mcpApiHandler, REQUIRED_SCOPE } from "./mcp";

// The resource URL depends on where this is deployed (xxx.workers.dev), so build it from the request's origin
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
      accessTokenTTL: 3600, // 1 hour
      refreshTokenTTL: 90 * 24 * 3600, // 90 days from the first approval
      refreshTokenIdleTTL: 30 * 24 * 3600, // expires after 30 days without use
      // Never log request contents, even on errors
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
      return Promise.resolve(new Response("Please connect over https", { status: 400 }));
    }
    return providerFor(url.origin).fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
