# Numbers

A private blood sugar log for family and friends.

- **Server:** Fastify, SQLite (Node's built-in `node:sqlite`, no native add-ons), WebSocket sync with `ws`.
- **Browser:** Preact login and app entry with a dashboard being migrated from vanilla JS, a TinyBase `MergeableStore` saved to IndexedDB, and Chart.js. Installable as a PWA.
- **Offline:** readings are written to the local store first, so they work with no connection and merge automatically on reconnect.
- **Reading history:** add optional notes, or edit and delete saved readings from the dashboard, including offline; those changes sync when the connection returns. Export readings as JSON backups or import them additively without replacing existing records. Notes are not included in reports.
- **Dashboard chart:** morning and evening readings align by day, with 100 pixels between days in the scrollable view. Select **Show all 30 days** to fit the chart in the viewport; select it again to return to the scrollable view. Readings with the same day and value overlap.
- **Security:** the Node deployment's Security page manages fingerprint or face sign-in for this device. Managing sign-in methods requires an internet connection; adding a method requires your account password.
- **Notifications:** enable them in Settings on each device to see new readings, including your own, while the app is running. Readings entered on another device must sync first. Notifications show the value and reading date/time, including on the lock screen. They require browser permission and are turned off on sign-out. The app does not receive notifications while closed; previously saved readings and readings from older clients without creator information are not announced. Devices need accurate clocks to distinguish new readings from earlier ones. The Node deployment keeps users' readings separate.
  Notification decisions and delivery errors are logged in the browser developer console without reading values. A browser-accepted request does not guarantee that the operating system displayed it.
- **Reports:** signed-in users can generate a summary and chart for a selected period of up to one calendar year, then use **Save as PDF** and choose the browser's PDF destination. Both dates are included in local time; the default is the last 30 calendar days. Reports can include unsynced readings on the device.

## Run locally
```
npm install
cp .env.example .env     # set ADMIN_PASSWORD (10+ characters)
npm run dev              # http://localhost:3000
```
On first start, if there are no users, the admin from `ADMIN_EMAIL` / `ADMIN_NAME` / `ADMIN_PASSWORD` is created. Remove `ADMIN_PASSWORD` afterwards. Add more people at `/admin.html` (admins only).

## Where data lives (Node deployment)
- `DATA_DIR/meridian.db`: accounts, sessions, and one `store_<userId>` table per person holding their readings.
- Each person's readings sync only on `/sync/<their own id>`. The server checks the session cookie before allowing the connection.
- Signing out removes the person's data from that device.

If saved readings cannot be opened, do not clear browser data: it may contain
unsynced readings. Close other app tabs and retry; an unexpected local database
schema requires investigation before recovery.

## Commands
- `npm run create-user -- email "Name" password [admin|member]`: insert directly (run where the SQLite file is).
- `npm run create-user-sql`: interactive; prints a password-backed SQLite `INSERT`.
- `npm run create-user-sql -- --cloudflare`: prints a Cloudflare Access account `INSERT` without a password.
- `npm run vendor`: re-copies TinyBase and Preact and builds the Preact ISO router browser bundle after upgrading those dependencies.

The Preact entry verifies the app session (or completes the existing offline
unlock) before mounting protected components. [preact-iso](https://preactjs.com/guide/v11/preact-iso/)
routes the dashboard, reports, settings, and administration without a reload, sharing one local readings
session between them. Successful password and passkey sign-ins on the Node deployment also open the
dashboard without a page reload. Sign-out still uses normal browser navigation.
Administration requires an online, authorized account-list request before its
controls are shown. The gate prevents a flash of
protected UI; API and sync authorization remain server-side.

## Cloudflare migration (in progress)
The separate `cloudflare/` Worker implements D1-backed sessions and user
administration alongside a SQLite-backed TinyBase
Durable Object for the shared readings. The Node deployment remains unchanged;
Cloudflare starts with fresh data and does not migrate Node accounts or readings.

### Cloudflare Access sign-in
For the Cloudflare deployment, Cloudflare Access is the only interactive sign-in.
Create a self-hosted Access application for every public hostname attached to the
Worker, enable the One-time PIN identity provider, and attach an Allow policy for
the email addresses that have accounts in the D1 `users` table. Use a hostname-based
application rather than Worker-level Access because this app uses WebSocket sync.
The Worker requires an Access identity, maps its verified email to an existing D1
account, and keeps the existing admin/member roles. Emails without an account are
denied. Requests through an unprotected alternate hostname such as `workers.dev`
are also rejected by the Worker.

Create and test the Access application and policy before deploying the Worker
changes. The application login URL redirects to the dashboard after Access
authentication. Cloudflare no longer accepts application passwords or passkeys;
the separate Node deployment keeps its existing password/passkey login.

All Cloudflare accounts share the dashboard and reports, including editing and
deleting readings. Before deploying this version, sync the chosen source account
on all its devices, back up your data, and identify its numeric user ID from the
Cloudflare D1 `users` table (for example, `npm run cloudflare:db -- --remote
--command "SELECT id,email FROM users"`). Set the Worker runtime variable
`SHARED_READINGS_SOURCE_ID` to that ID in **Workers & Pages > numbers >
Settings > Variables and Secrets**. This points the shared dashboard at that
account's existing Durable Object; it does not copy other users' old readings.
The source account cannot be removed while it is configured. Do not change this
ID after sharing begins: choosing a different ID switches to a different store.
`keep_vars` preserves dashboard variables across Wrangler deployments.

Each user has a separate local cache of the shared data. Old per-user device
caches are not merged or deleted by the upgrade; offline changes that were not
synced before the upgrade are not copied into the shared dashboard. A device
must connect once after upgrading before it can use the updated app offline.
Refresh any open app tabs after deployment to load the new sync protocol.
Old cached data remains on the device until cleared separately. The Node
deployment continues to use its original per-user stores.

The Worker serves the frontend as static assets, with API and sync requests
routed to the Worker. Its app session is only an internal CSRF/sync handle;
Cloudflare Access is required on every API and WebSocket request. Signing out
revokes the session's open sync connections and then ends the Access session;
the Durable Object also checks session expiry and authorization for incoming
messages. The service worker caches the app shell for offline use.
The Worker's Content Security Policy permits Cloudflare's automatically
injected Web Analytics beacon. Its login stylesheet is authorized by hash;
update the hash in `cloudflare/security-headers.js` when changing the inline
stylesheet in `public/login.html`.

Production hardening and actual Cloudflare Free CPU and usage limits still need
validation. Do not deploy it for users or store real readings in it yet.

The Worker reads its D1 binding from the `CLOUDFLARE_D1_BINDING` build
environment variable when set, or otherwise from the ignored `cloudflare/.env`
file. Both use a JSON configuration fragment, not dotenv syntax:

```json
"d1_databases": [{
  "binding": "DB",
  "database_name": "your-database-name",
  "database_id": "00000000-0000-0000-0000-000000000000"
}]
```

The Cloudflare commands load the fragment into a
temporary Wrangler configuration; the database ID is not copied into tracked
files. Local development uses a simulated D1 database by default, stored under
`cloudflare/.wrangler/state`. Initialize a **fresh local** database and create
its first administrator:

```powershell
npm run cloudflare:db -- --local --file cloudflare\schema.sql
npm run create-user-sql -- --cloudflare --out C:\path\outside\the\repository\first-admin.sql
npm run cloudflare:db -- --local --file C:\path\outside\the\repository\first-admin.sql
npm run cloudflare:dev -- --var SHARED_READINGS_SOURCE_ID:1 --var CF_ACCESS_TEST_EMAIL:admin@example.test
```

Choose `admin` when prompted. Cloudflare accounts have no application password;
their email must be allowed by the Access application and match the account row.
`CF_ACCESS_TEST_EMAIL` simulates that identity only for local Worker development;
it has no effect on deployed requests and must not be configured in production.
The schema is not applied automatically. For a database initialized with the earlier
sync prototype schema, apply `cloudflare\migrations\001_application_apis.sql`
followed by `cloudflare\migrations\002_access_only_auth.sql`; this preserves
users, roles, and sessions while removing obsolete password and passkey data.
Review and back up any database before applying a migration. The `cloudflare:db` command
requires an explicit `--local` or `--remote` target. You can pass `--persist-to`
to both `cloudflare:db` and `cloudflare:dev` to use an isolated local state directory.
For local development, replace `1` with the selected local account's actual
numeric ID. The local ID need not match the deployed account's ID.

Run `npm run cloudflare:check` for a dry-run bundle, and
`node --test tests\*.test.js` for the regression tests, including an isolated
local Worker. No real D1 database is needed for those tests. Use a stable HTTPS
hostname for the Access application and Worker deployment.
`npm run cloudflare:deploy` explicitly deploys the Worker and assets; it does not
initialize D1. To connect the local
Worker to the actual D1 database, authenticate Wrangler and explicitly opt in
from PowerShell:

```powershell
$env:CLOUDFLARE_D1_REMOTE = '1'
npm run cloudflare:dev
```

Remote binding operations and `cloudflare:db -- --remote` use the real database
and can change its contents. No remote schema or account changes are made by
the commands above.

### Cloudflare Git builds

The Worker configuration names the app `numbers` and enables its
`workers.dev` address. In **Workers & Pages > numbers > Settings > Builds**,
set the repository root directory to the repository root and the deploy command
to `npm run cloudflare:deploy` rather than `npx wrangler deploy`. Set
`CLOUDFLARE_D1_BINDING` as a **build secret** to the same JSON fragment as the
local `cloudflare/.env` file. Do not commit the fragment or share it in build
logs. Build secrets are separate from Worker runtime secrets.

Push these changes to the configured production branch, then trigger or wait for
a build and check its deployment status. The deploy command will replace the
active Worker and configure its Durable Objects and D1 binding; it does **not**
create the D1 tables or first admin. Review and initialize the intended D1
database separately before attempting login; do not apply the fresh schema to
an existing database. Once deployed, an Access-authenticated `GET /health`
should return `{"ok":true}` and `/api/me` should return the Access-mapped account.
Requests without an Access identity are rejected by the Worker.
Attach the custom domain to this Worker in **Workers & Pages > numbers >
Settings > Domains & Routes**. A separate static Pages deployment cannot serve
the app's API or sync endpoints; a 404 from `/health` or `/api/me` on the custom
domain indicates that the domain is not reaching the configured Worker.

### Free-plan limits

Cloudflare currently documents a **10 ms CPU limit per HTTP Worker invocation**
on the Free plan; waiting on D1 or a Durable Object does not count as Worker CPU.
Cloudflare documents a default **30 seconds of CPU per Durable Object request or
WebSocket message**, rather than the HTTP Worker's 10 ms limit. Static files are
served asset-first except for `/` and the clean page aliases, while API and sync
requests run the Worker. Cloudflare Access supplies the user identity; the
Worker keeps application session handles only to bind API CSRF checks and
revocable sync connections to that identity.

This design is not a guarantee of Free-plan operation. The local profiler is not
a production CPU measurement or a quota-enforcing Free-plan test. After a safe
deployment with synthetic data, check per-invocation CPU and `exceededCpu` in
Cloudflare's Workers logs and profile identity lookup, session setup, sync and
report workloads. Check the current limits and quotas in Cloudflare's
[Worker limits](https://developers.cloudflare.com/workers/platform/limits/),
[Durable Object limits](https://developers.cloudflare.com/durable-objects/platform/limits/),
and [D1 limits](https://developers.cloudflare.com/d1/platform/limits/).
Each sync message validates its session against D1. Durable Object requests, WebSocket messages, alarms,
D1 reads and writes, and Worker requests all consume their respective quotas.
Cloudflare Access policies and identity-provider settings remain responsible for
login protection and MFA.

## Notes
- Bump `VERSION` in `public/sw.js` whenever you change a cached file, or devices keep the old copy.
- Readings are not validated on the server (clients write into their own store). The chart ignores malformed entries.
- Not built yet: family read-only sharing, a target-range editor (defaults 70 to 130 mg/dL, stored as `targetLow` / `targetHigh` values in each person's store).
