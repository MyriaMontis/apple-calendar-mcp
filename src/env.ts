import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

/** Worker の環境変数・バインディング */
export interface Env {
  /** OAuth のトークン・クライアント情報の置き場（予定は入れない） */
  OAUTH_KV: KVNamespace;
  /** OAuthProvider が差し込むヘルパー */
  OAUTH_PROVIDER: OAuthHelpers;

  /** secret: Apple ID（メールアドレス） */
  ICLOUD_USERNAME: string;
  /** secret: appleid.apple.com で発行した App 用パスワード */
  ICLOUD_APP_PASSWORD: string;
  /** secret: 接続を承認するときの合言葉 */
  AUTH_PASSPHRASE: string;

  /** var: 予定を返すときのタイムゾーン（例: Asia/Tokyo） */
  DISPLAY_TZ?: string;
  /** var: OAuth の戻り先として許すホスト（カンマ区切り） */
  ALLOWED_REDIRECT_HOSTS?: string;
  /** var（ローカル試験用のみ）: CalDAV の入口。未設定なら iCloud */
  CALDAV_BASE_URL?: string;
}
