import { DurableObject } from 'cloudflare:workers'
import type { Row } from './normalize'

/** SQL that runs on every incoming event. `target`: drop | event | user | props.<key> */
export type Transformer = { when: string; target: string; expr: string }
export const CHARTS = ['number', 'line', 'bar', 'funnel', 'heatmap', 'table'] as const
export type Panel = { title: string; chart: (typeof CHARTS)[number]; sql: string }
export type Dashboard = { name: string; panels: Panel[] }
export type QueryResult =
  | { columns: string[]; rows: unknown[][]; truncated: boolean; rowsRead: number }
  | { error: string }

const MAX_ROWS = 5000
const RANGE = 'ts BETWEEN {from} AND {to}'
const STARTER: Dashboard[] = [
  {
    name: 'Overview',
    panels: [
      { title: 'Events', chart: 'number', sql: `SELECT count(*) FROM events\nWHERE ${RANGE}` },
      { title: 'Users', chart: 'number', sql: `SELECT count(DISTINCT user) FROM events\nWHERE ${RANGE}` },
      {
        title: 'Activity per day',
        chart: 'line',
        sql: `SELECT date(ts/1000, 'unixepoch') AS day,\n  count(*) AS events,\n  count(DISTINCT user) AS users\nFROM events\nWHERE ${RANGE}\nGROUP BY 1 ORDER BY 1`,
      },
      {
        title: 'Top events',
        chart: 'bar',
        sql: `SELECT event, count(*) AS total FROM events\nWHERE ${RANGE}\nGROUP BY 1 ORDER BY 2 DESC LIMIT 15`,
      },
      {
        title: 'Busiest hours (UTC)',
        chart: 'heatmap',
        sql: `SELECT substr('SunMonTueWedThuFriSat', 1 + 3 * strftime('%w', ts/1000, 'unixepoch'), 3) AS day,\n  strftime('%H', ts/1000, 'unixepoch') AS hour,\n  count(*) AS events\nFROM events\nWHERE ${RANGE}\nGROUP BY 1, 2 ORDER BY (strftime('%w', ts/1000, 'unixepoch') + 6) % 7, 2`,
      },
      {
        title: 'Latest events',
        chart: 'table',
        sql: "SELECT datetime(ts/1000, 'unixepoch') AS time, event, user, props\nFROM events ORDER BY id DESC LIMIT 50",
      },
    ],
  },
]

const ROLLBACK = new Error('rollback')
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** Builds the single INSERT that takes a whole batch (bound as one JSON array) through the transformers. */
function insertSql(transformers: Transformer[]): string {
  const steps = [
    `SELECT value->>'t' AS ts, value->>'e' AS event, value->>'u' AS user, value->>'s' AS session,
      iif(json_valid(value->>'p'), value->>'p', json_object('$raw', value->>'p')) AS props
      FROM json_each(?)`,
  ]
  for (const { when, target, expr } of transformers) {
    const from = `FROM t${steps.length - 1}`
    // Newlines keep a trailing "-- comment" in user SQL from swallowing the closing parenthesis.
    const cond = `coalesce((\n${when.trim() || '1'}\n), 0)`
    const set = (col: string, value: string) => `iif(${cond}, ${value}, ${col}) AS ${col}`
    if (target === 'drop') steps.push(`SELECT * ${from} WHERE NOT ${cond}`)
    else if (target === 'event') steps.push(`SELECT ts, ${set('event', `coalesce((\n${expr}\n), event)`)}, user, session, props ${from}`)
    else if (target === 'user') steps.push(`SELECT ts, event, ${set('user', `(\n${expr}\n)`)}, session, props ${from}`)
    else steps.push(`SELECT ts, event, user, session, ${set('props', `json_set(props, '$."${target.slice(6)}"', (\n${expr}\n))`)} ${from}`)
  }
  // MATERIALIZED: otherwise SQLite inlines each step into the next and the expression grows exponentially.
  const ctes = steps.map((s, i) => `t${i} AS MATERIALIZED (${s})`).join(',\n')
  return `INSERT INTO events (ts, event, user, session, props)
    WITH ${ctes} SELECT ts, event, user, session, props FROM t${steps.length - 1}`
}

/**
 * One SQLite database per project.
 * shortcut: one object holds 10 GB and runs one statement at a time, shard by month when a project nears either.
 */
export class Project extends DurableObject {
  #sql = this.ctx.storage.sql
  #live = this.#sql.exec("SELECT 1 FROM sqlite_master WHERE name = 'events'").toArray().length > 0
  #insert = insertSql(this.#transformers())
  /** When the project was made, until its first real event arrives. */
  #waiting = this.ctx.storage.kv.get<number>('waiting')

  #transformers() {
    return this.ctx.storage.kv.get<Transformer[]>('transformers') ?? []
  }

  create() {
    // The index covers event counts, unique users and funnels without touching the props.
    this.#sql.exec(`
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY,
        ts INTEGER NOT NULL,
        event TEXT NOT NULL,
        user TEXT,
        session TEXT,
        props TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS events_by_name ON events (event, ts, user);
    `)
    this.ctx.storage.kv.put('dashboards', STARTER)
    this.#waiting = Date.now()
    this.ctx.storage.kv.put('waiting', this.#waiting)
    this.#live = true
  }

  /** Says when a transformer broke, and once, how many minutes the project waited for its first event. */
  ingest(rows: Row[]): { broken: boolean; waited: number | null } {
    let broken = false
    if (!this.#live) return { broken, waited: null }
    const batch = JSON.stringify(rows)
    try {
      this.#sql.exec(this.#insert, batch)
    } catch (e) {
      // A transformer that fails on real data must not cost events: store the batch untransformed.
      console.error('transformer failed', message(e))
      this.#sql.exec(insertSql([]), batch)
      broken = true
    }
    // Events marked fake come from setting up, not from a connected app.
    if (!this.#waiting || rows.every((r) => r.p.includes('"fake":true'))) return { broken, waited: null }
    const waited = Math.round((Date.now() - this.#waiting) / 60_000)
    this.#waiting = undefined
    this.ctx.storage.kv.delete('waiting')
    return { broken, waited }
  }

  config() {
    if (!this.#live) return null
    return { region: this.ctx.id.jurisdiction ?? null, transformers: this.#transformers(), dashboards: this.ctx.storage.kv.get<Dashboard[]>('dashboards') ?? [] }
  }

  setDashboards(dashboards: Dashboard[]) {
    if (this.#live) this.ctx.storage.kv.put('dashboards', dashboards)
  }

  /** Adds or replaces one dashboard by name, or deletes it when `next` is null. Returns its position, or null if there was nothing to delete. */
  putDashboard(name: string, next: Dashboard | null): number | null {
    if (!this.#live) return null
    const all = this.ctx.storage.kv.get<Dashboard[]>('dashboards') ?? []
    const found = all.findIndex((d) => d.name === name)
    if (found < 0 && !next) return null
    const i = found < 0 ? all.length : found
    all.splice(i, 1, ...(next ? [next] : []))
    this.ctx.storage.kv.put('dashboards', all)
    return i
  }

  /** Deletes every event and setting. The key stays valid but stores nothing from here on. */
  async destroy() {
    this.#live = false
    await this.ctx.storage.deleteAll()
  }

  /** Returns the SQL error when a transformer does not run, and then saves nothing. */
  setTransformers(transformers: Transformer[]): string | null {
    if (!this.#live) return 'unknown project'
    const sql = insertSql(transformers)
    const sample: Row = { t: Date.now(), e: 'test', u: 'user', s: 'session', p: '{}' }
    const error = this.#dryRun(() => this.#sql.exec(sql, JSON.stringify([sample])))
    if (error) return error
    this.ctx.storage.kv.put('transformers', transformers)
    this.#insert = sql
    return null
  }

  query(sql: string): QueryResult {
    if (!this.#live) return { error: 'unknown project' }
    let result: QueryResult = { error: 'no result' }
    const error = this.#dryRun(() => {
      const cursor = this.#sql.exec(sql)
      const rows: unknown[][] = []
      let truncated = false
      for (const row of cursor.raw()) {
        if (rows.length === MAX_ROWS) {
          truncated = true
          break
        }
        rows.push(row.map((v) => (v instanceof ArrayBuffer ? `<${v.byteLength} bytes>` : v)))
      }
      if (cursor.rowsWritten > 0) throw new Error('queries are read-only')
      result = { columns: cursor.columnNames, rows, truncated, rowsRead: cursor.rowsRead }
    })
    return error ? { error } : result
  }

  /**
   * Deletes the events a condition matches, but only when `expected` is exactly how many that is.
   * Otherwise it changes nothing and says how many it would be.
   */
  deleteEvents(where: string, expected?: number): { matched: number; deleted: number } | { error: string } {
    if (!this.#live) return { error: 'unknown project' }
    const count = (condition: string) => Number(this.#sql.exec(`SELECT count(*) AS n FROM events WHERE (\n${condition}\n)`).one().n)
    let matched = 0
    let deleted = 0
    const error = this.#dryRun(() => (matched = count(where)))
    if (error) return { error }
    if (expected !== matched) return { matched, deleted }
    try {
      this.ctx.storage.transactionSync(() => {
        const before = count('1')
        this.#sql.exec(`DELETE FROM events WHERE (\n${where}\n)`)
        deleted = before - count('1')
        // Only a condition that smuggles in other statements gets here.
        if (deleted !== matched) throw new Error('nothing was deleted: the condition did more than select events')
      })
    } catch (e) {
      return { error: message(e) }
    }
    return { matched, deleted }
  }

  /** Runs `fn` and always rolls back, which makes any SQL passed through it read-only. */
  #dryRun(fn: () => void): string | null {
    try {
      this.ctx.storage.transactionSync(() => {
        fn()
        throw ROLLBACK
      })
    } catch (e) {
      if (e !== ROLLBACK) return message(e)
    }
    return null
  }
}

/** The list of projects. A single object, only touched by the dashboard. */
export class Registry extends DurableObject {
  list() {
    return [...this.ctx.storage.kv.list<string>()].map(([key, name]) => ({ key, name }))
  }
  add(key: string, name: string) {
    this.ctx.storage.kv.put(key, name)
  }
  remove(key: string) {
    this.ctx.storage.kv.delete(key)
  }
}
