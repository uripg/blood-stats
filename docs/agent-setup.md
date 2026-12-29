# Set up blood-stats in a project

This guide is for any coding agent: Claude Code, Codex, Cursor or another. Someone asked you to add analytics to the project you are in. Follow these steps in order. If some are already done, for example because the session was restarted, check what exists and continue from there. The result is: the app sends the right events, a dashboard shows them, and the user has seen it work.

You need the address of the user's blood-stats server, for example `https://stats.example.com`. If you were not given it, ask. There is no public server.

## 1. Connect to the server

Look for the blood-stats MCP tools, such as `list_projects`, and call it. If that works, go to step 2.

If not, add the server yourself. It is a remote MCP server (streamable HTTP) with OAuth sign-in, at the user's address followed by `/mcp`. Add it for the user, not only for this project, and do not commit its settings:

| You are | Run | The user signs in with |
|---|---|---|
| Claude Code | `claude mcp add --scope user --transport http blood-stats https://stats.example.com/mcp` | `claude mcp login blood-stats`, in a separate terminal and not with `!`. Then restart Claude Code with `claude --continue` |
| Codex | `codex mcp add blood-stats --url https://stats.example.com/mcp` | The link it prints, or `codex mcp login blood-stats` |
| Anything else | Add a remote MCP server the way your own documentation says | Usually a page that opens by itself |

Then stop and tell the user what is left to do: sign in on the page with their admin token and, if you do not see the tools after that, restart you and send the same message again.

- Never ask for the admin token in the chat, never look for it, and never write it to a file. Only the user types it, on the sign-in page.
- If you cannot use MCP servers at all, say so and stop here. The rest needs them.

## 2. Understand the product

Read before you ask. Look at the README, routes and screens, the data model, payments, sign-up, onboarding, background jobs, error handling, and any analytics that are already there. Then answer for yourself:

- What does this product do, and for whom?
- What is the moment a user first gets real value from it?
- What do people do again and again if they like it?
- How does it make money, or what else counts as success?
- Where can people get stuck or leave?
- Which clients exist: web, mobile, server, jobs?

If the project already has analytics, keep it, reuse its event names, and ask whether blood-stats should run beside it or replace it.

## 3. Decide what is worth measuring

Pick the few numbers that would change a decision. Most products need these:

| Question | Typical KPI |
|---|---|
| Do people arrive? | New users per day |
| Do they get value? | Share of new users who reach the first valuable moment |
| Do they come back? | Weekly retention |
| Does it make money? | Revenue, paying users, conversion to paid |
| Where do they leave? | A funnel through the main flow |
| Does it work? | Errors per day, and which ones |

Then work backwards to the events. Aim for 5 to 12:

- Name them as something that happened, in `snake_case`: `signup`, `order_paid`. Use one name on every client.
- Add only the props you will filter or group by, such as `plan` or `amount`.
- Every event must feed a KPI or a chart. If you cannot say which, leave it out.
- Never send passwords, tokens, emails, names, message contents or other personal data. Use the internal user ID.

## 4. Ask the user, then wait

Show your proposal in one short message, and stop until they answer:

1. One sentence on what you think the product is and what success means.
2. The KPIs, most important first.
3. A table of events: name, when it is sent, props, which KPI it feeds.
4. Only the questions the code could not answer. Three at most, each with your suggestion.

End with: "What should I add, remove or change?" Do not write code or create anything before they agree.

## 5. Find or create the project

Every app has its own project, and the key says which one an event belongs to.

- **You were given a key:** use that project and do not create another. Check that `list_projects` has the key, and that its name fits the app you are in. If not, stop and ask. Events go to the server's address followed by `/i/` and the key.
- **You were not given a key:** use the project `list_projects` shows for this app, or make one with `create_project`. Keep the `key`, and the `sendEventsTo` address if you made it.

## 6. Add the SDK

```sh
npm install https://github.com/uripg/blood-stats/releases/download/v0.1.0/blood-stats-0.1.0.tgz
```

Do not run `npm install blood-stats`. The SDK is not on npm, so a package with that name would be someone else's.

Create the client once, in one file, and import it everywhere:

```ts
import { createStats } from 'blood-stats'

export const stats = createStats({
  url: process.env.STATS_URL!, // use the way this project exposes settings to each client
  key: process.env.STATS_KEY!,
})
```

- Follow the project's own conventions for files, settings and types.
- The key can only write, so it may be shipped to browsers and apps.
- Call `stats.track('order_paid', { amount: 9 })` where the thing has really happened, not where a button is pressed.
- Send money and other facts that matter from the server, once.
- Call `stats.identify(user.id)` after login and `stats.reset()` after logout.
- On a server pass the user with each event: `stats.track('order_paid', { amount: 9 }, user.id)`.
- In a serverless function, `await stats.flush()` before it returns. On Cloudflare Workers, create the client inside the request handler and use `ctx.waitUntil(stats.flush())`.
- It never throws and never waits, so do not wrap it in try/catch.
- For something that is not JavaScript, POST the same JSON to the `sendEventsTo` address from `create_project`.

Run the project's own type check, tests and build.

## 7. Send fake events

Write a throwaway script outside the repository. It should POST arrays of up to 1,000 events to the `sendEventsTo` address:

```json
[{ "event": "signup", "user": "fake_12", "ts": 1767000000000, "props": { "plan": "free", "fake": true } }]
```

- Put `"fake": true` in the props of **every** one, so you can delete them later.
- Cover **every** event you agreed on, with the same names and props as the code.
- Spread `ts` (milliseconds) over the last 30 days, with a few hundred made-up users.
- Make it believable: people drop out along the funnel, some come back in later weeks, some hit errors.

An answer of `202` means received. Wait two seconds, then check with `query` that every event arrived:

```sql
SELECT event, count(*) AS total, count(DISTINCT user) AS users FROM events GROUP BY 1 ORDER BY 2 DESC
```

## 8. Build the dashboard

Use `save_dashboard`. The MCP server's instructions say what each chart expects, and the [SQL cookbook](https://github.com/uripg/blood-stats#sql-cookbook) has queries for funnels, retention and more.

- Three or four `number` panels first, with the main KPIs.
- Then the main KPI over time as a `line`, the main flow as a `funnel`, retention as a `heatmap`, and errors.
- About 6 to 10 panels. Use `{from}` and `{to}` so the date range works.
- Give titles people understand, with units: "Revenue (EUR)".

The answer lists the rows of each panel. If one has none, fix it. Check that the figures make sense for the events you sent.

Then test the real path: run the app locally, do one or two of the tracked actions, and confirm with `query` that they arrived. Note their `id`s, since you will delete them too. If you cannot run it, say so in your last message.

## 9. Show it to the user

Open the `url` that `save_dashboard` returned, with `open` on macOS, `xdg-open` on Linux or `start` on Windows, and give the link too.

Say that these are fake events, name what to look at, and ask: "Does this answer your questions, or should I change something?" Change it until they are happy.

## 10. Clean up and finish

Once the user is happy, delete the fake events so the real numbers start clean:

1. Call `delete_events` with `where` set to `props->>'fake' = 1`, and without `expected`. It deletes nothing and returns how many match.
2. If that is the number you sent, call it again with `expected` set to it.
3. Do the same for the events from your local run, by `id`.

Delete only events you made. If the count is not what you expect, stop and ask.

Then tell the user it is set up, briefly:

- the link to the dashboard, which stays empty until real events arrive
- which events are tracked, and in which file the client is
- the settings production needs: `STATS_URL` and `STATS_KEY`
- what you could not test
- that the browser SDK keeps a random ID on the device, which may need consent where their users are

Real numbers appear once the app is released with those settings. Do not commit, push or deploy unless the user asked you to.
