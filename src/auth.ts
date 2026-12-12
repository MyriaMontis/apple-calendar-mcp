/**
 * /authorize：Claude から接続を求められたときの承認画面。
 * 合言葉（AUTH_PASSPHRASE）を知っている人だけが承認できる。
 */
import { AuthorizationError, CimdFetchError, type AuthRequest, type ConsentDescription } from "@cloudflare/workers-oauth-provider";
import type { Env } from "./env";
import { REQUIRED_SCOPE } from "./mcp";

const OWNER_ID = "owner";
const MAX_FAILURES = 10; // 1時間にこれ以上まちがえたら締め出す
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
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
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
 * 承認画面を開いたブラウザのしるし（ライブラリが Cookie で配るもの）を、フォームにも入れておく。
 * アプリ内ブラウザなどで Cookie が戻ってこないとき、POST でこれを Cookie として補う。
 * 許可には合言葉が要るので、これで守りが弱くなることはない。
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

/** 合言葉を時間差の出ない方法で比べる */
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
    ? `発行元: <strong>${escape(details.clientDomain)}</strong>`
    : "このアプリは自己申告で登録されています（名前は未確認）";
  return `
<h1>カレンダーの読み取りを許可しますか？</h1>
<div class="box">
 <div><strong>${name}</strong> が、iCloud カレンダーの<strong>読み取り</strong>を求めています。</div>
 <div>${origin}</div>
 <div>許可の送り先: <strong>${escape(details.redirectHost)}</strong></div>
 ${details.redirectIsLoopback ? '<div class="warn">送り先はこのコンピュータ上のアプリです。自分で接続を始めたときだけ許可してください。</div>' : ""}
</div>
${error ? `<p class="err">${escape(error)}</p>` : ""}
<form method="post">
 <input type="hidden" name="handle" value="${escape(handle)}">
 <input type="hidden" name="bind" value="${escape(bind)}">
 <p><label>合言葉<br><input type="password" name="passphrase" autocomplete="current-password" required autofocus></label></p>
 <p><button class="ok" name="decision" value="approve">許可</button><button class="no" name="decision" value="deny" formnovalidate>拒否</button></p>
</form>`;
}

async function showConsent(request: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const authRequest: AuthRequest = await oauth.parseAuthRequest(request);
  const details = await oauth.describeConsent(authRequest);

  if (!hostAllowed(details.redirectHost, env)) {
    return page(
      "接続できません",
      `<h1>このアプリからの接続は受け付けていません</h1>
<p>送り先 <strong>${escape(details.redirectHost)}</strong> は許可リストにありません。</p>
<p>自分で接続したアプリなら、wrangler.jsonc の <code>ALLOWED_REDIRECT_HOSTS</code> にこのホストを足して再デプロイしてください。</p>`,
      403,
    );
  }
  const consent = await oauth.beginConsent(authRequest);
  return page("接続の許可", consentForm(details, consent.handle, bindingFromHeaders(consent.headers)), 200, consent.headers);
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
    return page("しばらく待ってください", "<h1>まちがいが多すぎます</h1><p>1時間ほどしてから、Claude の画面で接続をやり直してください。</p>", 429);
  }

  const passphrase = String(form.get("passphrase") ?? "");
  if (!(await passphraseMatches(passphrase, env))) {
    await recordFailure(env);
    // handle はまだ使っていないので、同じ画面で入れ直せる
    return page(
      "接続の許可",
      `<h1>合言葉がちがいます</h1>
<form method="post">
 <input type="hidden" name="handle" value="${escape(handle)}">
 <input type="hidden" name="bind" value="${escape(bind)}">
 <p><label>合言葉<br><input type="password" name="passphrase" autocomplete="current-password" required autofocus></label></p>
 <p><button class="ok" name="decision" value="approve">許可</button><button class="no" name="decision" value="deny" formnovalidate>拒否</button></p>
</form>`,
      401,
    );
  }

  // 付与するのは読み取りだけ（とリフレッシュ用の offline_access）
  const approved = await oauth.approveConsent(request, handle, {
    scope: [REQUIRED_SCOPE, "offline_access"],
  });

  // 念のため、保存されていた送り先をもう一度確かめる
  const redirectHost = new URL(approved.request.redirectUri).hostname;
  if (!hostAllowed(redirectHost, env)) {
    return page("接続できません", "<h1>送り先が許可リストにありません</h1>", 403);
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

/** OAuth で守られていない部分（/authorize とトップページ） */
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
              ? `${error.description ?? "接続要求が正しくありません"}（Claude の画面から接続をやり直してください）`
              : "接続してきたアプリを確認できませんでした。";
          return page("接続できません", `<h1>接続できません</h1><p>${escape(message)}</p>`, 400);
        }
        throw error;
      }
    }
    if (url.pathname === "/") {
      return new Response("apple-calendar-mcp: MCP の入口は /mcp です。\n", {
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }
    return new Response("Not Found", { status: 404 });
  },
};
