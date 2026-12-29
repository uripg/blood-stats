import { createProject, deleteProject, findProject, isAdmin, isDashboards, isTransformers, registry, runSql } from './admin'
import { normalize } from './normalize'

export { Project, Registry } from './project'

const MAX_BODY = 1_000_000
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-max-age': '86400',
}

export default {
  async fetch(req, env, ctx): Promise<Response> {
    const { pathname, protocol } = new URL(req.url)
    if (pathname.startsWith('/i/')) return ingest(req, env, ctx, pathname.slice(3))
    if (pathname.startsWith('/api/')) return api(req, env, pathname.slice(5).split('/'), protocol === 'https:')
    // Loaded only when used, so it costs the ingest path nothing.
    if (/^\/(mcp|authorize|oauth\/\w+|\.well-known\/.+)$/.test(pathname)) return (await import('./mcp')).serve(req, env, ctx)
    return new Response('not found', { status: 404 })
  },
} satisfies ExportedHandler<Env>

/** Answers before anything is stored: the app sending events never waits for the database. */
async function ingest(req: Request, env: Env, ctx: ExecutionContext, key: string): Promise<Response> {
  const reply = (status: number) => new Response(null, { status, headers: CORS })
  if (req.method === 'OPTIONS') return reply(204)
  if (req.method !== 'POST') return reply(405)

  const now = Date.now()
  let id: DurableObjectId
  try {
    // Throws for any key this namespace did not mint, so a key is checked without a lookup.
    id = env.PROJECTS.idFromString(key)
  } catch {
    return reply(401)
  }
  const { success } = await env.INGEST_LIMIT.limit({ key: `${key}:${req.headers.get('cf-connecting-ip')}` })
  if (!success) return reply(429)

  if (Number(req.headers.get('content-length')) > MAX_BODY) return reply(413)
  const body = await req.text()
  if (body.length > MAX_BODY) return reply(413)

  ctx.waitUntil(store(env, id, body, now, req.cf?.country as string | undefined))
  return reply(202)
}

// shortcut: two attempts, then the batch is lost, put a Queue in between if every event must survive.
async function store(env: Env, id: DurableObjectId, body: string, now: number, country?: string) {
  const rows = normalize(body, now, country)
  if (!rows.length) return
  try {
    await env.PROJECTS.get(id).ingest(rows)
  } catch (e) {
    const { retryable, overloaded } = e as { retryable?: boolean; overloaded?: boolean }
    if (!retryable || overloaded) return console.error('batch lost', rows.length, String(e))
    await env.PROJECTS.get(id).ingest(rows)
  }
}

async function api(req: Request, env: Env, [root, key, action]: string[], secure: boolean): Promise<Response> {
  const fail = (status: number, error: string) => Response.json({ error }, { status })
  const body = req.method === 'GET' ? null : ((await req.json().catch(() => null)) as Record<string, unknown> | null)

  if (root === 'login' && req.method === 'POST') {
    if (typeof body?.token !== 'string' || !(await isAdmin(body.token, env))) return fail(401, 'wrong token')
    const cookie = `token=${encodeURIComponent(body.token)}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=2592000${secure ? '; Secure' : ''}`
    return Response.json({ ok: true }, { headers: { 'set-cookie': cookie } })
  }

  const token =
    req.headers.get('authorization')?.replace(/^Bearer /i, '') ??
    req.headers.get('cookie')?.match(/(?:^|;\s*)token=([^;]*)/)?.[1]
  if (!token || !(await isAdmin(safeDecode(token), env))) return fail(401, 'not signed in')
  if (root !== 'projects') return fail(404, 'not found')

  if (!key) {
    if (req.method === 'GET') return Response.json(await registry(env).list())
    if (req.method !== 'POST') return fail(405, 'method not allowed')
    const created = await createProject(env, body?.name)
    return created ? Response.json(created, { status: 201 }) : fail(400, 'name is required')
  }

  const project = findProject(env, key)
  if (!project) return fail(404, 'unknown project')

  switch (`${req.method} ${action ?? ''}`) {
    case 'GET ': {
      const config = await project.config()
      return config ? Response.json(config) : fail(404, 'unknown project')
    }
    case 'DELETE ':
      await deleteProject(env, key)
      return Response.json({ ok: true })
    case 'PUT dashboards':
      if (!isDashboards(body)) return fail(400, 'invalid dashboards')
      await project.setDashboards(body)
      return Response.json({ ok: true })
    case 'PUT transformers': {
      if (!isTransformers(body)) return fail(400, 'invalid transformers: target is drop, event, user or props.<key>')
      const error = await project.setTransformers(body)
      return error ? fail(400, error) : Response.json({ ok: true })
    }
    case 'DELETE events': {
      if (typeof body?.where !== 'string' || !body.where.trim()) return fail(400, 'where is required')
      const result = await project.deleteEvents(body.where, typeof body.expected === 'number' ? body.expected : undefined)
      return Response.json(result, { status: 'error' in result ? 400 : 200 })
    }
    case 'POST query': {
      if (typeof body?.sql !== 'string') return fail(400, 'sql is required')
      const result = await runSql(project, body.sql, body.from, body.to)
      return Response.json(result, { status: 'error' in result ? 400 : 200 })
    }
  }
  return fail(404, 'not found')
}

const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}
