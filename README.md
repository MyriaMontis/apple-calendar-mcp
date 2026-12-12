# apple-calendar-mcp

A self-hosted, **read-only** remote MCP server that lets Claude read your iCloud (Apple) Calendar over CalDAV.
It runs on the Cloudflare Workers free plan, so you can use it from Claude on your iPhone even while your Mac is asleep.

**Deploy your own copy to your own Cloudflare account, for yourself only.** It is not designed to run as a shared server that holds other people's Apple IDs. (An app-specific password unlocks more than your calendar, so please don't.)

```
Claude (custom connector)
   │  OAuth (only someone who knows the passphrase can approve)
   ▼
Cloudflare Worker  /mcp   ← this project
   │  Apple ID + app-specific password (Worker secrets)
   ▼
iCloud CalDAV (caldav.icloud.com)
```

## What it can do (three tools, all read-only)

| Tool | Description |
| --- | --- |
| `list_calendars` | Lists your calendars (name, ID, color) |
| `get_events` | Events in a date range, with recurring events expanded. Defaults to the next 7 days |
| `search_events` | Keyword search across title, location and notes. Defaults to 30 days ago through 180 days ahead |

- Times are returned in `Asia/Tokyo` by default. Change `DISPLAY_TZ` in `wrangler.jsonc` to any IANA time zone.
- Events cannot be created, changed or deleted (there is no code for it).
- Calendars that are not synced with iCloud (for example "On My Mac" calendars) are not visible.

## What is stored where

| Where | What |
| --- | --- |
| Worker secrets | Apple ID, app-specific password, passphrase (stored encrypted) |
| KV (`OAUTH_KV`) | OAuth tokens and related data (hashed), and the count of wrong passphrase attempts |
| Event contents | **Not stored anywhere.** Logs and traces are off (`observability.enabled: false`) |

An app-specific password also works for things like iCloud Mail. Never paste it into a chat. Enter it only at the `wrangler secret put` prompt below.

---

## Deployment (Terminal on your Mac)

### 0. What you need

- Node.js 20 or later (check with `node -v`)
- A Cloudflare account (free: https://dash.cloudflare.com/sign-up)
- An app-specific password for your Apple ID (created in step 4)
- A passphrase of 12 characters or more. You choose it, and you enter it when approving a connection from Claude

### 1. Get the code and install dependencies

Clone this repository (or unzip it) anywhere on your Mac, then:

```sh
cd ~/path/to/apple-calendar-mcp   # wherever you put it
npm install
npm run types
npm run check        # type check, tests and a dry-run build (does not deploy)
```

You're good if `npm run check` ends with `--dry-run: exiting now.`

### 2. Log in to Cloudflare

```sh
npx wrangler login
```

A browser window opens. Allow access on the Cloudflare page.

### 3. Create the KV namespace (token storage)

```sh
npx wrangler kv namespace create OAUTH_KV
```

Replace `REPLACE_WITH_YOUR_KV_ID` in `wrangler.jsonc` with the `id` it prints.
(If wrangler asks whether to add it to your config, answering `n` and replacing the id yourself is recommended. Just make sure `OAUTH_KV` isn't listed twice. In the end there should be exactly one entry in `kv_namespaces`, with `binding` set to `OAUTH_KV` and `id` set to the real value.)

### 4. Create an app-specific password

1. Sign in at https://account.apple.com (appleid.apple.com)
2. Go to **Sign-In and Security** → **App-Specific Passwords**
3. Create one with a name like `calendar-mcp`, and use the `xxxx-xxxx-xxxx-xxxx` it shows in step 6

### 5. Deploy

```sh
npx wrangler deploy
```

The first time, you may be asked to pick a workers.dev subdomain.
Note the URL printed at the end (`https://apple-calendar-mcp.<your-subdomain>.workers.dev`).

### 6. Set the secrets (type them at the prompts yourself)

```sh
npx wrangler secret put ICLOUD_USERNAME       # your Apple ID (email address)
npx wrangler secret put ICLOUD_APP_PASSWORD   # the app-specific password from step 4
npx wrangler secret put AUTH_PASSPHRASE       # the passphrase you chose (12+ characters)
```

They take effect immediately (no redeploy needed).

### 7. Check that it works

```sh
URL=https://apple-calendar-mcp.<your-subdomain>.workers.dev
curl $URL/                                   # prints "the MCP endpoint is /mcp"
curl -i -X POST $URL/mcp                     # 401 Unauthorized is expected (requests without a token are refused)
```

### 8. Add the connector in Claude

1. Open Claude's custom connector screen (in Claude Duet: **Settings → Connections (or Plugins) → Add custom connector**; on claude.ai: the Connectors section in Settings)
2. Enter `https://apple-calendar-mcp.<your-subdomain>.workers.dev/mcp` as the URL, and a name such as `Apple Calendar`
3. When the consent page opens, check that it redirects to `claude.ai`, enter your passphrase, and press **Allow** **once** (you'll be back in Claude within a few seconds)
4. Try asking something like "What's on my calendar next week?"

Only enter your passphrase on a consent page **when you started the connection from Claude yourself.** Never enter it on a consent page opened from a link someone sent you.

---

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| "iCloud authentication failed" | Set `ICLOUD_USERNAME` / `ICLOUD_APP_PASSWORD` again with `wrangler secret put`. Make sure the app-specific password hasn't been revoked |
| Consent page says the redirect host "is not on the allowlist" | The connection isn't from Claude. If it's an app you use yourself, add its host to `ALLOWED_REDIRECT_HOSTS` in `wrangler.jsonc` and redeploy |
| "Too many wrong attempts" | 10 wrong passphrases within an hour locks approval for an hour. Wait and try again |
| Some calendars don't show up | Check on your iPhone or Mac that the calendar is stored in iCloud. Subscribed calendars and "On My Mac" calendars may not appear |
| `Error 1102` (CPU time exceeded) | The free plan allows little CPU time per request. Ask about a shorter range, or switch to Workers Paid ($5/month) |
| "This authorization expired or was already used" | **Allow** was pressed twice, or the consent page was left open for more than 10 minutes. Start the connection again from Claude and press **Allow** only once |
| Adding the connector says it's "already on your account … isn't signed in" | A connector you added earlier is still waiting for sign-in. Don't add a new one: find it in your connector list (search for `Apple`, for example) and press its Connect button |
| Approval fails even in an external browser | Run `npx wrangler tail --format pretty` while connecting to see the incoming requests (the passphrase is not shown) |
| You want to approve again from scratch | Remove the connector in Claude and add it again |

## Uninstalling

```sh
npx wrangler delete            # deletes the Worker
```

Then revoke `calendar-mcp` under **App-Specific Passwords** for your Apple ID, and remove the connector in Claude.

## Development notes

- `npm test` runs tests for iCalendar parsing and CalDAV response handling (sample data only; it never connects to iCloud)
- `src/caldav.ts`: PROPFIND / REPORT. Follows redirects manually and never sends credentials to hosts other than iCloud
- `src/ical.ts`: parsing with ical.js. Recurrences (RRULE, EXDATE and modified occurrences) are expanded here
- `src/auth.ts`: the `/authorize` consent page (passphrase and redirect host checks)
- `src/index.ts`: `@cloudflare/workers-oauth-provider` configuration (supports both DCR and CIMD)
- `CALDAV_BASE_URL` is for local testing only. Leave it unset in production
- In case an in-app browser doesn't send cookies back, the consent page also puts the library's consent cookie value into the form and restores it on submit (approval still requires the passphrase). The CSP `form-action` is `'self' https:` so it doesn't block the 302 back to Claude after approval (redirect targets are limited to claude.ai / claude.com on the server side)

## License

MIT (see `LICENSE`)
