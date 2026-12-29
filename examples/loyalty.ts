// A fake loyalty app: phones, browsers and shop tills all sending to one project.
// npm run dev, then npm run demo. The first run writes 30 days of history, then live traffic runs until Ctrl+C.
import { createStats } from 'blood-stats'

declare const process: { env: Record<string, string | undefined> }

const URL = process.env.STATS_URL ?? 'http://localhost:8787'
const HISTORY = Number(process.env.EVENTS ?? 100_000)
const NAME = 'Loyalty demo'
const MINUTE = 60_000
const DAY = 86_400_000
const DAYS = 30
const DEVICES = 4 // a few events every ten seconds, so today does not tower over the history
const start = Date.now()

const random = (n: number) => Math.floor(Math.random() * n)
const chance = (p: number) => Math.random() < p
const pick = <T>(list: readonly T[]) => list[random(list.length)]!

async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(`${URL}/api/${path}`, {
    method,
    headers: { authorization: `Bearer ${process.env.ADMIN_TOKEN}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(`${path}: ${(data as { error: string }).error}`)
  return data as T
}

// --- The app -------------------------------------------------------------

type Client = 'ios' | 'android' | 'web' | 'pos'
type Emit = (event: string, props?: Record<string, unknown>) => void | Promise<void>

const STORES = ['Prague', 'Brno', 'Ostrava', 'Plzen', 'Olomouc']
const REWARDS = [['Free coffee', 100], ['10% off', 250], ['Free lunch', 500], ['Tote bag', 800]] as const
const ERRORS: Record<Client, string[]> = {
  ios: ['Network timeout', 'Wallet pass rejected'],
  android: ['Network timeout', 'Push token expired'],
  web: ['Failed to fetch', 'Session expired'],
  pos: ['Printer offline', 'Card reader timeout'],
}

const members = Array.from({ length: 4000 }, (_, i) => ({
  id: 'member_' + (i + 1),
  client: pick<Client>(['ios', 'ios', 'ios', 'ios', 'android', 'android', 'android', 'web', 'web']),
  // Half were here before the history starts, the rest joined during it.
  joined: start - DAYS * DAY + Math.max(0, Math.random() * 2 - 1) * DAYS * DAY,
}))
type Member = (typeof members)[number]

/** Android 4.2.0 shipped six days ago with a broken scanner, 4.2.1 fixed it three days later. */
function version(client: Client, at: number) {
  const age = (start - at) / DAY
  if (client === 'android') return age > 6 ? '4.1.3' : age > 3 ? '4.2.0' : '4.2.1'
  return { ios: '4.1.5', web: '2026.12', pos: '1.8' }[client]
}

/** One visit in the phone or web app. */
async function visit(member: Member, at: number, emit: Emit) {
  const click = (button: string, screen: string) => emit('ui_click', { button, screen })
  const fail = (message: string, screen: string) => emit('error', { message, screen })

  await emit('app_open')
  await emit('screen_view', { screen: 'home' })
  if (chance(0.3)) await click('banner_promo', 'home')
  if (chance(0.03)) await fail(pick(ERRORS[member.client]), 'home')

  if (chance(0.6)) {
    await click('show_card', 'home')
    await emit('screen_view', { screen: 'card' })
    if (version(member.client, at) === '4.2.0' && chance(0.45)) return fail('Scanner: camera permission lost', 'card')
    await emit('card_scan', { store: pick(STORES) })
    if (chance(0.75)) {
      const amount = Math.round((3 + Math.random() ** 2 * 90) * 100) / 100
      await emit('transaction', { amount, currency: 'EUR', points: Math.floor(amount * 10), store: pick(STORES) })
    }
  }
  if (chance(0.35)) {
    await click('rewards_tab', 'home')
    await emit('screen_view', { screen: 'rewards' })
    const [reward, cost] = pick(REWARDS)
    if (chance(0.5)) await click('reward_details', 'rewards')
    if (chance(0.3)) {
      await click('redeem', 'rewards')
      await emit('reward_redeemed', { reward, cost })
    }
  }
}

/** One purchase at a till. The tills are old and still call a transaction "tx": a transformer renames it. */
async function till(emit: Emit) {
  await emit('heartbeat')
  if (chance(0.04)) return emit('error', { message: pick(ERRORS.pos), screen: 'checkout' })
  const amount = Math.round((3 + Math.random() ** 2 * 60) * 100) / 100
  await emit('tx', { amount, currency: 'EUR', points: Math.floor(amount * 10), store: pick(STORES) })
}

// --- The project ---------------------------------------------------------

const RANGE = 'ts BETWEEN {from} AND {to}'
const day = "date(ts/1000, 'unixepoch') AS day"
const perClient = ['ios', 'android', 'web', 'pos'].map((c) => `  count(*) FILTER (WHERE props->>'client' = '${c}') AS ${c}`).join(',\n')

const transformers = [
  { when: "event = 'heartbeat'", target: 'drop', expr: '' },
  { when: "event = 'tx'", target: 'event', expr: "'transaction'" },
  { when: "event = 'transaction'", target: 'props.basket', expr: "iif(props->>'amount' >= 50, 'large', iif(props->>'amount' >= 15, 'medium', 'small'))" },
]

const dashboards = [
  {
    name: 'Loyalty',
    panels: [
      { title: 'Active members', chart: 'number', sql: `SELECT count(DISTINCT user) FROM events\nWHERE ${RANGE}` },
      { title: 'Transactions', chart: 'number', sql: `SELECT count(*) FROM events\nWHERE event = 'transaction' AND ${RANGE}` },
      { title: 'Revenue (EUR)', chart: 'number', sql: `SELECT sum(props->>'amount') FROM events\nWHERE event = 'transaction' AND ${RANGE}` },
      { title: 'Rewards redeemed', chart: 'number', sql: `SELECT count(*) FROM events\nWHERE event = 'reward_redeemed' AND ${RANGE}` },
      {
        title: 'Transactions, rewards and signups per day',
        chart: 'line',
        sql: `SELECT ${day},\n  count(*) FILTER (WHERE event = 'transaction') AS transactions,\n  count(*) FILTER (WHERE event = 'reward_redeemed') AS rewards,\n  count(*) FILTER (WHERE event = 'signup') AS signups\nFROM events\nWHERE ${RANGE}\nGROUP BY 1 ORDER BY 1`,
      },
      {
        title: 'Funnel: open, scan, pay, redeem',
        chart: 'funnel',
        sql: `WITH
  a AS (SELECT user, min(ts) AS ts FROM events
        WHERE event = 'app_open' AND ${RANGE} GROUP BY user),
  b AS (SELECT a.user, min(e.ts) AS ts FROM a
        JOIN events e ON e.event = 'card_scan' AND e.user = a.user AND e.ts >= a.ts GROUP BY a.user),
  c AS (SELECT b.user, min(e.ts) AS ts FROM b
        JOIN events e ON e.event = 'transaction' AND e.user = b.user AND e.ts >= b.ts GROUP BY b.user),
  d AS (SELECT c.user FROM c
        JOIN events e ON e.event = 'reward_redeemed' AND e.user = c.user AND e.ts >= c.ts GROUP BY c.user)
SELECT 'Opened the app' AS step, (SELECT count(*) FROM a) AS members
UNION ALL SELECT 'Scanned the card', (SELECT count(*) FROM b)
UNION ALL SELECT 'Paid', (SELECT count(*) FROM c)
UNION ALL SELECT 'Redeemed a reward', (SELECT count(*) FROM d)`,
      },
      { title: 'Revenue by store (EUR)', chart: 'bar', sql: `SELECT props->>'store' AS store, round(sum(props->>'amount')) AS revenue\nFROM events\nWHERE event = 'transaction' AND ${RANGE}\nGROUP BY 1 ORDER BY 2 DESC` },
      { title: 'Transactions by hour (UTC)', chart: 'heatmap', sql: `SELECT substr('SunMonTueWedThuFriSat', 1 + 3 * strftime('%w', ts/1000, 'unixepoch'), 3) AS day,\n  strftime('%H', ts/1000, 'unixepoch') AS hour,\n  count(*) AS transactions\nFROM events\nWHERE event = 'transaction' AND ${RANGE}\nGROUP BY 1, 2 ORDER BY (strftime('%w', ts/1000, 'unixepoch') + 6) % 7, 2` },
      { title: 'Transactions by basket', chart: 'bar', sql: `SELECT props->>'basket' AS basket, count(*) AS total\nFROM events\nWHERE event = 'transaction' AND ${RANGE}\nGROUP BY 1 ORDER BY 2 DESC` },
      { title: 'Most redeemed rewards', chart: 'bar', sql: `SELECT props->>'reward' AS reward, count(*) AS total\nFROM events\nWHERE event = 'reward_redeemed' AND ${RANGE}\nGROUP BY 1 ORDER BY 2 DESC` },
    ],
  },
  {
    name: 'Clicks',
    panels: [
      { title: 'Clicks', chart: 'number', sql: `SELECT count(*) FROM events\nWHERE event = 'ui_click' AND ${RANGE}` },
      { title: 'Clicks per app open', chart: 'number', sql: `SELECT round(1.0 * count(*) FILTER (WHERE event = 'ui_click')\n  / count(*) FILTER (WHERE event = 'app_open'), 2)\nFROM events WHERE ${RANGE}` },
      { title: 'Most clicked buttons', chart: 'bar', sql: `SELECT props->>'button' AS button, count(*) AS clicks\nFROM events\nWHERE event = 'ui_click' AND ${RANGE}\nGROUP BY 1 ORDER BY 2 DESC` },
      { title: 'Events per day by client', chart: 'line', sql: `SELECT ${day},\n${perClient}\nFROM events\nWHERE ${RANGE}\nGROUP BY 1 ORDER BY 1` },
    ],
  },
  {
    name: 'Errors',
    panels: [
      { title: 'Errors', chart: 'number', sql: `SELECT count(*) FROM events\nWHERE event = 'error' AND ${RANGE}` },
      { title: 'Members affected', chart: 'number', sql: `SELECT count(DISTINCT user) FROM events\nWHERE event = 'error' AND ${RANGE}` },
      { title: 'Errors by app version', chart: 'bar', sql: `SELECT props->>'client' || ' ' || (props->>'version') AS version, count(*) AS errors\nFROM events\nWHERE event = 'error' AND ${RANGE}\nGROUP BY 1 ORDER BY 2 DESC` },
      { title: 'Errors per day by client', chart: 'line', sql: `SELECT ${day},\n${perClient}\nFROM events\nWHERE event = 'error' AND ${RANGE}\nGROUP BY 1 ORDER BY 1` },
      { title: 'Top errors', chart: 'bar', sql: `SELECT props->>'message' AS message, count(*) AS errors\nFROM events\nWHERE event = 'error' AND ${RANGE}\nGROUP BY 1 ORDER BY 2 DESC LIMIT 10` },
      { title: 'Latest errors', chart: 'table', sql: `SELECT datetime(ts/1000, 'unixepoch') AS time, user,\n  props->>'client' AS client, props->>'version' AS version, props->>'message' AS message\nFROM events\nWHERE event = 'error' AND ${RANGE}\nORDER BY ts DESC LIMIT 50` },
    ],
  },
]

// --- Traffic -------------------------------------------------------------

/** History needs old timestamps, which the SDK never sends, so it goes to the endpoint directly. */
async function writeHistory(key: string) {
  let batch: object[] = []
  let sent = 0
  const flush = async () => {
    const res = await fetch(`${URL}/i/${key}`, { method: 'POST', body: JSON.stringify(batch) })
    if (!res.ok) throw new Error(`ingest answered ${res.status}`)
    sent += batch.length
    batch = []
  }
  const emitAs = (member: Member, client: Client, at: number): Emit => (event, props) => {
    batch.push({ event, user: member.id, ts: at, props: { client, version: version(client, at), ...props } })
    at += 1000 + random(8000)
    if (batch.length === 1000) return flush()
  }

  for (const m of members) if (m.joined > start - DAYS * DAY) await emitAs(m, m.client, m.joined)('signup')
  while (sent < HISTORY) {
    const at = start - 5 * MINUTE - Math.random() * DAYS * DAY
    const hour = new Date(at).getUTCHours()
    if (hour < 6 && chance(0.85)) continue // shops are closed at night
    const member = pick(members)
    if (member.joined > at) continue
    if (chance(0.25)) await till(emitAs(member, 'pos', at))
    else await visit(member, at, emitAs(member, member.client, at))
  }
  if (batch.length) await flush()
  console.log(`Wrote ${sent.toLocaleString('en')} events of history.`)
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** One device in use right now. Each has its own SDK instance, like a real install would. */
async function device(key: string, isTill: boolean) {
  const stats = createStats({ url: URL, key })
  for (;;) {
    await sleep(random(120_000))
    const member = pick(members)
    const client = isTill ? 'pos' : member.client
    const emit: Emit = async (event, props) => {
      stats.track(event, { client, version: version(client, Date.now()), ...props }, member.id)
      await sleep(300 + random(2500))
    }
    await (isTill ? till(emit) : visit(member, Date.now(), emit))
  }
}

const projects = await api<{ key: string; name: string }[]>('projects')
let key = projects.find((p) => p.name === NAME)?.key
if (!key) {
  key = (await api<{ key: string }>('projects', 'POST', { name: NAME })).key
  await api(`projects/${key}/transformers`, 'PUT', transformers)
  await api(`projects/${key}/dashboards`, 'PUT', dashboards)
  await writeHistory(key)
}
console.log(`Dashboard: ${URL}/#${key}\nSending live traffic from ${DEVICES} devices. Ctrl+C stops it.`)
await Promise.all(Array.from({ length: DEVICES }, (_, i) => device(key, i % 5 === 0)))
