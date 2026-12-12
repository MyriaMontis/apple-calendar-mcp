import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

/** Worker environment variables and bindings */
export interface Env {
  /** Storage for OAuth tokens and client info (no events are stored here) */
  OAUTH_KV: KVNamespace;
  /** Helpers injected by OAuthProvider */
  OAUTH_PROVIDER: OAuthHelpers;

  /** secret: Apple ID (email address) */
  ICLOUD_USERNAME: string;
  /** secret: app-specific password created at appleid.apple.com */
  ICLOUD_APP_PASSWORD: string;
  /** secret: passphrase required to approve a connection */
  AUTH_PASSPHRASE: string;

  /** var: time zone used when returning events (e.g. Asia/Tokyo) */
  DISPLAY_TZ?: string;
  /** var: hosts allowed as OAuth redirect targets (comma-separated) */
  ALLOWED_REDIRECT_HOSTS?: string;
  /** var (local testing only): CalDAV base URL. Defaults to iCloud when unset */
  CALDAV_BASE_URL?: string;
}
