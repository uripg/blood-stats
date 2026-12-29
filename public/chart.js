import { calm, ease, h, s, slopes, tween } from './dom.js'

const full = new Intl.NumberFormat('en', { maximumFractionDigits: 2 })
const whole = new Intl.NumberFormat('en', { maximumFractionDigits: 0 })
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
const short = (n) => (Math.abs(n) >= 10_000 ? compact : full).format(n)
const big = (n) => (Math.abs(n) >= 1_000_000 ? compact : Math.abs(n) >= 1000 ? whole : full).format(n)
const show = (v) => (v === null ? '–' : typeof v === 'number' ? full.format(v) : String(v))
const calendar = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const when = (v) => (/^\d{4}-\d\d-\d\d$/.test(v) ? calendar.format(new Date(v)) : String(v))

/**
 * Draws a result. The node carries a `state`: hand it to the next render of the same spot
 * and the new chart grows out of the old one.
 */
export function render(kind, data, width, old) {
  const { columns, rows } = data
  if (!rows.length) return h('p', { class: 'muted' }, 'Nothing in this date range.')
  if (kind === 'number') return figure(rows[0][0], old)
  if (kind === 'table') return table(data)
  if (kind === 'heatmap') {
    if (rows.some((r) => typeof r[2] === 'number')) return heatmap(rows, columns[2], old)
    return h('div', {}, h('p', { class: 'muted' }, 'A heatmap needs a row label, a column label and a number.'), table(data))
  }

  // First column is the axis, every numeric column after it is a series.
  const series = columns.map((name, i) => ({ name, i })).filter(({ i }) => i > 0 && rows.some((r) => typeof r[i] === 'number')).slice(0, 8)
  if (!series.length) return h('div', {}, h('p', { class: 'muted' }, 'A chart needs a label column followed by a number column.'), table(data))
  if (kind === 'line') return line(rows, series, width, old)
  return kind === 'funnel' ? funnel(rows, series[0], old) : bars(rows, series[0], old)
}

function figure(value, old) {
  if (typeof value !== 'number') return h('div', { class: 'figure' }, show(value))
  const el = h('div', { class: 'figure' }, big(value))
  const from = old?.value
  if (from != null && from !== value) {
    // Between two whole numbers there are only whole numbers.
    const step = Number.isInteger(value) ? Math.round : (n) => n
    tween(900, (t) => (el.textContent = big(t === 1 ? value : step(from + (value - from) * (1 - (1 - t) ** 4)))))
    el.classList.add('changed')
  }
  return Object.assign(el, { state: { value } })
}

function table({ columns, rows, truncated }) {
  return h('div', { class: 'scroll' },
    h('table', {},
      h('thead', {}, h('tr', {}, columns.map((c) => h('th', { scope: 'col' }, c)))),
      h('tbody', {}, rows.map((r) => h('tr', {}, r.map((v, i) => h('td', {}, i ? show(v) : v === null ? '–' : String(v)))))),
    ),
    truncated ? h('p', { class: 'muted' }, `Only the first ${full.format(rows.length)} rows are shown.`) : null,
  )
}

function bars(rows, { i }, old) {
  const max = Math.max(...rows.map((r) => r[i] ?? 0), 0) || 1
  const top = rows.slice(0, 20)
  const shares = top.map((r) => (Math.max(0, r[i] ?? 0) / max) * 100)
  const fills = shares.map((_, n) => {
    const el = h('span', { class: 'fill' })
    el.style.width = (old?.shares?.[n] ?? 0) + '%'
    el.style.transitionDelay = n * 35 + 'ms'
    return el
  })
  const settle = () => fills.forEach((el, n) => (el.style.width = shares[n] + '%'))
  if (calm()) settle()
  else requestAnimationFrame(() => requestAnimationFrame(settle))
  const el = h('div', {},
    h('ul', { class: 'bars' }, top.map((r, n) => h('li', {}, h('span', { class: 'name', title: show(r[0]) }, show(r[0])), h('span', { class: 'value' }, short(r[i] ?? 0)), h('span', { class: 'track' }, fills[n])))),
    rows.length > 20 ? h('p', { class: 'muted' }, `${rows.length - 20} more in the table.`) : null)
  return Object.assign(el, { state: { shares } })
}

/** Steps as one stream that narrows where people leave. */
function funnel(rows, { i }, old) {
  const W = 1000, H = 150
  const steps = rows.slice(0, 8).map((r) => Math.max(0, r[i] ?? 0))
  const max = Math.max(...steps) || 1
  const tall = steps.map((v) => v / max)
  const w = W / steps.length
  const body = s('path', { class: 'stream' })
  const edges = s('path', { class: 'bank' })
  const side = (hs, sign) => {
    const y = (v) => (H / 2 + sign * Math.max(1, (v * (H - 4)) / 2)).toFixed(1)
    // Each step holds its width for a while, then eases into the next.
    return hs.map((v, n) => {
      const [a, b] = [(n + 0.45) * w, (n + 1) * w]
      return `H${a}` + (n < hs.length - 1 ? `C${(a + b) / 2} ${y(v)} ${(a + b) / 2} ${y(hs[n + 1])} ${b} ${y(hs[n + 1])}` : `H${W}`)
    }).reduce((d, part) => d + part, `M0 ${y(hs[0])}`)
  }
  tween(900, (t) => {
    const hs = tall.map((v, n) => { const from = old?.tall?.[n] ?? 0; return from + (v - from) * ease(t) })
    const [up, down] = [side(hs, -1), side(hs, 1)]
    edges.setAttribute('d', up + down)
    body.setAttribute('d', `${up}V${H / 2}H0Z${down}V${H / 2}H0Z`)
  })
  const el = h('div', { class: 'funnel' },
    h('ol', {}, steps.map((v, n) => h('li', {}, h('span', { class: 'name' }, show(rows[n][0])), h('b', {}, short(v)),
      h('span', { class: 'muted' }, n ? `${steps[n - 1] ? Math.round((v / steps[n - 1]) * 100) : 0}% of previous` : 'Start')))),
    s('svg', { viewBox: `0 0 ${W} ${H}`, height: H, preserveAspectRatio: 'none', 'aria-hidden': 'true' }, body, edges))
  return Object.assign(el, { state: { tall } })
}

/** One square per row and column label. The more there is, the more blood. */
function heatmap(rows, what, old) {
  const unique = (n) => [...new Set(rows.map((r) => show(r[n])))]
  const ys = unique(0).slice(0, 40)
  const all = unique(1)
  const xs = (all.every((x) => x !== '' && Number.isFinite(Number(x))) ? all.sort((a, b) => a - b) : all).slice(0, 60)
  const values = new Map(rows.map((r) => [show(r[0]) + '\n' + show(r[1]), r[2]]))
  const max = Math.max(...rows.map((r) => r[2] ?? 0), 0) || 1
  const heat = {}
  const cells = ys.map((y, r) => xs.map((x, c) => {
    const id = y + '\n' + x
    const v = values.get(id) ?? 0
    heat[id] = v > 0 ? 8 + (v / max) * 92 : 0
    const el = h('i')
    el.style.setProperty('--v', (old?.heat?.[id] ?? 0) + '%')
    el.style.transitionDelay = (r + c) * 12 + 'ms'
    return Object.assign(el, { r, c, key: id })
  }))
  const settle = () => cells.flat().forEach((el) => el.style.setProperty('--v', heat[el.key] + '%'))
  if (calm()) settle()
  else requestAnimationFrame(() => requestAnimationFrame(settle))

  const tip = h('div', { class: 'tip', hidden: true })
  let on = null
  const leave = () => { on?.classList.remove('on'); tip.hidden = true }
  const point = (cell) => {
    leave()
    on = cell
    on.classList.add('on')
    tip.replaceChildren(h('div', { class: 'muted' }, `${when(ys[on.r])}, ${when(xs[on.c])}`), h('div', {}, h('span', {}, what), h('b', {}, show(values.get(on.key) ?? null))))
    tip.hidden = false
    const x = on.offsetLeft + on.offsetWidth + 10
    tip.style.translate = `${x + tip.offsetWidth > el.clientWidth ? on.offsetLeft - 10 - tip.offsetWidth : x}px ${on.offsetTop - 8}px`
  }
  const every = Math.ceil(xs.length / 12)
  const grid = h('div', {
    class: 'heat', tabindex: 0, role: 'img', 'aria-label': `${what}, ${ys.length} rows by ${xs.length} columns. Arrow keys read the values.`,
    onpointermove: (e) => (e.target.tagName === 'I' ? e.target !== on || tip.hidden ? point(e.target) : null : leave()),
    onpointerleave: leave,
    onfocus: () => grid.matches(':focus-visible') && point(on ?? cells[0][0]),
    onblur: leave,
    onkeydown: (e) => {
      const [dr, dc] = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[e.key] ?? []
      if (dr === undefined) return
      e.preventDefault()
      const from = on ?? cells[0][0]
      point(cells[Math.max(0, Math.min(ys.length - 1, from.r + dr))][Math.max(0, Math.min(xs.length - 1, from.c + dc))])
    },
  }, ys.map((y, r) => [h('span', { class: 'y' }, when(y)), cells[r]]), h('span'), xs.map((x, c) => h('span', { class: 'x' }, c % every ? '' : when(x))))
  grid.style.gridTemplateColumns = `max-content repeat(${xs.length}, minmax(0, 1fr))`
  const el = h('div', { class: 'chart' }, grid, tip)
  return Object.assign(el, { state: { heat } })
}

function ticks(max) {
  const raw = max / 3
  const mag = 10 ** Math.floor(Math.log10(raw))
  const step = ([1, 2, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => i * step)
}

function curve(xs, ys) {
  const m = slopes(xs, ys)
  return xs.map((x, i) => {
    if (!i) return `${x.toFixed(1)} ${ys[0].toFixed(1)}`
    const third = (x - xs[i - 1]) / 3
    return `C${[xs[i - 1] + third, ys[i - 1] + third * m[i - 1], x - third, ys[i] - third * m[i], x, ys[i]].map((n) => n.toFixed(1)).join(' ')}`
  }).join('')
}

/** Height of an older line at a relative position, so lines with different dates can still flow into each other. */
function sample({ at, up }, x) {
  const i = at.findIndex((v) => v >= x)
  if (i <= 0) return up[i === 0 ? 0 : up.length - 1]
  return up[i - 1] + ((up[i] - up[i - 1]) * (x - at[i - 1])) / (at[i] - at[i - 1] || 1)
}

let ids = 0
function line(rows, series, width, old) {
  const many = series.length > 1
  const named = many && width >= 620
  const H = 270, L = 0, T = 22, B = 30
  const R = named ? Math.min(130, Math.max(...series.map((c) => c.name.length)) * 7.5 + 24) : 6
  const values = rows.flatMap((r) => series.map(({ i }) => r[i] ?? 0))
  const low = Math.min(...values, 0)
  const marks = ticks(Math.max(...values, 0) || 1)
  const top = marks.at(-1)
  const y = (v) => T + (1 - (v - low) / (top - low)) * (H - T - B)

  // Dates sit at their real distance, so a day without events shows as a gap in time.
  const times = rows.map((r) => (/^\d{4}-\d\d-\d\d/.test(r[0]) ? Date.parse(r[0]) : NaN))
  const raw = times.every(Number.isFinite) ? times : rows.map((_, i) => i)
  const span = raw.at(-1) - raw[0]
  const at = raw.map((v) => (span ? (v - raw[0]) / span : 0.5))
  const xs = at.map((a) => L + a * (width - L - R))

  // The series in focus carries the blood, the others wait in grey. It starts with the highest peak, until someone picks another.
  const names = series.map((c) => c.name)
  const peaks = series.map(({ i }) => Math.max(...rows.map((r) => r[i] ?? 0)))
  let focus = names.indexOf(old?.picked)
  if (focus < 0) focus = peaks.indexOf(Math.max(...peaks))
  const pool = `area-${++ids}`
  const lines = series.map(({ i }, n) => ({
    to: rows.map((r) => y(r[i] ?? 0)),
    up: rows.map((r) => ((r[i] ?? 0) - low) / (top - low)),
    path: s('path', { class: 'line' }),
    area: s('path', { class: 'area', fill: `url(#${pool})` }),
    dot: s('circle', { class: 'dot', r: 4, visibility: 'hidden' }),
    end: s('circle', { class: 'end', r: 3 }),
    name: named ? s('text', { class: 'name', x: width - R + 16 }, series[n].name) : null,
    lead: named ? s('path', { class: 'lead' }) : null,
  }))
  const legend = many && !named ? h('div', { class: 'legend' }, series.map(({ name }, n) => h('button', { onclick: () => pick(n) }, name))) : null

  const light = (n) => {
    focus = n
    lines.forEach((l, k) => {
      for (const part of [l.path, l.area, l.dot, l.end, l.name, l.lead]) part?.classList.toggle('on', k === n)
      legend?.children[k].setAttribute('aria-pressed', String(k === n))
    })
    lines[n].path.parentNode?.append(lines[n].path) // on top
  }

  const pick = (n) => {
    el.state.picked = names[n]
    light(n)
  }

  const floor = y(Math.max(low, 0))
  const draw = (t) => {
    const k = ease(t)
    const ends = lines.map((l, n) => {
      const before = old?.lines?.[n]
      const ys = t === 1 ? l.to : l.to.map((v, i) => { const from = before ? T + (1 - sample(before, at[i])) * (H - T - B) : floor; return from + (v - from) * k })
      const d = curve(xs, ys)
      l.path.setAttribute('d', 'M' + d)
      l.area.setAttribute('d', `M${xs[0]} ${floor}L${d}L${xs.at(-1)} ${floor}Z`)
      l.end.setAttribute('cx', xs.at(-1))
      l.end.setAttribute('cy', ys.at(-1))
      return { l, y: ys.at(-1) }
    })
    if (!named) return
    // Names keep a line of text between them, and a thin lead ties each to its line.
    ends.sort((a, b) => a.y - b.y)
    let next = -Infinity
    const spots = ends.map((e) => (next = Math.max(e.y, next + 17)))
    const over = Math.max(0, spots.at(-1) - (H - B))
    ends.forEach(({ l, y: from }, n) => {
      const spot = Math.max(T, spots[n] - over)
      l.name.setAttribute('y', spot + 4)
      l.lead.setAttribute('d', `M${xs.at(-1) + 5} ${from}L${width - R + 12} ${spot}`)
    })
  }

  const cross = s('line', { class: 'cross', y1: T, y2: H - B, visibility: 'hidden' })
  const tip = h('div', { class: 'tip', hidden: true })
  let spot = rows.length - 1
  const point = (i) => {
    spot = Math.max(0, Math.min(rows.length - 1, i))
    cross.setAttribute('x1', xs[spot])
    cross.setAttribute('x2', xs[spot])
    cross.setAttribute('visibility', 'visible')
    lines.forEach((l, n) => {
      l.dot.setAttribute('visibility', rows[spot][series[n].i] == null ? 'hidden' : 'visible')
      l.dot.setAttribute('cx', xs[spot])
      l.dot.setAttribute('cy', l.to[spot])
    })
    tip.replaceChildren(h('div', { class: 'muted' }, when(rows[spot][0])), ...series.map(({ name, i }, n) => h('div', { class: n === focus ? 'on' : '' }, h('span', {}, name), h('b', {}, show(rows[spot][i])))))
    tip.hidden = false
    const left = xs[spot] + 14
    tip.style.translate = (left + tip.offsetWidth > width ? xs[spot] - 14 - tip.offsetWidth : left) + 'px 0'
  }
  const leave = () => {
    tip.hidden = true
    for (const p of [cross, ...lines.map((l) => l.dot)]) p.setAttribute('visibility', 'hidden')
  }

  // As many dates as fit, always with the first and the last.
  const count = Math.min(rows.length, Math.max(2, Math.floor((width - R) / 120)))
  const dates = [...new Set(Array.from({ length: count }, (_, n) => Math.round((n / Math.max(1, count - 1)) * (rows.length - 1))))]

  const svg = s('svg', {
    viewBox: `0 0 ${width} ${H}`, height: H, tabindex: 0, role: 'img',
    'aria-label': `${series.map((c) => c.name).join(', ')} from ${rows[0][0]} to ${rows.at(-1)[0]}. Left and right arrows read the values, up and down change the series.`,
    onpointermove: (e) => {
      const box = svg.getBoundingClientRect()
      const [px, py] = [e.clientX - box.left, e.clientY - box.top]
      const i = xs.reduce((best, x, k) => (Math.abs(x - px) < Math.abs(xs[best] - px) ? k : best), 0)
      const near = lines.reduce((best, l, k) => (Math.abs(l.to[i] - py) < Math.abs(lines[best].to[i] - py) ? k : best), focus)
      if (near !== focus) pick(near)
      point(i)
    },
    onpointerleave: leave,
    onfocus: () => svg.matches(':focus-visible') && point(spot),
    onblur: leave,
    onkeydown: (e) => {
      const across = { ArrowLeft: -1, ArrowRight: 1 }[e.key]
      const down = { ArrowUp: -1, ArrowDown: 1 }[e.key]
      if (!across && !down) return
      e.preventDefault()
      if (down) pick((focus + down + series.length) % series.length)
      point(spot + (across ?? 0))
    },
  },
    s('linearGradient', { id: pool, x1: 0, y1: 0, x2: 0, y2: 1 }, s('stop', { offset: 0, class: 'area-top' }), s('stop', { offset: 1, class: 'area-end' })),
    marks.map((m) => [s('line', { class: 'grid', x1: 0, x2: width - R, y1: y(m), y2: y(m) }), m ? s('text', { x: 0, y: y(m) - 6 }, short(m)) : null]),
    dates.map((k) => s('text', { x: xs[k], y: H - 8, 'text-anchor': rows.length === 1 ? 'middle' : k === 0 ? 'start' : k === rows.length - 1 ? 'end' : 'middle' }, when(rows[k][0]))),
    lines.map((l) => l.area), cross, lines.map((l) => [l.lead, l.name]),
    s('g', {}, lines.map((l) => l.path)),
    lines.map((l) => [l.end, l.dot]))

  const el = h('div', {}, legend, h('div', { class: 'chart' }, svg, tip))
  el.state = { picked: old?.picked, lines: lines.map((l) => ({ at, up: l.up })) }
  light(focus)
  tween(900, draw)
  return el
}
