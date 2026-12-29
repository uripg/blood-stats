export interface StatsOptions {
  /** Your own blood-stats server, e.g. https://stats.example.com. There is no default. */
  url: string
  /** The project's public, write-only key. */
  key: string
}

type EventMap = Record<string, object>

export interface Stats<E extends EventMap = Record<string, Record<string, unknown>>> {
  /** Queues an event. Returns at once and never throws. On a server, pass `user` per call. */
  track<N extends keyof E & string>(event: N, props?: E[N], user?: string): void
  /** Ties this browser or app to a user, and records the anonymous ID it had before. */
  identify(user: string): void
  /** Forgets the user, e.g. on logout. */
  reset(): void
  /** Sends what is queued. Never rejects. Await it before a serverless function returns. */
  flush(): Promise<void>
}

const MAX_QUEUE = 1000
const FLUSH_AT = 50
const FLUSH_MS = 1000
// Browsers cap keepalive bodies at 64 KB; a UTF-16 unit is at most 3 bytes in UTF-8.
const MAX_CHARS = 20_000

export function createStats<E extends EventMap = Record<string, Record<string, unknown>>>(options: StatsOptions): Stats<E> {
  let endpoint = ''
  let queue: string[] = []
  let timer: unknown
  let fails = 0
  let inflight: Promise<unknown> = Promise.resolve()
  let user: string | undefined
  let session: string | undefined

  /** Every public method runs in here: analytics must never take the app down. */
  const safe = (fn: () => void) => {
    try {
      fn()
    } catch {}
  }

  const uuid = () => globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2) + Date.now().toString(36)

  const remembered = (store: 'localStorage' | 'sessionStorage', name: string, value?: string) => {
    let id = value
    safe(() => (id ??= globalThis[store].getItem(name) ?? undefined))
    id ??= uuid()
    safe(() => globalThis[store].setItem(name, id!))
    return id
  }

  /** Resolves to whether the batch is done with: stored, or refused in a way a retry cannot fix. */
  const send = async (batch: string[]) => {
    try {
      const body = `[${batch.join(',')}]`
      // A string body goes out as text/plain, which spares browsers the CORS preflight.
      const res = await fetch(endpoint, {
        method: 'POST',
        body,
        keepalive: body.length <= MAX_CHARS + FLUSH_AT,
        credentials: 'omit',
        signal: AbortSignal.timeout?.(10_000),
      })
      return res.status < 500 && res.status !== 429
    } catch {
      return false
    }
  }

  const deliver = async (batches: string[][]) => {
    const done = await Promise.all(batches.map(send))
    const failed = batches.filter((_, i) => !done[i]).flat()
    fails = failed.length ? fails + 1 : 0
    if (!failed.length) return
    queue = [...failed, ...queue].slice(-MAX_QUEUE)
    schedule()
  }

  const schedule = () => {
    if (timer !== undefined) return
    timer = setTimeout(() => void flush(), Math.min(60_000, FLUSH_MS * 2 ** fails))
    // Never keep a Node process alive for analytics.
    safe(() => (timer as { unref?: () => void }).unref?.())
  }

  const flush = async () => {
    safe(() => {
      clearTimeout(timer as number)
      timer = undefined
      const batches: string[][] = []
      let size = Infinity
      for (const event of queue) {
        if (size + event.length > MAX_CHARS || batches[batches.length - 1].length >= FLUSH_AT) {
          batches.push([])
          size = 0
        }
        batches[batches.length - 1].push(event)
        size += event.length
      }
      queue = []
      if (batches.length) inflight = Promise.all([inflight, deliver(batches)])
    })
    await inflight
  }

  const track = (event: string, props?: object, as?: string) =>
    safe(() => {
      if (!endpoint) return
      const base = { event: String(event), ts: Date.now(), user: as ?? user, session }
      let page = {}
      safe(() => {
        if (typeof document !== 'undefined') page = { $path: location.pathname, $referrer: document.referrer || undefined }
      })
      let line = JSON.stringify(base)
      // Serialized now, so later mutation cannot change it. Cycles, BigInt or throwing getters cost only the props.
      safe(() => (line = JSON.stringify({ ...base, props: { ...page, ...props } })))
      queue.push(line)
      if (queue.length > MAX_QUEUE) queue.shift()
      if (queue.length >= FLUSH_AT && !fails) void flush()
      else schedule()
    })

  safe(() => {
    if (!options?.key || !/^https?:\/\//.test(options.url)) {
      console.warn('[blood-stats] disabled: createStats needs { url: "https://your-server", key }')
      return
    }
    endpoint = `${options.url.replace(/\/+$/, '')}/i/${encodeURIComponent(options.key)}`
    // On a server one process serves many people, so an ID made up here would be wrong.
    if (typeof window === 'undefined') return
    user = remembered('localStorage', 'blood-stats-user')
    session = remembered('sessionStorage', 'blood-stats-session')
    // React Native has a window without these.
    if (typeof document === 'undefined') return
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') void flush()
    })
    globalThis.addEventListener('pagehide', () => void flush())
  })

  return {
    track: track as Stats<E>['track'],
    identify: (id) =>
      safe(() => {
        if (!id || id === user) return
        const previous = user
        user = typeof window === 'undefined' ? String(id) : remembered('localStorage', 'blood-stats-user', String(id))
        track('$identify', { previous })
      }),
    reset: () =>
      safe(() => {
        user = typeof window === 'undefined' ? undefined : remembered('localStorage', 'blood-stats-user', uuid())
      }),
    flush,
  }
}
