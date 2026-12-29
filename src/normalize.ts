/** One event as the project object stores it. `p` is props, already JSON text. */
export type Row = { t: number; e: string; u: string | null; s: string | null; p: string }

const MAX_EVENTS = 1000
const DAY = 86_400_000

const label = (v: unknown) =>
  (typeof v === 'string' && v !== '') || typeof v === 'number' ? String(v).slice(0, 200) : null

/** Turns any request body into rows. Never throws and never rejects an event for its shape. */
export function normalize(body: string, now: number, country?: string): Row[] {
  let input: unknown
  try {
    input = JSON.parse(body)
  } catch {
    input = { event: '$raw', body }
  }
  return (Array.isArray(input) ? input.slice(0, MAX_EVENTS) : [input]).map((x) => toRow(x, now, country))
}

function toRow(x: unknown, now: number, country?: string): Row {
  if (typeof x === 'string') x = { event: x }
  if (typeof x !== 'object' || x === null || Array.isArray(x)) x = { event: '$raw', value: x }
  const { event, name, ts, user, session, props, ...rest } = x as Record<string, unknown>

  const time = typeof ts === 'string' ? Date.parse(ts) : Number(ts)
  const nested = typeof props === 'object' && props !== null && !Array.isArray(props)
  const all: Record<string, unknown> = { ...rest, ...(nested ? props : props === undefined ? {} : { props }) }
  // `event` wins as the event name; a `name` beside it is ordinary data.
  if (name !== undefined && (label(event) || !label(name))) all.name ??= name
  if (country) all.$country = country

  let p = '{}'
  try {
    p = JSON.stringify(all)
  } catch {} // nested too deep to serialize: keep the event, lose its props
  return {
    t: time > 0 && time < now + DAY ? Math.trunc(time) : now,
    e: label(event) ?? label(name) ?? '$unknown',
    u: label(user),
    s: label(session),
    p,
  }
}
