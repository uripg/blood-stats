import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { createStats } from '../src/index.ts'

const realFetch = globalThis.fetch
afterEach(() => void (globalThis.fetch = realFetch))

function server(reply: () => Response | Promise<Response>) {
  const calls: { url: string; events: any[] }[] = []
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, events: JSON.parse(init.body as string) })
    return reply()
  }) as typeof fetch
  return calls
}
const ok = () => new Response(null, { status: 202 })
const options = { url: 'https://stats.test/', key: 'k1' }

test('batches events to the configured server', async () => {
  const calls = server(ok)
  const stats = createStats(options)
  stats.track('signup', { plan: 'pro' }, 'u1')
  stats.track('pay')
  await stats.flush()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://stats.test/i/k1')
  assert.deepEqual(calls[0].events.map((e) => [e.event, e.user, e.props]), [
    ['signup', 'u1', { plan: 'pro' }],
    ['pay', undefined, {}],
  ])
})

test('missing url or key disables it without throwing', async () => {
  const calls = server(ok)
  const warn = console.warn
  console.warn = () => {}
  for (const bad of [undefined, {}, { key: 'k' }, { url: 'https://x.test' }, { url: 5, key: 'k' }]) {
    const stats = createStats(bad as any)
    stats.track('x')
    stats.identify('u')
    stats.reset()
    await stats.flush()
  }
  console.warn = warn
  assert.equal(calls.length, 0)
})

test('hostile input never throws and keeps the event', async () => {
  const calls = server(ok)
  const stats = createStats(options)
  const cycle: any = {}
  cycle.self = cycle
  const values = [cycle, { n: 1n }, { get x() { throw new Error('boom') } }, null, 'text', 5]
  for (const v of values) stats.track('odd', v as any)
  stats.track({ toString() { throw new Error('boom') } } as any)
  await stats.flush()
  assert.equal(calls[0].events.length, values.length)
})

test('a dead server never rejects, and events go out once it is back', async () => {
  let calls = server(() => Promise.reject(new Error('offline')))
  const stats = createStats(options)
  stats.track('a')
  await stats.flush()
  assert.equal(calls.length, 1)
  calls = server(() => new Response(null, { status: 503 }))
  await stats.flush()
  calls = server(ok)
  await stats.flush()
  assert.deepEqual(calls.map((c) => c.events.map((e) => e.event)), [['a']])
  await stats.flush()
  assert.equal(calls.length, 1)
})

test('one failed flush of many batches backs off one step', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const stats = createStats(options)
  for (let i = 0; i < 49; i++) stats.track('big', { text: 'x'.repeat(15_000) })
  server(() => Promise.reject(new Error('offline')))
  await stats.flush()
  const calls = server(ok)
  t.mock.timers.tick(2000)
  await stats.flush()
  assert.equal(calls.length, 49)
  assert.ok(calls.every((c) => c.events.length === 1))
})

test('the queue is bounded while the server is down', async () => {
  server(() => Promise.reject(new Error('offline')))
  const stats = createStats(options)
  for (let i = 0; i < 3000; i++) stats.track('e' + i)
  await stats.flush()
  const calls = server(ok)
  await stats.flush()
  const sent = calls.flatMap((c) => c.events)
  assert.equal(sent.length, 1000)
  assert.ok(calls.every((c) => c.events.length <= 50))
})
