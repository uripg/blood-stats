// Event names and props are written by strangers: everything goes in as text, never as HTML.
export const h = (tag, props = {}, ...kids) => fill(document.createElement(tag), props, kids)
export const s = (tag, props = {}, ...kids) => fill(document.createElementNS('http://www.w3.org/2000/svg', tag), props, kids)
function fill(el, props, kids) {
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (v === true) el.setAttribute(k, '')
    else if (v !== false && v != null) el.setAttribute(k, v)
  }
  el.append(...kids.flat(Infinity).filter((k) => k != null))
  return el
}

const still = matchMedia('(prefers-reduced-motion: reduce)')
/** A hidden tab gets no animation frames, so there everything jumps to its end state. */
export const calm = () => still.matches || document.hidden
export const ease = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2)

/** Calls draw(0..1) over ms and always ends on draw(1). Returns a function that stops it. */
export function tween(ms, draw) {
  if (calm()) return draw(1), () => {}
  const start = performance.now()
  let id
  const step = (now) => {
    const t = Math.min(1, Math.max(0, (now - start) / ms))
    draw(t)
    if (t < 1) id = requestAnimationFrame(step)
  }
  draw(0)
  id = requestAnimationFrame(step)
  return () => cancelAnimationFrame(id)
}

/** Slopes of a monotone cubic: smooth, but it never swings past the data. */
export function slopes(xs, ys) {
  const d = xs.slice(1).map((x, i) => (ys[i + 1] - ys[i]) / (x - xs[i] || 1))
  return xs.map((_, i) => {
    if (i === 0) return d[0] ?? 0
    if (i === xs.length - 1) return d[i - 1]
    const [a, b] = [d[i - 1], d[i]]
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b)
  })
}
