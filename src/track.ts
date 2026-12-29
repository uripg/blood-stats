import { findProject, registry } from './admin'

const QUIET_MS = 600_000
const last = new Map<string, number>()

/**
 * Reports how this server is used to one of its own projects, the one whose key is in STATS_KEY. Without it nothing is recorded.
 * It writes straight to that project, so the data cannot leave the server. Never throws.
 */
export async function track(env: Env, event: string, key?: string, props: Record<string, unknown> = {}) {
  // That project never reports on itself: every event would cause another.
  if (!env.STATS_KEY || key === env.STATS_KEY) return
  const now = Date.now()
  if (event === 'query_failed' || event === 'transformer_failed') {
    // A broken panel fails on every live refresh. shortcut: remembered per isolate, so a few repeats get through.
    const id = [event, key, props.via].join()
    if (now - (last.get(id) ?? 0) < QUIET_MS) return
    last.set(id, now)
  }
  try {
    const project = key && ((await registry(env).list()).find((p) => p.key === key)?.name ?? key)
    // The project is the "user" here: whoever signs in is always the same admin.
    await findProject(env, env.STATS_KEY)?.ingest([{ t: now, e: event, u: key ?? null, s: null, p: JSON.stringify({ project, ...props }) }])
  } catch (e) {
    console.error('tracking failed', String(e))
  }
}
