# blood-stats

Tiny analytics client for a self-hosted [blood-stats](https://github.com/uripg/blood-stats) server on Cloudflare. No dependencies. It never throws and never makes your app wait.

```sh
npm install https://github.com/uripg/blood-stats/releases/download/v0.1.0/blood-stats-0.1.0.tgz
```

```ts
import { createStats } from 'blood-stats'

export const stats = createStats({
  url: 'https://stats.example.com', // your own server, required
  key: 'your-project-key',          // public and write-only, safe to ship
})

stats.track('signup', { plan: 'pro' })
stats.identify('user_123') // after login
stats.reset()              // after logout
```

Without a `url` and `key` it logs one warning and does nothing. There is no default server: [deploy your own](https://github.com/uripg/blood-stats#deploy-your-own).

## Typed events (optional)

```ts
const stats = createStats<{
  signup: { plan: 'free' | 'pro' }
  pay: { eur: number }
}>({ url, key })

stats.track('pay', { eur: 9 })
```

## On a server

One process serves many users, so pass the user with each event. Flush before a serverless function returns:

```ts
stats.track('pay', { eur: 9 }, user.id)
await stats.flush() // never rejects
```

On Cloudflare Workers, create the client inside the request handler and use `ctx.waitUntil(stats.flush())`.

## What it does

- Sends events in batches, one second after the first or at 50 events, and when the page is hidden.
- Keeps up to 1,000 events in memory while the server is unreachable and retries with growing delays. Older events are dropped first. If a response is lost, a retry can store a batch twice.
- In browsers it keeps a random visitor ID in `localStorage` and a session ID in `sessionStorage`, and adds `$path` and `$referrer`. Check whether that needs consent where your users are.
