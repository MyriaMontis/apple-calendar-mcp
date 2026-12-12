# apple-calendar-mcp

iCloud（Apple純正）カレンダーを **読み取り専用** で Claude に渡す、自作のリモート MCP サーバーです。
Cloudflare Workers の無料枠で動き、Mac が寝ていても iPhone の Claude から使えます。

> **English:** A self-hosted, read-only remote MCP server that lets Claude read your iCloud (Apple) Calendar over CalDAV. It runs on the Cloudflare Workers free plan, uses OAuth (the approval page is guarded by a passphrase you choose), and never stores your events. Each user deploys their own copy with their own Apple app-specific password; nothing is shared. Setup steps below are in Japanese, but the commands are the same.

**自分専用に、自分の Cloudflare にデプロイして使うものです。** 他人の Apple ID を預かる共用サーバーとして動かすことは想定していません（App用パスワードは予定以外にも使える鍵なので、やめておきましょう）。

```
Claude（Duet のカスタムコネクタ）
   │  OAuth（合言葉を知っている人だけ承認できる）
   ▼
Cloudflare Worker  /mcp   ← このプロジェクト
   │  Apple ID ＋ App用パスワード（Worker の secret）
   ▼
iCloud CalDAV（caldav.icloud.com）
```

## できること（ツール3つ・全部読み取りだけ）

| ツール | 内容 |
| --- | --- |
| `list_calendars` | カレンダーの一覧（名前・ID・色） |
| `get_events` | 期間の予定（繰り返しは展開済み）。省略時は今日から7日間 |
| `search_events` | タイトル・場所・メモのキーワード検索。省略時は30日前〜180日後 |

- 時刻は `Asia/Tokyo`（`wrangler.jsonc` の `DISPLAY_TZ` で変更可）。
- 予定の作成・変更・削除はできません（コードにありません）。
- iCloud と同期していないカレンダー（「このMac」だけのものなど）は見えません。

## どこに何が残るか

| 場所 | 残るもの |
| --- | --- |
| Worker の secret | Apple ID、App用パスワード、合言葉（暗号化して保存） |
| KV（OAUTH_KV） | OAuth のトークン類（ハッシュ化）と、合言葉のまちがい回数 |
| 予定の中身 | **どこにも保存しない**。ログ・トレースもオフ（`observability.enabled: false`） |

App用パスワードは iCloud メールなどにも使える鍵です。チャットには絶対に貼らず、下の `wrangler secret put` のプロンプトにだけ入力してください。

---

## デプロイ手順（Mac のターミナル）

### 0. 用意するもの

- Node.js 20 以上（`node -v` で確認）
- Cloudflare のアカウント（無料。https://dash.cloudflare.com/sign-up ）
- Apple ID の App用パスワード（手順 4 で作る）
- 合言葉（12文字以上。Claude からの接続を承認するときに入力する。自分で決める）

### 1. フォルダを置いて依存を入れる

このリポジトリを clone するか zip を展開して、Mac の好きな場所に置いて:

```sh
cd ~/path/to/apple-calendar-mcp   # 置いた場所に合わせる
npm install
npm run types
npm run check        # 型チェック・テスト・ビルド確認（デプロイはしない）
```

`npm run check` の最後に `--dry-run: exiting now.` が出れば OK。

### 2. Cloudflare にログイン

```sh
npx wrangler login
```

ブラウザが開くので、Cloudflare の画面で許可します。

### 3. KV（トークン置き場）を作る

```sh
npx wrangler kv namespace create OAUTH_KV
```

表示された `id` を `wrangler.jsonc` の `REPLACE_WITH_YOUR_KV_ID` と置き換えます。
（wrangler が「設定に追加しますか？」と聞いてきたら `n` で断り、自分で置き換えるのがおすすめ。`OAUTH_KV` が二重にならないようにだけ注意。最終的に `kv_namespaces` が1つで、`binding` が `OAUTH_KV`、`id` が実際の値になっていれば OK）

### 4. App用パスワードを作る

1. https://account.apple.com （appleid.apple.com）にサインイン
2. 「サインインとセキュリティ」→「App用パスワード」
3. 名前は `calendar-mcp` などにして作成 → 表示された `xxxx-xxxx-xxxx-xxxx` を次の手順ですぐ使う

### 5. デプロイ

```sh
npx wrangler deploy
```

初回は workers.dev のサブドメイン名を聞かれることがあります。
最後に出る URL（`https://apple-calendar-mcp.＜サブドメイン＞.workers.dev`）を控えておきます。

### 6. secret を登録（プロンプトに自分で入力）

```sh
npx wrangler secret put ICLOUD_USERNAME       # Apple ID（メールアドレス）
npx wrangler secret put ICLOUD_APP_PASSWORD   # 手順4の App用パスワード
npx wrangler secret put AUTH_PASSPHRASE       # 自分で決めた合言葉（12文字以上）
```

登録した時点で反映されます（再デプロイ不要）。

### 7. 動いているか確かめる

```sh
URL=https://apple-calendar-mcp.＜サブドメイン＞.workers.dev
curl $URL/                                   # 「MCP の入口は /mcp です」が出る
curl -i -X POST $URL/mcp                     # 401 Unauthorized が出れば正常（トークンなしは断る）
```

### 8. Claude にコネクタを追加

1. Claude のカスタムコネクタ追加画面を開く（Claude Duet なら **設定 → Connections（または Plugins）→ Add custom connector**、claude.ai なら設定のコネクタ欄）
2. URL に `https://apple-calendar-mcp.＜サブドメイン＞.workers.dev/mcp` を入れる。名前は `Apple Calendar` など
3. 承認画面が開いたら、送り先が `claude.ai` になっていることを確かめて、合言葉を入れて「許可」を **1回だけ** 押す（数秒で Claude の画面に戻る）
4. チャットで「来週の予定を教えて」などと聞いてみる

承認画面で合言葉を入れるのは、**自分で Claude から接続を始めたときだけ** にしてください。人から送られてきたリンクの承認画面には入れないこと。

---

## 困ったとき

| 症状 | 対処 |
| --- | --- |
| 「iCloud の認証に失敗しました」 | `ICLOUD_USERNAME` / `ICLOUD_APP_PASSWORD` を `wrangler secret put` で入れ直す。App用パスワードを取り消していないか確認 |
| 承認画面で「許可リストにありません」 | Claude 以外の送り先。自分で使うアプリなら `wrangler.jsonc` の `ALLOWED_REDIRECT_HOSTS` に足して再デプロイ |
| 「まちがいが多すぎます」 | 合言葉を1時間に10回まちがえると1時間締め出し。時間をおいてやり直す |
| 一部のカレンダーが出ない | iPhone/Mac の設定で、そのカレンダーが iCloud に入っているか確認。購読カレンダーや「このMac」だけのものは出ないことがある |
| `Error 1102`（CPU 時間超過） | 無料プランは1リクエストあたりの CPU 時間が短い。期間を短くして聞くか、Workers Paid（月5ドル）にする |
| 「This authorization expired or was already used」 | 「許可」を2回押した、または承認画面を10分以上開いたままだった。Claude 側から接続をやり直し、許可は1回だけ押す |
| Add しようとすると「already on your account … isn't signed in」 | 前に追加したコネクタがサインイン前のまま残っている。新しく足さず、コネクタ一覧で `Apple` などと検索して、そのコネクタの Connect を押す |
| 外部ブラウザでも承認が通らない | `npx wrangler tail --format pretty` を流しながら接続すると、届いたリクエストが見える（合言葉は表示されない） |
| もう一度承認し直したい | Claude 側でコネクタを外して追加し直す |

## 使うのをやめるとき

```sh
npx wrangler delete            # Worker を消す
```

そのあと Apple ID の「App用パスワード」から `calendar-mcp` を取り消し、Claude のコネクタも外します。

## 開発メモ

- `npm test` … iCalendar の解釈・CalDAV の返事の読み取りのテスト（サンプルデータ。実際の iCloud には接続しない）
- `src/caldav.ts` … PROPFIND / REPORT。リダイレクトは自前で追い、iCloud 以外のホストへは送らない
- `src/ical.ts` … ical.js で解釈。繰り返し（RRULE・EXDATE・個別変更）はこちらで展開
- `src/auth.ts` … `/authorize` の承認画面（合言葉・送り先チェック）
- `src/index.ts` … `@cloudflare/workers-oauth-provider` の設定（DCR と CIMD の両方に対応）
- `CALDAV_BASE_URL` はローカル試験用。本番では設定しない
- 承認画面は、アプリ内ブラウザで Cookie が戻らない場合に備えて、ライブラリの同意 Cookie の値をフォームにも入れて補っている（許可には合言葉が必須）。CSP の `form-action` は、許可後の Claude への 302 を止めないよう `'self' https:` にしている（送り先はサーバー側で claude.ai / claude.com に限定）

## ライセンス

MIT（`LICENSE` を参照）
