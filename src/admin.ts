import { CHARTS, type Dashboard, type QueryResult, type Transformer } from './project'

// What someone holding the admin token can do. The dashboard's API and the MCP server both go through here.

const DAY = 86_400_000

/** Objects made in a jurisdiction store and run only there. Empty for local dev, whose runtime does not support it. */
const where = <T extends Rpc.DurableObjectBranded>(ns: DurableObjectNamespace<T>, env: Env) =>
  env.JURISDICTION ? ns.jurisdiction(env.JURISDICTION) : ns

export function registry(env: Env) {
  const ns = where(env.REGISTRY, env)
  return ns.get(ns.idFromName('registry'))
}

export async function createProject(env: Env, input: unknown): Promise<{ key: string; name: string } | null> {
  const name = typeof input === 'string' ? input.trim().slice(0, 100) : ''
  if (!name) return null
  const id = where(env.PROJECTS, env).newUniqueId()
  await env.PROJECTS.get(id).create()
  await registry(env).add(id.toString(), name)
  return { key: id.toString(), name }
}

/** Deletes the events first: if that fails, the project is still listed and can be deleted again. */
export async function deleteProject(env: Env, key: string) {
  await findProject(env, key)?.destroy()
  await registry(env).remove(key)
}

export function findProject(env: Env, key: string) {
  try {
    return env.PROJECTS.get(env.PROJECTS.idFromString(key))
  } catch {
    return null
  }
}

/** Runs one read-only query with {from} and {to} filled in, the last 30 days unless told otherwise. */
export function runSql(project: NonNullable<ReturnType<typeof findProject>>, sql: string, from?: unknown, to?: unknown) {
  const time = (v: unknown, fallback: number) => String(Number.isFinite(v) ? Math.trunc(v as number) : fallback)
  // The cast: RPC types cannot describe unknown[][].
  return project.query(sql.replaceAll('{from}', time(from, Date.now() - 30 * DAY)).replaceAll('{to}', time(to, Date.now()))) as unknown as Promise<QueryResult>
}

const sha256 = (s: string) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))

export async function isAdmin(token: string, env: Env): Promise<boolean> {
  if (!env.ADMIN_TOKEN) return false
  const [a, b] = await Promise.all([sha256(token), sha256(env.ADMIN_TOKEN)])
  return crypto.subtle.timingSafeEqual(a, b)
}

/** Changes with the admin token, so access that was granted under an old token can be refused. */
export const fingerprint = async (env: Env) => [...new Uint8Array(await sha256('grant:' + env.ADMIN_TOKEN))].map((b) => b.toString(16).padStart(2, '0')).join('')

const strings = (x: unknown, ...keys: string[]) =>
  typeof x === 'object' && x !== null && keys.every((k) => typeof (x as Record<string, unknown>)[k] === 'string')

export const isDashboards = (x: unknown): x is Dashboard[] =>
  Array.isArray(x) &&
  x.every((d) => strings(d, 'name') && Array.isArray(d.panels) && d.panels.every((p: any) => strings(p, 'title', 'chart', 'sql') && CHARTS.includes(p.chart)))

export const TARGET = /^(drop|event|user|props\.[\w$-]+)$/
export const isTransformers = (x: unknown): x is Transformer[] =>
  Array.isArray(x) && x.every((t) => strings(t, 'when', 'target', 'expr') && TARGET.test(t.target) && (t.target === 'drop' || t.expr.trim()))
