/** iCloud の CalDAV を読むだけの小さなクライアント */
import { XMLParser } from "fast-xml-parser";
import { toCalDavUtc } from "./time";

const ICLOUD_CALDAV = "https://caldav.icloud.com/";

export class CalDavError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "CalDavError";
  }
}

export interface CalendarInfo {
  /** 短いID（URL の最後の部分） */
  id: string;
  name: string;
  url: string;
  color?: string;
  description?: string;
}

export interface CalendarObject {
  href: string;
  ics: string;
}

export interface CalDavConfig {
  username: string;
  password: string;
  /** 試験用。未指定なら iCloud */
  baseUrl?: string;
}

const parser = new XMLParser({
  removeNSPrefix: true,
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  processEntities: true,
  htmlEntities: true,
  isArray: (name) => ["response", "propstat", "comp", "href"].includes(name),
});

type XmlNode = Record<string, unknown>;

function asText(node: unknown): string | undefined {
  if (node === undefined || node === null) return undefined;
  if (typeof node === "string") return node;
  if (typeof node === "number" || typeof node === "boolean") return String(node);
  if (Array.isArray(node)) return asText(node[0]);
  if (typeof node === "object") {
    // <href> を入れ子で持つ要素（current-user-principal など）
    const href = (node as XmlNode)["href"];
    if (href !== undefined) return asText(href);
    const t = (node as XmlNode)["#text"];
    if (t !== undefined) return asText(t);
    return "";
  }
  return undefined;
}

/** 数値文字参照が残っていたら戻す（&#13; など） */
function decodeNumericEntities(s: string): string {
  return s.replace(/&#(x[0-9a-fA-F]+|\d+);/g, (_, code: string) => {
    const n = code[0] === "x" || code[0] === "X" ? parseInt(code.slice(1), 16) : parseInt(code, 10);
    return Number.isFinite(n) ? String.fromCodePoint(n) : _;
  });
}

interface DavResponse {
  href: string;
  /** status が 200 の prop だけ */
  props: XmlNode;
}

function parseMultistatus(xml: string): DavResponse[] {
  const doc = parser.parse(xml) as XmlNode;
  const ms = doc["multistatus"] as XmlNode | undefined;
  if (!ms) throw new CalDavError("CalDAV の返事が読めませんでした（multistatus がありません）");
  const responses = (ms["response"] as XmlNode[] | undefined) ?? [];
  return responses.map((r) => {
    const props: XmlNode = {};
    for (const ps of (r["propstat"] as XmlNode[] | undefined) ?? []) {
      const status = asText(ps["status"]) ?? "";
      if (!/\s2\d\d\s/.test(` ${status} `) && status !== "") continue;
      Object.assign(props, (ps["prop"] as XmlNode | undefined) ?? {});
    }
    return { href: asText(r["href"]) ?? "", props };
  });
}

export class CalDavClient {
  private readonly base: string;
  private readonly allowedHost: (host: string) => boolean;
  private readonly auth: string;

  constructor(cfg: CalDavConfig) {
    this.base = cfg.baseUrl || ICLOUD_CALDAV;
    const baseHost = new URL(this.base).hostname;
    this.allowedHost = cfg.baseUrl
      ? (host) => host === baseHost
      : (host) => host === "icloud.com" || host.endsWith(".icloud.com");
    // Apple ID はメール形式。Basic 認証の文字列は UTF-8 で作る
    const bytes = new TextEncoder().encode(`${cfg.username}:${cfg.password}`);
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    this.auth = `Basic ${btoa(bin)}`;
  }

  /**
   * PROPFIND / REPORT を送る。リダイレクトは自分で追う
   * （fetch に任せると別ホストへ飛んだときに認証ヘッダーが落ちるため）。
   */
  private async request(
    url: string,
    method: "PROPFIND" | "REPORT",
    body: string,
    depth: "0" | "1",
  ): Promise<{ text: string; url: string }> {
    let current = url;
    for (let hop = 0; hop < 5; hop++) {
      const u = new URL(current);
      if (u.protocol !== "https:" && !(u.protocol === "http:" && this.isLocalTest())) {
        throw new CalDavError("https 以外の宛先には送りません");
      }
      if (!this.allowedHost(u.hostname)) {
        throw new CalDavError(`想定外のホストへのリダイレクトを止めました: ${u.hostname}`);
      }
      const res = await fetch(current, {
        method,
        redirect: "manual",
        headers: {
          Authorization: this.auth,
          Depth: depth,
          "Content-Type": "application/xml; charset=utf-8",
          Accept: "application/xml, text/xml",
        },
        body,
      });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const loc = res.headers.get("location");
        await res.body?.cancel();
        if (!loc) throw new CalDavError("リダイレクト先がありません", res.status);
        current = new URL(loc, current).toString();
        continue;
      }
      if (res.status === 401 || res.status === 403) {
        await res.body?.cancel();
        throw new CalDavError(
          "iCloud の認証に失敗しました。Apple ID と App 用パスワード（secret）を確認してください。",
          res.status,
        );
      }
      if (res.status !== 207 && !(res.status >= 200 && res.status < 300)) {
        await res.body?.cancel();
        throw new CalDavError(`iCloud がエラーを返しました（HTTP ${res.status}）`, res.status);
      }
      return { text: await res.text(), url: current };
    }
    throw new CalDavError("リダイレクトが多すぎます");
  }

  private isLocalTest(): boolean {
    const h = new URL(this.base).hostname;
    return h === "localhost" || h === "127.0.0.1";
  }

  /** principal → calendar-home-set → カレンダー一覧 */
  async listCalendars(): Promise<CalendarInfo[]> {
    const principalRes = await this.request(
      this.base,
      "PROPFIND",
      `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>`,
      "0",
    );
    const principalHref = asText(parseMultistatus(principalRes.text)[0]?.props["current-user-principal"]);
    if (!principalHref) throw new CalDavError("current-user-principal が見つかりませんでした");
    const principalUrl = new URL(principalHref.trim(), principalRes.url).toString();

    const homeRes = await this.request(
      principalUrl,
      "PROPFIND",
      `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/></d:prop></d:propfind>`,
      "0",
    );
    const homeHref = asText(parseMultistatus(homeRes.text)[0]?.props["calendar-home-set"]);
    if (!homeHref) throw new CalDavError("calendar-home-set が見つかりませんでした");
    const homeUrl = new URL(homeHref.trim(), homeRes.url).toString();

    const listRes = await this.request(
      homeUrl,
      "PROPFIND",
      `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="http://apple.com/ns/ical/">
  <d:prop>
    <d:resourcetype/>
    <d:displayname/>
    <c:supported-calendar-component-set/>
    <c:calendar-description/>
    <a:calendar-color/>
  </d:prop>
</d:propfind>`,
      "1",
    );

    const calendars: CalendarInfo[] = [];
    for (const r of parseMultistatus(listRes.text)) {
      const rt = r.props["resourcetype"];
      if (!rt || typeof rt !== "object" || !("calendar" in (rt as XmlNode))) continue;
      const compSet = r.props["supported-calendar-component-set"] as XmlNode | undefined;
      const comps = ((compSet?.["comp"] as XmlNode[] | undefined) ?? []).map((c) =>
        String(c["@_name"] ?? "").toUpperCase(),
      );
      if (comps.length > 0 && !comps.includes("VEVENT")) continue; // リマインダー等は除く
      const url = new URL(r.href.trim(), listRes.url).toString();
      const id = decodeURIComponent(url.replace(/\/+$/, "").split("/").pop() ?? url);
      const name = asText(r.props["displayname"])?.trim() || id;
      const color = asText(r.props["calendar-color"])?.trim() || undefined;
      const description = asText(r.props["calendar-description"])?.trim() || undefined;
      calendars.push({ id, name, url, ...(color ? { color } : {}), ...(description ? { description } : {}) });
    }
    return calendars;
  }

  /** 期間に重なる予定ファイルを取得（繰り返しの展開はこちら側で行う） */
  async fetchEvents(calendarUrl: string, start: Date, end: Date): Promise<CalendarObject[]> {
    const res = await this.request(
      calendarUrl,
      "REPORT",
      `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop><d:getetag/><c:calendar-data/></d:prop>
  <c:filter>
    <c:comp-filter name="VCALENDAR">
      <c:comp-filter name="VEVENT">
        <c:time-range start="${toCalDavUtc(start)}" end="${toCalDavUtc(end)}"/>
      </c:comp-filter>
    </c:comp-filter>
  </c:filter>
</c:calendar-query>`,
      "1",
    );
    const out: CalendarObject[] = [];
    for (const r of parseMultistatus(res.text)) {
      const data = asText(r.props["calendar-data"]);
      if (!data || !data.includes("BEGIN:VCALENDAR")) continue;
      out.push({ href: r.href, ics: decodeNumericEntities(data) });
    }
    return out;
  }
}
