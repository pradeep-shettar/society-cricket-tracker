# Society Cricket Tracker

A free, self-hosted web app for a housing-society cricket club: who has paid their subscription, what outside teams and guest players owe after a match, what was spent on the ground and balls, and how much is left in the club fund. Members open one short link from WhatsApp, sign in with Google, and see everything. Admins record matches and money; every change lands in an audit log that nobody can edit.

It runs entirely on free tiers (Cloudflare Workers + D1, Google sign-in, GitHub Actions) with no card on file.

<p>
  <img src="docs/screenshots/home.png" alt="Home: your dues, subscribed players with paid, part paid and not paid colours, and the club fund" width="260">
  <img src="docs/screenshots/match-day.png" alt="A played match day: ground fee split across three teams and the match fee for each guest" width="260">
  <img src="docs/screenshots/pay-by-upi.png" alt="Pay by UPI: a QR with the amount due and the payee name" width="260">
</p>

## What it does

- **Quarters** run Jan–Mar, Apr–Jun, Jul–Sep, Oct–Dec by default, or Dec–Feb, Mar–May, Jun–Aug, Sep–Nov (or Feb–Apr …) if your club counts them that way (Settings).
- **Subscriptions** work one of two ways (Settings): **share the quarter's ground cost** (every slot booked in the quarter, at what the ground charges, split equally among subscribers and recalculated whenever a slot or subscriber is added or removed; e.g. 12 Sundays × ₹3,000 = ₹36,000 ÷ 12 subscribers = ₹3,000 each; shares are rounded up to whole rupees, and the few rupees extra go into the club fund), or **a fixed fee per quarter**. If the ground changes its price, changing the ground fee per slot in Settings moves every slot from the current quarter on that was at the old price, and re-splits shares straight away. When adding someone part-way through a quarter, the admin chooses whether they share the whole quarter, only the slots from their start date (each slot is then split between whoever is in that day, so everyone else pays a little less from that date and anyone who already paid ends up in credit), or skip it; the app shows what they'll owe and how everyone else's share changes before they're added. The admin can also record that they've already paid. The Subscribers list shows who has paid this quarter, who has part paid, who hasn't, and how much is left to collect.
- **Match days** link a booked ground slot to the teams playing (Brigadiers, Mavericks and any outside teams) and the unsubscribed guests who played for our teams. Outside teams can be quoted a higher ground fee than the ground charges (e.g. ₹5,000 for a ₹3,000 slot): they pay an equal share of the quote once the match is marked played, and the extra goes to the fund. Each guest owes the match fee.
- **Slots** are booked separately, one at a time or weekly (for example every Sunday at 2 PM until the end of next quarter, unticking any dates the ground isn't available). If the ground cancels one, you record the replacement slot; the fee and its payment carry over.
- **Balances** are shown green (paid), orange (part paid) or red (not paid), judged on what is outstanding now with the oldest charge paid first. Someone who has never been charged shows "No dues yet", not paid.
- **Guide**: a Guide tab with the user guide for members and the admin guide for admins (who can switch to see the user guide). The text lives in `src/web/guides/*.md`, so updating it is a text edit.
- **Fund**: opening balance + money from subscribers, outside teams and guests − ground fees − balls.
- **UPI QR payments**: every amount due gets a QR for the club's UPI ID with the amount filled in. Members tap "I've paid" with the 12-digit UPI reference; it counts once an admin confirms it.
- **Joining**: post one join link in the WhatsApp group. Members sign in with Google, tap their own name, and an admin approves them. Nobody types email addresses. Admins and the owner who also play choose their own name on Home (and can undo a wrong pick in More), so Home shows their dues too.
- **Roles**: the owner (one Gmail address, set as a secret) can make other members admins and take it away. Admins edit; everyone else reads.
- **Audit log**: every change records who, when, and the before and after values. Database triggers block edits and deletes on it.

## How it fits together

```
 Phone (WhatsApp link → TinyURL)
        │ HTTPS
        ▼
 Cloudflare Worker ── static React app (free, unlimited)
   │  /api/* (Hono): session + role check, validation, audit row in the same transaction
   │                      │
   │                      └──► Google: verify the sign-in token
   ▼
 Cloudflare D1 (SQLite): ledger, match days, audit log  ── 7-day point-in-time restore
   ▲
   └── Cron trigger: raises quarterly dues
 GitHub Actions: tests → migrations → deploy;  weekly encrypted backup
```

| Piece | Free-plan limit | This app's use |
| --- | --- | --- |
| Workers | 100,000 requests/day, 10 ms CPU per request | A few hundred requests a week |
| Static assets | Free and unlimited | The whole React app |
| D1 | 500 MB per database, 5M rows read / 100k written per day | Well under 5 MB for years |
| Google sign-in | Free | ~40 members |

Because Workers' free plan allows 10 ms of CPU per request, the app never hashes passwords; Google signs the identity and the Worker only checks the signature. Waiting on the database doesn't count as CPU.

## Deploy your own (about 30 minutes, all in the browser)

You need a GitHub account, a Cloudflare account and a Google account. None needs a payment card, and nothing has to be installed on your computer: GitHub Actions builds, tests and deploys.

### 1. Put the code on GitHub

Push this repository to your GitHub account (public or private).

### 2. Cloudflare

1. Sign up or sign in at [dash.cloudflare.com](https://dash.cloudflare.com).
2. Open **Workers & Pages** and choose your `workers.dev` subdomain if asked. The app will live at `https://app.<your-subdomain>.workers.dev` (change `"name"` in `wrangler.jsonc` for a different first part).
3. **Storage & Databases → D1 SQL Database → Create**, name it `cricket-tracker`, and copy its **Database ID**.
4. **My Profile → API Tokens → Create Token**: start from the *Edit Cloudflare Workers* template, add **Account › D1 › Edit**, limit it to your account, create it and copy the token (it is shown once).
5. Copy your **Account ID** (shown on the account home page and in Workers & Pages).

### 3. Google sign-in

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project.
2. **Google Auth Platform → Get started**: fill in the app name and support email, choose *External*, and keep only the default `openid`, `email` and `profile` scopes. Then on **Branding** set *Application home page* to `https://app.<your-subdomain>.workers.dev` and *Application privacy policy link* to `https://app.<your-subdomain>.workers.dev/privacy` (the app ships this page; edit `public/privacy.html` if your club needs different wording). Google won't let you publish without both. Finally, **Audience → Publish app**.
3. **Clients → Create client → Web application**. Under *Authorized JavaScript origins* add `https://app.<your-subdomain>.workers.dev` (and `http://localhost:8787` and `http://localhost:5173` if you will develop locally). No redirect URI is needed.
4. Copy the **Client ID**. It is public by design.

### 4. Tell GitHub, then deploy

In your repository: **Settings → Secrets and variables → Actions**.

| Kind | Name | Value |
| --- | --- | --- |
| Secret | `CLOUDFLARE_API_TOKEN` | The token from step 2.4 |
| Secret | `CLOUDFLARE_ACCOUNT_ID` | Your account ID |
| Secret | `OWNER_EMAIL` | Your Gmail address (the owner) |
| Secret | `IP_HASH_SALT` | Any long random string |
| Variable | `D1_DATABASE_ID` | The database ID from step 2.3 |
| Variable | `GOOGLE_CLIENT_ID` | The client ID from step 3.4 |
| Variable | `DEPLOY_ENABLED` | `true` |

Then open **Actions → Deploy → Run workflow**. In about two minutes it type-checks, runs the tests and a dependency audit, creates the database tables and deploys. After that, every push to `main` deploys automatically. Forks without `DEPLOY_ENABLED` only run CI.

<details>
<summary>Prefer the command line?</summary>

```bash
npm ci
npx wrangler login
npx wrangler d1 create cricket-tracker   # paste the id into wrangler.jsonc
# put the Google client ID in wrangler.jsonc under vars.GOOGLE_CLIENT_ID
npm run db:migrate:remote
npm run deploy
npx wrangler secret put OWNER_EMAIL
npx wrangler secret put IP_HASH_SALT
```

</details>

### 5. Set up the club

1. Open the app and sign in with the owner Gmail.
2. **More → Settings**: set the quarterly fee and match fee, the club's UPI ID and payee name, the fund's opening balance and anyone's opening dues.
3. **People → Add subscriber** for each member (names only).
4. **Settings → Join link**: copy it into the WhatsApp group. Approve requests on the **People** page as they come in.
5. Make a short link: at [tinyurl.com](https://tinyurl.com) shorten `https://app.<your-subdomain>.workers.dev` with a custom alias and pin it in the group description.
6. Before relying on it, pay ₹1 through the QR from GPay, PhonePe and Paytm. If an app refuses a pre-filled amount for a personal UPI ID, the payment screen offers a QR without the amount.

## Local development

```bash
npm ci
cp .dev.vars.example .dev.vars          # set OWNER_EMAIL to your Gmail
npm run db:migrate:local
npm run dev                             # builds the app and serves everything at http://localhost:8787
```

For hot reload while working on screens, run `npm run build && npx wrangler dev` in one terminal and `npm run dev:ui` in another, then open http://localhost:5173.

```bash
npm test          # unit tests + API tests against a real local D1 (no Google needed)
npm run typecheck
npm run check     # everything CI runs
```

## Security

- **Sign-in**: Google ID tokens are verified on the server (signature, issuer, audience, expiry, verified email). Unknown Google accounts are refused unless they bring the current join code, and even then they see nothing until an admin approves them.
- **Sessions**: a random 256-bit token in a `__Host-` cookie (HttpOnly, Secure, SameSite=Strict); only its SHA-256 hash is stored; 14-day expiry. The role is read from the database on every request, so removing admin or deactivating someone takes effect at once.
- **Authorisation** is enforced on the server for every route; the UI only hides buttons.
- **Forged requests**: writes must carry this site's `Origin` and a JSON body.
- **Input**: every body is validated with Zod; money is stored in whole paise; amounts are capped at ₹1,00,000 per entry; queries are parameterised.
- **Browser**: strict Content-Security-Policy (no inline scripts or styles), HSTS, `frame-ancestors 'none'`, no third-party scripts except Google sign-in, fonts and QR codes generated locally.
- **Concurrency**: every edit carries the record's version. If two admins edit the same thing, the second gets "changed by someone else" instead of silently overwriting.
- **Privacy**: phone numbers and emails are visible to admins only; IP addresses are stored hashed; logs never contain personal data.
- **Audit log**: append-only, enforced by database triggers; each change and its audit row are written in one transaction.
- **Payee safety**: only the owner can change the UPI ID, every QR shows the payee name, and the change is audited.

Found a vulnerability? See [SECURITY.md](SECURITY.md).

## Staying free

Everything here runs on free plans, and none of them can bill you on their own:

- **Cloudflare Workers Free and D1 Free**: going over a daily limit (100,000 requests, 5 million rows read, 100,000 rows written) makes requests fail until midnight UTC. Nothing is charged. Smart Placement, cron triggers, static assets and Workers logs are all included.
- **GitHub Actions**: standard runners are free on public repositories. Without a payment method on file, GitHub blocks usage rather than charging.
- **Google sign-in**: the OAuth client needs no billing account; leave the Google Cloud project unlinked from billing.

What would cost money, so don't turn it on: the Workers Paid plan, Argo Smart Routing, larger GitHub runners, making the repository private, or linking a billing account to the Google Cloud project. The worst a flood of traffic can do on the free plans is take the app offline until the daily reset.

## Backups

D1 keeps 7 days of point-in-time history on the free plan. The `Weekly encrypted backup` workflow adds a weekly export, encrypted with [age](https://age-encryption.org) and kept as a workflow artifact for 90 days.

```bash
age-keygen -o cricket-backup-key.txt   # keep this file private and offline
```

Add the printed public key (`age1…`) as the GitHub secret `BACKUP_AGE_PUBLIC_KEY`. To restore into a fresh database:

```bash
age -d -i cricket-backup-key.txt backup-2027-01-04.sql.age > restore.sql
npx wrangler d1 create cricket-tracker-restored
npx wrangler d1 execute cricket-tracker-restored --remote --file restore.sql
```

Then set the `D1_DATABASE_ID` variable (or `database_id` in `wrangler.jsonc`) to the restored database and deploy.

## Configuration

| Name | Where | What |
| --- | --- | --- |
| `GOOGLE_CLIENT_ID` | GitHub variable (or `wrangler.jsonc` vars) | OAuth client ID (public) |
| `OWNER_EMAIL` | GitHub secret (or Worker secret) | The owner's Gmail; always has full control |
| `IP_HASH_SALT` | GitHub secret (or Worker secret) | Random string for hashing IP addresses |
| `D1_DATABASE_ID` | GitHub variable (or `database_id` in `wrangler.jsonc`) | Your D1 database |
| `name` | `wrangler.jsonc` | Worker name, the first part of the address |
| Cron | `wrangler.jsonc` triggers | Daily 18:35 UTC (00:05 IST) dues check |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `BACKUP_AGE_PUBLIC_KEY` | GitHub secrets | Deploy and backup |
| `DEPLOY_ENABLED` | GitHub variable | `true` turns on deploys and backups |

Club name, team names, fees, UPI ID and the join code are changed in the app's Settings page.

## Data model

Money is never stored as a running balance. Every amount owed is a row in `charges`, every amount received a row in `payments`, every amount spent a row in `expenses`. Balances, "total they owe" and "played on dates" are calculated (`v_subscriber_balances`, `v_outside_team_balances`, `v_unsubscribed_player_balances`), so a corrected payment can never leave a stale total behind. Records are voided with a reason, never erased. See [`migrations/0001_init.sql`](migrations/0001_init.sql).

## Project layout

```
migrations/          D1 schema, views and triggers
src/shared/          Business rules shared by server and browser (fee split, colours, quarters, UPI links)
src/worker/          Hono API, auth, security middleware, cron job
src/web/             React app (Vite + Tailwind)
tests/               Unit tests and end-to-end API tests on a local D1
.github/workflows/   CI, deploy, weekly backup
```

## A note on tooling

This project uses `wrangler.jsonc` with Wrangler 4. Cloudflare now also offers the `cf` CLI with a typed `cloudflare.config.ts`; Wrangler's own configuration keeps working, and migrating is optional.

## License

[MIT](LICENSE)
