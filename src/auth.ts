/**
 * /authorize: the consent page shown when Claude asks to connect.
 * Only someone who knows the passphrase (AUTH_PASSPHRASE) can approve.
 */
import { AuthorizationError, CimdFetchError, type AuthRequest, type ConsentDescription } from "@cloudflare/workers-oauth-provider";
import type { Env } from "./env";
import { REQUIRED_SCOPE } from "./mcp";

const OWNER_ID = "owner";
const MAX_FAILURES = 10; // lock out after this many wrong passphrases within an hour
const LOCKOUT_SECONDS = 3600;
const LOCK_KEY = "app-lockout:authorize";

const escape = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(title: string, body: string, status = 200, headers = new Headers()): Response {
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https:; frame-ancestors 'none'");
  headers.set("Referrer-Policy", "no-referrer");
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)}</title>
<style>
 body{font-family:-apple-system,BlinkMacSystemFont,"Hiragino Sans",sans-serif;max-width:28rem;margin:3rem auto;padding:0 1.2rem;line-height:1.6;color:#1d1d1f}
 h1{font-size:1.3rem} .box{background:#f5f5f7;border-radius:12px;padding:1rem;margin:1rem 0}
 input[type=password]{width:100%;font-size:1rem;padding:.6rem;border:1px solid #c7c7cc;border-radius:8px;box-sizing:border-box}
 button{font-size:1rem;padding:.6rem 1.2rem;border-radius:8px;border:0;margin-right:.5rem}
 .ok{background:#0071e3;color:#fff} .no{background:#e5e5ea} .err{color:#c00} .warn{color:#b25000}
</style></head><body>${body}</body></html>`;
  return new Response(html, { status, headers });
}

function allowedHosts(env: Env): string[] {
  return (env.ALLOWED_REDIRECT_HOSTS ?? "claude.ai,claude.com")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
}

function hostAllowed(host: string, env: Env): boolean {
  const h = host.toLowerCase();
  return allowedHosts(env).some((a) => h === a || h.endsWith(`.${a}`));
}

/**
 * Also put the browser-binding value (which the library hands out as a cookie) into the form.
 * When the cookie does not come back (e.g. in an in-app browser), the POST restores it from the form.
 * Approval still requires the passphrase, so this does not weaken protection.
 */
const BIND_RE = /^(__Host-[!#$%&'*+\-.^_`|~0-9A-Za-z]+)=([0-9a-f]{64})$/;

function bindingFromHeaders(headers: Headers): string {
  const first = ((headers.get("Set-Cookie") ?? "").split(";")[0] ?? "").trim();
  return BIND_RE.test(first) ? first : "";
}

function withBinding(request: Request, bind: string): Request {
  const m = BIND_RE.exec(bind);
  if (!m) return request;
  const existing = request.headers.get("Cookie") ?? "";
  const hasIt = existing.split(";").some((part) => part.trim().startsWith(`${m[1]}=`));
  if (hasIt) return request;
  const headers = new Headers(request.headers);
  headers.set("Cookie", existing ? `${existing}; ${bind}` : bind);
  return new Request(request.url, { method: request.method, headers });
}

async function sha256(s: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
}

/** Compare the passphrase in constant time */
async function passphraseMatches(input: string, env: Env): Promise<boolean> {
  if (!env.AUTH_PASSPHRASE || env.AUTH_PASSPHRASE.length < 12) return false;
  const [a, b] = await Promise.all([sha256(input), sha256(env.AUTH_PASSPHRASE)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

async function failures(env: Env): Promise<number> {
  return Number((await env.OAUTH_KV.get(LOCK_KEY)) ?? "0");
}

async function recordFailure(env: Env): Promise<void> {
  const n = (await failures(env)) + 1;
  await env.OAUTH_KV.put(LOCK_KEY, String(n), { expirationTtl: LOCKOUT_SECONDS });
}

function consentForm(details: ConsentDescription, handle: string, bind: string, error?: string): string {
  const name = escape(details.clientName);
  const origin = details.clientDomain
    ? `Published by: <strong>${escape(details.clientDomain)}</strong>`
    : "This app registered itself (its name is not verified).";
  return `
<h1>Allow read access to your calendar?</h1>
<div class="box">
 <div><strong>${name}</strong> is asking for <strong>read-only</strong> access to your iCloud Calendar.</div>
 <div>${origin}</div>
 <div>Redirects to: <strong>${escape(details.redirectHost)}</strong></div>
 ${details.redirectIsLoopback ? '<div class="warn">This redirects to an app on this computer. Only approve if you started this connection yourself.</div>' : ""}
</div>
${error ? `<p class="err">${escape(error)}</p>` : ""}
<form method="post">
 <input type="hidden" name="handle" value="${escape(handle)}">
 <input type="hidden" name="bind" value="${escape(bind)}">
 <p><label>Passphrase<br><input type="password" name="passphrase" autocomplete="current-password" required autofocus></label></p>
 <p><button class="ok" name="decision" value="approve">Allow</button><button class="no" name="decision" value="deny" formnovalidate>Deny</button></p>
</form>`;
}

async function showConsent(request: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const authRequest: AuthRequest = await oauth.parseAuthRequest(request);
  const details = await oauth.describeConsent(authRequest);

  if (!hostAllowed(details.redirectHost, env)) {
    return page(
      "Cannot connect",
      `<h1>Connections from this app are not accepted</h1>
<p>The redirect host <strong>${escape(details.redirectHost)}</strong> is not on the allowlist.</p>
<p>If this is an app you connected yourself, add this host to <code>ALLOWED_REDIRECT_HOSTS</code> in wrangler.jsonc and redeploy.</p>`,
      403,
    );
  }
  const consent = await oauth.beginConsent(authRequest);
  return page("Allow connection", consentForm(details, consent.handle, bindingFromHeaders(consent.headers)), 200, consent.headers);
}

async function handleDecision(rawRequest: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const form = await rawRequest.formData();
  const handle = String(form.get("handle") ?? "");
  const bind = String(form.get("bind") ?? "");
  const request = withBinding(rawRequest, bind);

  if (form.get("decision") !== "approve") {
    const denied = await oauth.denyConsent(request, handle);
    return new Response(null, { status: 302, headers: denied.headers });
  }

  if ((await failures(env)) >= MAX_FAILURES) {
    return page("Please wait", "<h1>Too many wrong attempts</h1><p>Wait about an hour, then start the connection again from Claude.</p>", 429);
  }

  const passphrase = String(form.get("passphrase") ?? "");
  if (!(await passphraseMatches(passphrase, env))) {
    await recordFailure(env);
    // The handle has not been used yet, so the user can try again on the same page
    return page(
      "Allow connection",
      `<h1>Wrong passphrase</h1>
<form method="post">
 <input type="hidden" name="handle" value="${escape(handle)}">
 <input type="hidden" name="bind" value="${escape(bind)}">
 <p><label>Passphrase<br><input type="password" name="passphrase" autocomplete="current-password" required autofocus></label></p>
 <p><button class="ok" name="decision" value="approve">Allow</button><button class="no" name="decision" value="deny" formnovalidate>Deny</button></p>
</form>`,
      401,
    );
  }

  // Grant read access only (plus offline_access for refresh tokens)
  const approved = await oauth.approveConsent(request, handle, {
    scope: [REQUIRED_SCOPE, "offline_access"],
  });

  // Double-check the stored redirect URI just in case
  const redirectHost = new URL(approved.request.redirectUri).hostname;
  if (!hostAllowed(redirectHost, env)) {
    return page("Cannot connect", "<h1>The redirect host is not on the allowlist</h1>", 403);
  }

  const { redirectTo } = await oauth.completeAuthorization({
    request: approved.request,
    userId: OWNER_ID,
    metadata: {},
    scope: approved.request.scope,
    props: { owner: OWNER_ID },
  });
  approved.headers.set("Location", redirectTo);
  return new Response(null, { status: 302, headers: approved.headers });
}

/** Routes not protected by OAuth (/authorize and the root page) */
export const defaultHandler = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/authorize") {
      try {
        if (request.method === "GET") return await showConsent(request, env);
        if (request.method === "POST") return await handleDecision(request, env);
        return new Response("Method Not Allowed", { status: 405 });
      } catch (error) {
        if (error instanceof AuthorizationError && error.redirectTo) {
          return Response.redirect(error.redirectTo, 302);
        }
        if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
          const message =
            error instanceof AuthorizationError
              ? `${error.description ?? "Invalid authorization request"} (please start the connection again from Claude)`
              : "Could not verify the app that is connecting.";
          return page("Cannot connect", `<h1>Cannot connect</h1><p>${escape(message)}</p>`, 400);
        }
        throw error;
      }
    }
    if (url.pathname === "/") {
      return new Response("apple-calendar-mcp: the MCP endpoint is /mcp\n", {
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }
    return new Response("Not Found", { status: 404 });
  },
};
