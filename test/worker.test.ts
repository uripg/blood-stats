import { env, exports } from 'cloudflare:workers'
import { afterEach, expect, test, vi } from 'vitest'
import { createStats } from 'blood-stats'

const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request('https://stats.test' + path, init))
const admin = (path: string, method = 'GET', body?: unknown) =>
  call('/api/' + path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { authorization: 'Bearer test-admin-token' } })
const newProject = async () => ((await (await admin('projects', 'POST', { name: 'app' })).json()) as { key: string }).key
const send = (key: string, body: string) => call('/i/' + key, { method: 'POST', body })
const query = async (key: string, sql: string) => (await (await admin(`projects/${key}/query`, 'POST', { sql })).json()) as any
const rows = async (key: string, sql: string) => (await query(key, sql)).rows
/** Ingest answers before it stores, so tests wait for the rows. */
const stored = (key: string, n: number) => vi.waitFor(async () => expect(await rows(key, 'SELECT count(*) FROM events')).toEqual([[n]]))

afterEach(() => vi.unstubAllGlobals())

test('SDK to SQL, end to end', async () => {
  const key = await newProject()
  vi.stubGlobal('fetch', (url: string, init: RequestInit) => exports.default.fetch(new Request(url, init)))
  const stats = createStats<{ signup: { plan: string }; pay: { eur: number } }>({ url: 'https://stats.test', key })
  stats.track('signup', { plan: 'pro' }, 'u1')
  stats.track('signup', { plan: 'free' }, 'u2')
  stats.track('pay', { eur: 9 }, 'u1')
  await stats.flush()
  await stored(key, 3)
  expect(await rows(key, "SELECT user, props->>'plan' FROM events WHERE event = 'signup' ORDER BY id")).toEqual([['u1', 'pro'], ['u2', 'free']])
})

test('stores whatever is thrown at it', async () => {
  const key = await newProject()
  const deep = '['.repeat(1500) + ']'.repeat(1500)
  const bodies = ['not json', '"clicked"', '5', 'null', '{}', '{"name":"x","a":1}', '{"event":"y","name":"n","props":[1]}', '[1,"two",{"event":"z","ts":-5}]', `{"event":"deep","v":${deep}}`]
  for (const b of bodies) expect((await send(key, b)).status).toBe(202)
  await stored(key, 11)
  expect((await query(key, 'SELECT count(*) FROM events WHERE json_valid(props) AND ts > 0')).rows).toEqual([[11]])
  expect(await rows(key, "SELECT props FROM events WHERE event = 'x'")).toEqual([[expect.stringContaining('"a":1')]])
  expect(await rows(key, "SELECT props->>'name' FROM events WHERE event = 'y'")).toEqual([['n']])
})

test('the public key only writes', async () => {
  const key = await newProject()
  const asKey = (path: string, method = 'GET') => call(path, { method, headers: { authorization: 'Bearer ' + key }, body: method === 'GET' ? undefined : '{"sql":"SELECT 1"}' })
  expect((await asKey(`/api/projects/${key}/query`, 'POST')).status).toBe(401)
  expect((await asKey('/api/projects')).status).toBe(401)
  expect((await call('/i/' + key)).status).toBe(405)
  expect((await send('nope', '{}')).status).toBe(401)
  expect((await send('0'.repeat(64), '{}')).status).toBe(401)
})

test('a minted id without a project stores nothing', async () => {
  const id = env.PROJECTS.newUniqueId()
  await env.PROJECTS.get(id).ingest([{ t: 1, e: 'x', u: null, s: null, p: '{}' }])
  expect(await env.PROJECTS.get(id).config()).toBeNull()
})

test('login sets a cookie that works, a wrong token does not', async () => {
  const login = (token: string) => call('/api/login', { method: 'POST', body: JSON.stringify({ token }) })
  expect((await login('wrong')).status).toBe(401)
  const cookie = (await login('test-admin-token')).headers.get('set-cookie')!
  expect(cookie).toMatch(/HttpOnly; SameSite=Strict.*Secure/)
  expect((await call('/api/projects', { headers: { cookie: cookie.split(';')[0]! } })).status).toBe(200)
})

test('queries cannot change data', async () => {
  const key = await newProject()
  await send(key, '"a"')
  await stored(key, 1)
  for (const sql of ['DELETE FROM events', 'DROP TABLE events', 'SELECT 1; DELETE FROM events', "WITH x AS (SELECT 1) UPDATE events SET event = 'b'", 'COMMIT; DELETE FROM events', 'nonsense']) {
    await query(key, sql)
    expect(await rows(key, 'SELECT event FROM events')).toEqual([['a']])
  }
  expect((await query(key, 'DELETE FROM events')).error).toBeTruthy()
  expect(await query(key, 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n) SELECT i FROM n')).toMatchObject({ truncated: true })
})

test('transformers rewrite, enrich and drop; a broken one is refused', async () => {
  const key = await newProject()
  const put = (t: unknown) => admin(`projects/${key}/transformers`, 'PUT', t)
  expect((await put([{ when: '', target: 'props.x', expr: 'no_such_fn(1)' }])).status).toBe(400)
  expect((await put([{ when: '', target: 'ts', expr: '1' }])).status).toBe(400)
  const enrich = Array.from({ length: 12 }, (_, i) => ({ when: '', target: 'props.n' + i, expr: `${i} -- comment` }))
  expect((await put([
    { when: "event = 'noise'", target: 'drop', expr: '' },
    { when: "event = 'sign_up'", target: 'event', expr: "'signup'" },
    { when: "event = 'signup'", target: 'props.tier', expr: "iif(props->>'plan' = 'pro', 'paid', 'free')" },
    ...enrich,
  ])).status).toBe(200)
  await send(key, '["noise",{"event":"sign_up","plan":"pro"},"other"]')
  await stored(key, 2)
  expect(await rows(key, "SELECT event, props->>'tier', props->>'n11' FROM events ORDER BY id")).toEqual([['signup', 'paid', 11], ['other', null, 11]])
})

test('a transformer that fails on real data does not lose events', async () => {
  const key = await newProject()
  expect((await admin(`projects/${key}/transformers`, 'PUT', [{ when: '', target: 'props.x', expr: "json(coalesce(props->>'j', '1'))" }])).status).toBe(200)
  await send(key, '{"event":"a","j":"{broken"}')
  await stored(key, 1)
})

test('every starter panel runs, and dashboards save', async () => {
  const key = await newProject()
  await send(key, '["a","b"]')
  await stored(key, 2)
  const { dashboards } = (await (await admin('projects/' + key)).json()) as any
  for (const p of dashboards[0].panels) expect(await query(key, p.sql)).toHaveProperty('rows')
  expect((await admin(`projects/${key}/dashboards`, 'PUT', [{ name: 'D', panels: [] }])).status).toBe(200)
  expect((await admin(`projects/${key}/dashboards`, 'PUT', [{ name: 'D' }])).status).toBe(400)
  expect(await (await admin('projects/' + key)).json()).toMatchObject({ dashboards: [{ name: 'D', panels: [] }] })
})

test('events are deleted only when the count is confirmed', async () => {
  const key = await newProject()
  await send(key, '[{"event":"a","fake":true},{"event":"b"},{"event":"c"}]')
  await stored(key, 3)
  const remove = async (body: unknown) => (await admin(`projects/${key}/events`, 'DELETE', body)).json()
  const left = async () => (await query(key, 'SELECT count(*) FROM events')).rows[0][0]

  expect(await remove({ where: "props->>'fake'" })).toEqual({ matched: 1, deleted: 0 })
  expect(await remove({ where: '1', expected: 1 })).toEqual({ matched: 3, deleted: 0 })
  expect(await remove({ where: ' ' })).toHaveProperty('error')
  expect(await remove({ where: 'nope', expected: 1 })).toHaveProperty('error')
  expect(await remove({ where: "event = 'a'); DELETE FROM events WHERE (1", expected: 1 })).not.toMatchObject({ deleted: 3 })
  expect(await left()).toBe(3)
  expect(await remove({ where: "props->>'fake'", expected: 1 })).toEqual({ matched: 1, deleted: 1 })
  expect(await left()).toBe(2)
})

test('a deleted project is gone and its key stores nothing', async () => {
  const key = await newProject()
  expect((await admin('projects/' + key, 'DELETE')).status).toBe(200)
  expect((await send(key, '"late"')).status).toBe(202)
  expect((await admin('projects/' + key)).status).toBe(404)
})

test('an MCP client signs in with the admin token and runs everything', async () => {
  const json = { 'content-type': 'application/json' }
  expect((await call('/mcp', { method: 'POST', body: '{}', headers: json })).status).toBe(401)

  const redirect_uri = 'https://claude.ai/api/mcp/auth_callback'
  const registered = await call('/oauth/register', { method: 'POST', headers: json, body: JSON.stringify({ client_name: '<b>Claude', redirect_uris: [redirect_uri], token_endpoint_auth_method: 'none' }) })
  const { client_id } = (await registered.json()) as { client_id: string }
  const verifier = 'v'.repeat(50)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
  const code_challenge = btoa(String.fromCharCode(...digest)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
  const authorize = '/authorize?' + new URLSearchParams({ response_type: 'code', client_id, redirect_uri, code_challenge, code_challenge_method: 'S256', state: 's', resource: 'https://stats.test/mcp' })

  const submit = async (token: string) => {
    const shown = await call(authorize)
    const html = await shown.text()
    expect(html).toContain('&#60;b&#62;Claude')
    return call(authorize, {
      method: 'POST',
      redirect: 'manual',
      headers: { cookie: shown.headers.get('set-cookie')!.split(';')[0]!, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ handle: html.match(/name="handle" value="([^"]+)"/)![1]!, token, decision: 'allow' }).toString(),
    })
  }
  expect((await submit('wrong')).status).toBe(401)
  const back = new URL((await submit('test-admin-token')).headers.get('location')!)
  expect(back.origin + back.pathname).toBe(redirect_uri)

  const exchanged = await call('/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: back.searchParams.get('code')!, client_id, redirect_uri, code_verifier: verifier }).toString(),
  })
  const { access_token } = (await exchanged.json()) as { access_token: string }

  const rpc = async (method: string, params: unknown) => {
    const res = await call('/mcp', { method: 'POST', headers: { ...json, accept: 'application/json, text/event-stream', authorization: 'Bearer ' + access_token }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
    const text = await res.text()
    return JSON.parse(text.match(/^data: (.*)$/m)?.[1] ?? text).result
  }
  const tool = async (name: string, args: unknown) => {
    const { content, isError } = await rpc('tools/call', { name, arguments: args })
    return isError ? { error: content[0].text } : JSON.parse(content[0].text)
  }
  expect((await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })).instructions).toContain('events(id, ts')
  expect((await rpc('tools/list', {})).tools).toHaveLength(9)

  const watcher = await newProject()
  env.STATS_KEY = watcher
  const { key: project } = await tool('create_project', { name: 'From Claude' })
  await tool('query', { project, sql: 'SELECT nope' })
  await vi.waitFor(async () => expect(await rows(watcher, "SELECT event, user, props->>'tool', props->>'ok', props->>'via' FROM events ORDER BY event, id")).toEqual([
    ['agent_tool_used', null, 'create_project', 1, null],
    ['agent_tool_used', project, 'query', 0, null],
    ['project_created', project, null, null, 'agent'],
    ['query_failed', project, null, null, 'agent'],
  ]))
  delete env.STATS_KEY
  await send(project, '["a","a","b"]')
  await stored(project, 3)
  expect((await tool('query', { project, sql: 'SELECT count(*) FROM events WHERE ts BETWEEN {from} AND {to}' })).rows).toEqual([[3]])

  expect(await tool('delete_events', { project, where: "event = 'b'" })).toEqual({ matched: 1, deleted: 0 })
  expect(await tool('delete_events', { project, where: "event = 'b'", expected: 1 })).toEqual({ matched: 1, deleted: 1 })
  await send(project, '"b"')
  await stored(project, 3)

  const panels = [{ title: 'Steps', chart: 'funnel', sql: 'SELECT event, count(*) FROM events GROUP BY 1' }]
  expect(await tool('save_dashboard', { project, name: 'New', panels })).toEqual({ url: `https://stats.test/#${project}/1`, panels: [{ title: 'Steps', rows: 2 }] })
  expect((await tool('save_dashboard', { project, name: 'New', panels: [{ ...panels[0], sql: 'SELECT nope' }] })).error).toContain('no such column')
  await tool('save_dashboard', { project, name: 'New', panels, rename_to: 'Renamed' })
  await tool('delete_dashboard', { project, name: 'Overview' })
  expect((await tool('set_transformers', { project, transformers: [{ when: '', target: 'drop', expr: '' }] })).saved).toBe(1)
  expect(await tool('get_project', { project })).toMatchObject({ dashboards: [{ name: 'Renamed', panels }], transformers: [{ target: 'drop' }] })

  expect((await tool('delete_project', { project, name: 'Other' })).error).toContain('From Claude')
  expect(await tool('delete_project', { project, name: 'From Claude' })).toEqual({ deleted: 'From Claude' })
  expect((await tool('list_projects', {})).some((p: { key: string }) => p.key === project)).toBe(false)
  expect((await tool('get_project', { project })).error).toContain('unknown project')
})

test('the server tracks itself in one of its own projects, and never that project', async () => {
  const stats = await newProject()
  const rowsOf = (event: string) => query(stats, `SELECT user, props FROM events WHERE event = '${event}'`).then((r) => r.rows.map(([user, props]: [string, string]) => ({ user, ...JSON.parse(props) })))
  const seen = (event: string, key: string) => admin(`projects/${key}/seen`, 'POST', { event, range: 7 })

  await seen('dashboard_viewed', stats)
  expect((await query(stats, 'SELECT count(*) FROM events')).rows).toEqual([[0]]) // off without STATS_KEY
  env.STATS_KEY = stats
  try {
    const key = await newProject()
    await seen('dashboard_viewed', key)
    await seen('anything_else', key)
    await seen('dashboard_viewed', stats)
    for (let i = 0; i < 3; i++) await query(key, 'SELECT nope')
    await send(key, '{"event":"a","fake":true}')
    await stored(key, 1)
    await send(key, '"real"')
    await send(key, '"more"')
    await stored(key, 3)
    await send(stats, '"to itself"')
    await vi.waitFor(async () => expect(await rowsOf('first_event_received')).toEqual([{ user: key, project: 'app', minutes: 0 }]))

    expect(await rowsOf('project_created')).toEqual([{ user: key, project: 'app', via: 'api' }])
    expect(await rowsOf('dashboard_viewed')).toEqual([{ user: key, project: 'app', range: 7 }])
    expect(await rowsOf('query_failed')).toEqual([{ user: key, project: 'app', via: 'api' }])
    expect((await query(stats, 'SELECT DISTINCT event FROM events ORDER BY 1')).rows.flat()).toEqual(['dashboard_viewed', 'first_event_received', 'project_created', 'query_failed', 'to itself'])
  } finally {
    delete env.STATS_KEY
  }
})
