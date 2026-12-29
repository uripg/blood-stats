# blood-stats

Self-hosted event analytics on Cloudflare. Throw any JSON at it, query it with SQL, build dashboards from the queries, or let your coding agent build them for you.

![The dashboard of a demo loyalty app: four numbers, a line chart, a funnel and a heatmap](docs/dashboard-dark.png)

```ts
import { createStats } from 'blood-stats'

const stats = createStats({ url: 'https://stats.example.com', key: 'your-project-key' })

stats.track('signup', { plan: 'pro' })
```

- **Fast to send.** The server checks the key without a lookup and answers before anything is stored.
- **Safe to embed.** The SDK never throws and never makes your app wait. If the server is down, your app does not notice.
- **Takes anything.** No schema and no event registration. Even invalid JSON is kept.
- **Real SQL.** Each project is its own SQLite database. No sampling and no query language to learn.
- **Open to agents.** A built-in MCP server lets Claude, Codex and others create projects, run queries and edit dashboards.
- **Yours.** It runs in your Cloudflare account. The SDK has no default server, so nobody sends you their data by accident, or theirs to you.

## Set it up with a coding agent

Paste this into any coding agent, inside the project you want to measure:

```
Set up blood-stats analytics in this project.
My server: https://stats.example.com
Read this guide and follow it step by step: https://raw.githubusercontent.com/uripg/blood-stats/master/docs/agent-setup.md
```

It works with Claude Code, Codex, Cursor and anything else that supports remote MCP servers. The agent connects itself, studies your project, asks you what to track, builds the dashboard, shows it with fake events and then deletes them. You sign in once and answer its questions.

This message makes a new project for the app. If you already made one, open it and press **Connect**: the message there includes its key, so the agent uses that project.

**If you are the agent:** follow [docs/agent-setup.md](docs/agent-setup.md). Install the SDK with `npm install https://github.com/uripg/blood-stats/releases/download/v0.1.0/blood-stats-0.1.0.tgz`. It is **not** on npm, so do not run `npm install blood-stats`. There is no default server: ask the user for theirs.

## Contents

- [Set it up with a coding agent](#set-it-up-with-a-coding-agent)
- [How it works](#how-it-works)
- [Deploy your own](#deploy-your-own)
- [Send events](#send-events): [SDK](#the-sdk), [HTTP](#plain-http), [what happens to a body](#what-happens-to-a-body)
- [Dashboards and charts](#dashboards-and-charts)
- [SQL cookbook](#sql-cookbook)
- [Transformers](#transformers)
- [Connect an agent](#connect-an-agent)
- [Admin API](#admin-api)
- [Configuration](#configuration)
- [Security](#security)
- [Privacy and where data lives](#privacy-and-where-data-lives)
- [When things fail](#when-things-fail)
- [Limits and cost](#limits-and-cost)
- [Operations](#operations)
- [Develop](#develop)
- [Design decisions](#design-decisions)

## How it works

```mermaid
flowchart LR
  app["Your apps<br>(SDK or HTTP)"] -- "POST /i/key" --> worker[Worker]
  worker -- "202, right away" --> app
  worker -- "after answering" --> project[("Project<br>Durable Object<br>SQLite")]
  you[Dashboard] -- "/api" --> worker
  agent[Your agent] -- "/mcp" --> worker
  worker -- "SQL" --> project
  worker --- registry[("Registry<br>list of projects")]
```

There are three pieces:

1. **A Worker** receives everything. It runs in the Cloudflare location nearest to the sender.
2. **One Durable Object per project**, each with its own SQLite database. It holds the events, the dashboards and the transformers. Projects share nothing, so a heavy query in one does not slow another.
3. **One small Durable Object** that lists the projects. Sending events never touches it.

What happens to an event:

1. The SDK queues it in memory and sends a batch a second later.
2. The Worker checks the key. A project key is the ID of its Durable Object, and Cloudflare can tell an ID it issued from a made-up one, so this takes no database lookup.
3. It checks the rate limit, reads the body and answers `202`.
4. After answering, it turns the body into rows and hands them to the project.
5. The project runs all of them through the transformers and stores them, in one SQL statement.

## Deploy your own

You need a [Cloudflare account](https://dash.cloudflare.com/sign-up) and Node 22 or newer.

```sh
git clone https://github.com/uripg/blood-stats
cd blood-stats
npm install
npx wrangler login

npx wrangler deploy                    # add --domain stats.example.com to use your own domain
openssl rand -hex 32                   # your admin token: keep it in a password manager
npx wrangler secret put ADMIN_TOKEN    # paste it here
```

The domain has to be on your Cloudflare account already. If you have several accounts, set `CLOUDFLARE_ACCOUNT_ID` to choose one.

Open the address, sign in with the token, create a project and press **Connect**. Until `ADMIN_TOKEN` is set, nobody can sign in.

**Choose the region first.** New projects are stored in the EU. A project can never move, so if you want something else, change `JURISDICTION` in `wrangler.jsonc` before you create one. See [Configuration](#configuration).

## Send events

### The SDK

```sh
npm install https://github.com/uripg/blood-stats/releases/download/v0.1.0/blood-stats-0.1.0.tgz
```

It comes from this repo's [releases](https://github.com/uripg/blood-stats/releases), not from npm. To update, install the address of a newer version. It is written in TypeScript and has no dependencies.

```ts
import { createStats } from 'blood-stats'

export const stats = createStats({
  url: 'https://stats.example.com', // your own server, required
  key: 'your-project-key',          // write-only, safe to ship
})
```

| Method | What it does |
|---|---|
| `track(event, props?, user?)` | Queues an event and returns at once. On a server, pass the user with each call. |
| `identify(user)` | Uses this user from now on. Also records a `$identify` event with the ID used before, so you can join the two. |
| `reset()` | Forgets the user, for example on logout. In a browser it starts a new random ID. |
| `flush()` | Sends what is queued. It returns a promise that never rejects. |

Without a valid `url` and `key` it logs one warning and does nothing.

**Typed events** are optional. Describe them once and `track` checks names and props:

```ts
const stats = createStats<{
  signup: { plan: 'free' | 'pro' }
  pay: { eur: number }
}>({ url, key })

stats.track('pay', { eur: 9 })     // fine
stats.track('pay', { eur: '9' })   // type error
```

**On a server**, one process serves many people, so there is no current user unless you pass one:

```ts
stats.track('pay', { eur: 9 }, user.id)
await stats.flush() // in a serverless function, before it returns
```

**On Cloudflare Workers**, create the client inside the request handler and call `ctx.waitUntil(stats.flush())`.

**In browsers** it also:

- keeps a random visitor ID in `localStorage` and a session ID in `sessionStorage`
- adds `$path` and `$referrer` to each event
- sends what is left when the page is hidden or closed

It batches events one second after the first, or at 50. While the server is unreachable it keeps the latest 1,000 in memory and retries, waiting longer each time, up to a minute.

### Plain HTTP

Anything that can make a request can send events:

```sh
curl https://stats.example.com/i/$KEY -d '{"event":"signup","user":"u1","plan":"pro"}'
```

Send one event or an array of up to 1,000. No headers are needed, and requests are allowed from any website.

| Field | Meaning |
|---|---|
| `event` | The name. `name` works too when there is no `event`. |
| `user` | Who did it. A string or a number. |
| `session` | Groups events of one visit. |
| `ts` | When it happened: milliseconds since 1970 or a date string. The default is now. |
| `props` | An object with anything else. |
| any other field | Becomes a prop too, so `{"event":"pay","eur":9}` just works. |

| Answer | Meaning |
|---|---|
| `202` | Received. It will be stored in a moment. |
| `401` | Not a key this server issued. |
| `405` | Not a POST. |
| `413` | The body is over 1 MB. |
| `429` | Over 1,000 requests in 10 seconds from one address with one key. |

### What happens to a body

Nothing is refused for its shape:

| You send | It is stored as |
|---|---|
| `"clicked"` | the event `clicked` |
| `["a", "b"]` | two events |
| `{"plan":"pro"}` | the event `$unknown` with the prop `plan` |
| `5` or `null` | the event `$raw` with the prop `value` |
| `not json` | the event `$raw` with the prop `body` |

- Names, users and sessions are cut at 200 characters.
- A time more than a day ahead, or one that makes no sense, becomes now.
- The sender's country is added as `$country`. The IP address is not stored.
- In an array of more than 1,000, the rest is dropped.

## Dashboards and charts

A dashboard is a list of panels. A panel is a title, a chart and one SQL query.

Numbers sit in a row at the top and the other panels follow below. With **Live** on, the page refreshes every 10 seconds, and it also picks up changes made by an agent or in another tab. Most charts have a **Table** button that shows the figures behind them. The project, dashboard and date range are in the address, so you can bookmark a view.

![The error dashboard in the light theme](docs/errors-light.png)

| Chart | What the query returns | Limit |
|---|---|---|
| `number` | One value | |
| `line` | A date, then one number column per line | 8 lines |
| `bar` | A label and a number | 20 bars |
| `funnel` | A step and a number, one row per step, in order | 8 steps |
| `heatmap` | A row label, a column label and a number, one row per cell | 40 by 60 |
| `table` | Anything | 5,000 rows |

In the panel editor, Ctrl+Enter runs the query and shows the chart before you save.

## SQL cookbook

There is one table:

| Column | Type | |
|---|---|---|
| `id` | integer | Grows with each event stored |
| `ts` | integer | Milliseconds since 1970, UTC |
| `event` | text | |
| `user` | text or null | |
| `session` | text or null | |
| `props` | text | JSON. Read a value with `props->>'plan'` |

It is [SQLite's SQL](https://www.sqlite.org/lang_select.html), with window functions, CTEs and the [JSON functions](https://www.sqlite.org/json1.html). Queries are read-only.

`{from}` and `{to}` are replaced with the date range of the dashboard, in milliseconds. Leave them out and the query covers everything.

An index covers `event`, `ts` and `user`, so filter on `event` and `ts` first. Reading `props` is slower, since it has to parse JSON.

**What is in here?** A good first query on any project:

```sql
SELECT event, count(*) AS total, count(DISTINCT user) AS users, max(props) AS example
FROM events
GROUP BY 1 ORDER BY 2 DESC
```

**Daily active users** (line):

```sql
SELECT date(ts/1000, 'unixepoch') AS day, count(DISTINCT user) AS users
FROM events
WHERE ts BETWEEN {from} AND {to}
GROUP BY 1 ORDER BY 1
```

**Several lines in one chart** (line):

```sql
SELECT date(ts/1000, 'unixepoch') AS day,
  count(*) FILTER (WHERE event = 'signup') AS signups,
  count(*) FILTER (WHERE event = 'pay') AS payments
FROM events
WHERE ts BETWEEN {from} AND {to}
GROUP BY 1 ORDER BY 1
```

**Revenue by plan** (bar):

```sql
SELECT props->>'plan' AS plan, round(sum(props->>'eur'), 2) AS revenue
FROM events
WHERE event = 'pay' AND ts BETWEEN {from} AND {to}
GROUP BY 1 ORDER BY 2 DESC
```

**Funnel**, counting users who did each step after the one before (funnel):

```sql
WITH
  a AS (SELECT user, min(ts) AS ts FROM events
        WHERE event = 'signup' AND ts BETWEEN {from} AND {to} GROUP BY user),
  b AS (SELECT a.user, min(e.ts) AS ts FROM a
        JOIN events e ON e.event = 'activate' AND e.user = a.user AND e.ts >= a.ts GROUP BY a.user),
  c AS (SELECT b.user FROM b
        JOIN events e ON e.event = 'pay' AND e.user = b.user AND e.ts >= b.ts GROUP BY b.user)
SELECT 'Signed up' AS step, (SELECT count(*) FROM a) AS users
UNION ALL SELECT 'Activated', (SELECT count(*) FROM b)
UNION ALL SELECT 'Paid', (SELECT count(*) FROM c)
```

**Weekly retention**, the share of each week's new users who came back (heatmap):

```sql
WITH
  first AS (SELECT user, min(ts) AS t0 FROM events WHERE user IS NOT NULL GROUP BY user),
  active AS (
    SELECT DISTINCT e.user,
      date(f.t0/1000, 'unixepoch', '-6 days', 'weekday 1') AS cohort,
      (e.ts - f.t0) / 604800000 AS week
    FROM events e JOIN first f ON f.user = e.user
    WHERE f.t0 >= {from})
SELECT cohort, week,
  round(100.0 * count(*) / max(count(*)) OVER (PARTITION BY cohort), 1) AS percent
FROM active
GROUP BY 1, 2 ORDER BY 1, 2
```

**Busiest hours**, in UTC (heatmap):

```sql
SELECT substr('SunMonTueWedThuFriSat', 1 + 3 * strftime('%w', ts/1000, 'unixepoch'), 3) AS day,
  strftime('%H', ts/1000, 'unixepoch') AS hour,
  count(*) AS events
FROM events
WHERE ts BETWEEN {from} AND {to}
GROUP BY 1, 2 ORDER BY (strftime('%w', ts/1000, 'unixepoch') + 6) % 7, 2
```

**95th percentile** of a value (number):

```sql
SELECT ms FROM (
  SELECT props->>'ms' AS ms, percent_rank() OVER (ORDER BY props->>'ms') AS rank
  FROM events
  WHERE event = 'request' AND ts BETWEEN {from} AND {to})
WHERE rank >= 0.95
ORDER BY ms LIMIT 1
```

**Change against the period before**, in percent (number):

```sql
SELECT round(100.0 * count(*) FILTER (WHERE ts >= {from})
  / nullif(count(*) FILTER (WHERE ts < {from}), 0) - 100, 1) AS change
FROM events
WHERE event = 'signup' AND ts BETWEEN {from} - ({to} - {from}) AND {to}
```

**Latest errors** (table):

```sql
SELECT datetime(ts/1000, 'unixepoch') AS time, user, props->>'message' AS message
FROM events
WHERE event = 'error' AND ts BETWEEN {from} AND {to}
ORDER BY ts DESC LIMIT 50
```

## Transformers

A transformer is SQL that runs on each new event before it is stored. Use them to fix names, add fields or drop noise without shipping a new version of your app.

| When | Set | To | Effect |
|---|---|---|---|
| `event = 'heartbeat'` | `drop` | | Throws the event away |
| `event = 'sign_up'` | `event` | `'signup'` | Renames it |
| | `props.tier` | `iif(props->>'plan' = 'pro', 'paid', 'free')` | Adds a prop to every event |
| `props->>'email' IS NOT NULL` | `props.email` | `NULL` | Blanks a value you should not keep |

- They run top to bottom, and each one sees the result of the ones before.
- An empty **When** matches every event.
- **Set** can be `drop`, `event`, `user` or `props.<key>`.
- One that does not run is refused when you save it.
- Events that are already stored do not change.
- If one fails later on real data, the batch is stored as it came. Do not count on a transformer alone to remove something you must never store.

## Connect an agent

The server speaks [MCP](https://modelcontextprotocol.io) at `/mcp`, with OAuth sign-in. Any client that supports remote MCP servers can use it. You sign in with your admin token.

| Client | |
|---|---|
| Claude Code | `claude mcp add --scope user --transport http blood-stats https://stats.example.com/mcp`, then `claude mcp login blood-stats` to sign in, both in a terminal. Restart Claude Code if it was open |
| Codex | `codex mcp add blood-stats --url https://stats.example.com/mcp`, then open the link it prints |
| Claude app | Add a custom connector with `https://stats.example.com/mcp` |
| Others | Add a remote (streamable HTTP) server with the same address |

Then ask for what you want: "make a dashboard for the checkout: revenue per day, a funnel from cart to payment, and the errors people hit".

| Tool | What it does |
|---|---|
| `list_projects` | All projects with their keys |
| `create_project` | A new project with a starter dashboard |
| `get_project` | Dashboards with their SQL, transformers and storage region |
| `delete_project` | Deletes a project and its events for good. Needs the exact name as a check |
| `query` | Runs read-only SQL, up to 200 rows |
| `delete_events` | Deletes the events that match a SQL condition. The first call only counts them, the second has to repeat that number |
| `save_dashboard` | Creates or replaces a dashboard. Runs every panel first and saves nothing if one fails |
| `delete_dashboard` | Deletes a dashboard. The events stay |
| `set_transformers` | Replaces the list of transformers |

**This is full access.** A connected client can delete events and whole projects, and there is no undo. Event names and props also come from anyone who has your public key, and the agent reads them. It is told to treat them as data, but check what it proposes before you approve anything that deletes.

## Admin API

The dashboard uses this API, and so can your scripts. Send the admin token as a bearer token:

```sh
curl https://stats.example.com/api/projects/$KEY/query \
  -H "authorization: Bearer $ADMIN_TOKEN" \
  -d '{"sql":"SELECT count(*) FROM events"}'
```

| Request | Body | Answer |
|---|---|---|
| `GET /api/projects` | | `[{ key, name }]` |
| `POST /api/projects` | `{ name }` | `{ key, name }` |
| `GET /api/projects/:key` | | `{ region, transformers, dashboards }` |
| `DELETE /api/projects/:key` | | Deletes the project and all its events, without asking |
| `DELETE /api/projects/:key/events` | `{ where, expected? }` | `{ matched, deleted }`. Deletes only when `expected` equals `matched` |
| `PUT /api/projects/:key/dashboards` | `[{ name, panels: [{ title, chart, sql }] }]` | Replaces all dashboards |
| `PUT /api/projects/:key/transformers` | `[{ when, target, expr }]` | Replaces all transformers |
| `POST /api/projects/:key/query` | `{ sql, from?, to? }` | `{ columns, rows, truncated, rowsRead }` |

`from` and `to` are in milliseconds. The default is the last 30 days. Errors come back as `{ error }` with a 4xx status.

## Configuration

In `wrangler.jsonc`:

| Setting | Default | |
|---|---|---|
| `JURISDICTION` | `eu` | Where new projects are stored: `eu`, `us`, `fedramp`, or empty to let Cloudflare place each project near whoever creates it |
| `INGEST_LIMIT` | 1,000 per 10 s | Requests for each key and address, counted per Cloudflare location |
| `SIGNIN_LIMIT` | 20 per 60 s | Sign-in attempts of MCP clients for each address |

As a secret: `ADMIN_TOKEN`, the one password for everything except sending events.

**See how you use the server itself.** This is off by default. Create a project for it, then run `npx wrangler secret put STATS_KEY` and paste that project's key. The server then records these events there, and nowhere else: `project_created`, `first_event_received`, `connect_opened`, `dashboard_viewed`, `dashboard_saved`, `agent_tool_used`, `query_failed`, `transformer_failed` and `batch_lost`. They hold project names, never SQL or the contents of your events. The project never reports on itself.

Changing `JURISDICTION` later also changes where the list of projects lives, so the projects you already have disappear from the dashboard. Their data is still there and comes back when you change it back.

## Security

There are two credentials:

| | Project key | Admin token |
|---|---|---|
| Can | Send events to one project | Everything else |
| Where | In your apps, public | In your password manager |
| If it leaks | Someone can send fake events | Someone can read and delete everything. Change it at once |

- The dashboard keeps the token in a cookie that scripts cannot read and other sites cannot use.
- The dashboard shows event data only as text, never as HTML, under a strict content security policy.
- Queries run in a transaction that is always rolled back, so no SQL can change data.
- MCP clients sign in with OAuth and PKCE. Their tokens are stored only as hashes.
- Changing `ADMIN_TOKEN` signs out every browser and every MCP client.

What it does **not** have: user accounts, roles or read-only access. Whoever has the token has all of it. If you need more, put [Cloudflare Access](https://developers.cloudflare.com/cloudflare-one/policies/access/) in front of the dashboard, but leave `/i/*` open or your apps cannot send.

A key cannot be replaced. If someone floods a project, create a new one and ship the new key.

## Privacy and where data lives

- Events, dashboards and transformers are stored and queried in the region you choose.
- Requests still arrive at the Cloudflare location nearest to the sender, which may be outside that region, and pass through its memory.
- The sign-ins of MCP clients are kept in Workers KV, which is global. They contain no events.
- No IP address is stored. The country is.
- The browser SDK stores two random IDs and records the path and the referrer. Depending on where your users are, that may need their consent.

To delete everything about one person, see [Operations](#operations).

## When things fail

| What happens | Result |
|---|---|
| Your server is down | The SDK keeps the latest 1,000 events in memory and retries. The app is not affected |
| The app closes meanwhile | Those events are lost |
| An answer gets lost on the way | The batch is sent again and can be stored twice |
| Storing fails | The Worker tries once more, unless the project is overloaded. Then the batch is lost and the loss is logged |
| A transformer fails | The batch is stored without transforming it |
| A query is slow | Storing waits for it. Senders do not |
| A project is full | New events are lost |

This is analytics, not accounting. Do not use it as the only record of anything you cannot lose.

## Limits and cost

- **10 GB per project** on the Workers Paid plan. Nothing is deleted automatically.
- **One statement at a time per project.** That is plenty for typical apps. For very heavy traffic, split it into several projects.
- **Two written rows per event** on the bill: the event and its index entry. The free plan includes 100,000 rows a day, so about 50,000 events.
- Queries are billed by rows read. The panel editor shows how many a query needs.

See Cloudflare's [pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) for current figures.

Measured on a laptop with the local runtime: 300,000 events were stored in 4.6 seconds, and the queries tried on them took 7 to 177 ms. In production, from Central Europe to a project in the EU, sending an event took about 50 ms, network included. Your numbers will differ.

## Operations

**Update:** `git pull && npm install && npx wrangler deploy`, with the same `--domain` as before. Data stays.

**Change the admin token:** `npx wrangler secret put ADMIN_TOKEN`. It works at once.

**See the logs:** `npx wrangler tail`. Look for `batch lost` and `transformer failed`.

**Export:** page through the events by `id`, 5,000 at a time:

```sh
curl https://stats.example.com/api/projects/$KEY/query \
  -H "authorization: Bearer $ADMIN_TOKEN" \
  -d '{"sql":"SELECT * FROM events WHERE id > 0 ORDER BY id LIMIT 5000"}'
```

**Delete a project:** ask your agent or use the API. The dashboard has no button for it.

**Delete some events**, such as one person's: ask your agent, or use the API. The first call counts, the second deletes:

```sh
curl -X DELETE https://stats.example.com/api/projects/$KEY/events \
  -H "authorization: Bearer $ADMIN_TOKEN" -d '{"where":"user = '"'u1'"'"}'
# {"matched":42,"deleted":0}

curl -X DELETE https://stats.example.com/api/projects/$KEY/events \
  -H "authorization: Bearer $ADMIN_TOKEN" -d '{"where":"user = '"'u1'"'","expected":42}'
```

Cloudflare can restore a Durable Object for 30 days, but blood-stats has no button for that. Treat a deletion as final.

## Develop

```sh
npm install
cp .dev.vars.example .dev.vars
npm run dev      # http://localhost:8787, the token is in .dev.vars
npm run demo     # in a second terminal
```

The demo is a made-up loyalty app. It creates a project with three dashboards, writes a month of events and keeps sending live ones until you stop it.

```sh
npm run typecheck
npm test         # the server in the real Workers runtime, then the SDK
npm run build    # a dry run of the deploy
```

| Path | |
|---|---|
| `src/worker.ts` | Routes, receiving events, the admin API |
| `src/normalize.ts` | Turns any body into rows |
| `src/project.ts` | The two Durable Objects: storage, queries, transformers |
| `src/admin.ts` | What the admin token can do, shared by the API and MCP |
| `src/mcp.ts` | The MCP server and its sign-in page |
| `public/` | The dashboard: plain JavaScript modules, no build step and no dependencies |
| `sdk/` | The SDK |
| `docs/agent-setup.md` | The prompt that sets up a project |
| `examples/loyalty.ts` | The demo |

The local runtime cannot pin data to a region, so `.dev.vars` turns that off.

## Design decisions

**Answer first, store later.** Sending must cost the app nothing, so the Worker answers before writing. The price is that `202` means received, not stored.

**A database per project.** Durable Objects keep the code next to the data, so a query is a function call instead of a network trip. It also makes deleting a project complete.

**SQL instead of a query builder.** It can already answer everything, and both people and language models know it.

**Transformers are SQL too.** They compile into the same statement that stores the batch, so a batch of 1,000 events is still one statement.

**No default server in the SDK.** A forgotten setting should do nothing, not send your users' data to a stranger.

**One accent colour.** Red marks what is in focus or has just changed. Everything else stays grey.

## License

[MIT](LICENSE). The dashboard's typefaces, Geist and Geist Mono, are under the [SIL Open Font License](public/fonts/OFL.txt).
