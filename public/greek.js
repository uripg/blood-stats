// The quiet Greek parts: a rule that folds into a key, and the mark.
import { ease, s, slopes, tween } from './dom.js'

const RINGS = 120
/** Outlines as [height from the top, radius]. Any one can flow into any other. */
const OUTLINES = {
  amphora: [[0, 0.33], [0.035, 0.35], [0.07, 0.24], [0.2, 0.2], [0.27, 0.32], [0.41, 0.84], [0.49, 0.9], [0.6, 0.8], [0.85, 0.27], [0.925, 0.17], [0.96, 0.33], [1, 0.36]],
  drop: [[0, 0], [0.12, 0.07], [0.3, 0.27], [0.5, 0.56], [0.68, 0.73], [0.82, 0.65], [0.9, 0.55], [0.94, 0.42], [0.98, 0.25], [0.995, 0.126], [1, 0]],
}

function radii(outline) {
  const xs = outline.map((p) => p[0])
  const ys = outline.map((p) => p[1])
  const m = slopes(xs, ys)
  return Array.from({ length: RINGS + 1 }, (_, n) => {
    const x = n / RINGS
    const i = Math.max(0, Math.min(xs.length - 2, xs.findLastIndex((v) => v <= x)))
    const w = xs[i + 1] - xs[i]
    const t = (x - xs[i]) / w
    return (2 * t ** 3 - 3 * t ** 2 + 1) * ys[i] + (t ** 3 - 2 * t ** 2 + t) * w * m[i] + (3 * t ** 2 - 2 * t ** 3) * ys[i + 1] + (t ** 3 - t ** 2) * w * m[i + 1]
  })
}
const FORMS = { amphora: radii(OUTLINES.amphora), drop: radii(OUTLINES.drop) }
/** The change runs down the form, like something poured. */
const blend = (from, to, t) => from.map((r, i) => {
  const k = ease(Math.min(1, Math.max(0, t * 1.6 - (i / RINGS) * 0.6)))
  return r + (to[i] - r) * k
})

const KEY = [[0, 4], [0, 0], [4, 0], [4, 2], [2, 2], [2, 4]]
const f = (n) => n.toFixed(1)

/** A strip of Greek key with a drop of blood running through it. For places that are still empty. */
export function frieze() {
  let d = 'M0 21'
  for (let u = 0; u < 9; u++) for (const [a, b] of KEY) d += `L${f((u + a / 6) * 28 + 4)} ${f(3 + b * 4.5)}`
  d += 'H260'
  return s('svg', { class: 'frieze', viewBox: '0 0 260 24', 'aria-hidden': 'true' }, s('path', { d }), s('path', { d, class: 'pulse', pathLength: 100 }))
}

/** A plain hairline. run() sends a ripple through it that folds it into a Greek key and lets it go again. */
export function rule() {
  const stops = [0, 0.5, 1].map((offset, i) => s('stop', { offset, class: i === 1 ? 'hot' : 'cold' }))
  const heat = s('linearGradient', { id: 'heat', gradientUnits: 'userSpaceOnUse', y1: 0, y2: 0, x1: -2, x2: -1 }, stops)
  const line = s('path', { d: 'M0 11.5H9999', stroke: 'url(#heat)' })
  const el = s('svg', { class: 'rule', 'aria-hidden': 'true' }, heat, line)
  let stop = () => {}
  el.run = () => {
    stop()
    const width = el.clientWidth
    const reach = 130
    stop = tween(2200, (t) => {
      if (t === 1) {
        heat.setAttribute('x1', -2)
        heat.setAttribute('x2', -1)
        return line.setAttribute('d', 'M0 11.5H9999')
      }
      const c = -reach * 2 + t * (width + reach * 4)
      heat.setAttribute('x1', c - reach * 1.6)
      heat.setAttribute('x2', c + reach * 1.6)
      let d = 'M0 11.5'
      for (let u = Math.max(0, Math.floor((c - reach * 2) / 15)); u * 15 < Math.min(width, c + reach * 2); u++) {
        for (const [a, b] of KEY) {
          const x = (u + a / 6) * 15
          d += `L${f(x)} ${f(11.5 - (4 - b) * 2.5 * Math.exp(-(((x - c) / reach) ** 4)))}`
        }
      }
      line.setAttribute('d', d + 'H9999')
    })
  }
  return el
}

/** The mark is a drop. When something happens it is an amphora for a moment. */
export function mark() {
  const shape = s('path')
  const el = s('svg', { class: 'mark', viewBox: '0 0 24 24', 'aria-hidden': 'true' }, shape)
  const draw = (form) => {
    const side = form.map((r, i) => [r * 10, 1 + (i / RINGS) * 22])
    shape.setAttribute('d', 'M' + [...side.map(([r, y]) => `${f(12 - r)} ${f(y)}`), ...side.reverse().map(([r, y]) => `${f(12 + r)} ${f(y)}`)].join('L') + 'Z')
  }
  let stop = () => {}
  el.run = () => {
    stop()
    stop = tween(2600, (t) => draw(t < 0.35 ? blend(FORMS.drop, FORMS.amphora, t / 0.35) : t < 0.62 ? FORMS.amphora : blend(FORMS.amphora, FORMS.drop, (t - 0.62) / 0.38)))
  }
  draw(FORMS.drop)
  return el
}
