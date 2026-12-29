import { calm, h } from './dom.js'
import { render } from './chart.js'
import { frieze, mark, rule } from './greek.js'

const DAY = 86_400_000
const RANGES = { 1: '24h', 7: '7d', 30: '30d', 90: '90d', 3650: 'All' }
const CHARTS = {
  bar: 'A label, then a number.',
  line: 'A date, then one number column per line.',
  number: 'One number.',
  funnel: 'A step, then a number. One row per step, in order.',
  heatmap: 'A row label, a column label, then a number. One row per cell.',
  table: 'Any columns.',
}
const LIVE_MS = 10_000
const state = { projects: [], key: '', config: null, tab: 0, days: 30, live: true }
// These live through every redraw, so they can keep moving.
const [logo, line] = [mark(), rule()]
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

async function api(path, method = 'GET', body) {
  const res = await fetch('/api/' + path, { method, body: body && JSON.stringify(body) })
  const data = await res.json().catch(() => ({ error: `Server error ${res.status}` }))
  if (res.status === 401 && path !== 'login') login()
  if (!res.ok) throw new Error(data.error)
  return data
}
const project = (path, method, body) => api(`projects/${state.key}${path}`, method, body)
const query = (sql) => project('/query', 'POST', { sql, from: Date.now() - state.days * DAY, to: Date.now() })
/** Tells the server what only the browser knows. Nobody waits for it, and it does nothing unless the server tracks itself. */
const seen = (event) => project('/seen', 'POST', { event, range: state.days }).catch(() => {})
const dashboard = () => state.config?.dashboards[state.tab]

/** Lets the browser morph between two states of the page. Only elements with a view-transition-name take part. */
async function morph(change, kind = '') {
  if (!document.startViewTransition || calm()) return change()
  document.documentElement.dataset.morph = kind
  const t = document.startViewTransition(change)
  t.finished.finally(() => delete document.documentElement.dataset.morph)
  await t.updateCallbackDone
}

/** A form whose failure shows up inside it. */
function form(props, submit, ...kids) {
  const error = h('p', { class: 'error', role: 'alert', hidden: true })
  const el = h('form', { ...props, onsubmit: async (e) => {
    e.preventDefault()
    error.hidden = true
    try {
      await submit(Object.fromEntries(new FormData(el)))
    } catch (err) {
      error.textContent = err.message
      error.hidden = false
    }
  } }, ...kids, error)
  return el
}

function login() {
  if (document.querySelector('.gate')) return
  state.config = null
  const token = h('input', { name: 'token', type: 'password', required: true, autocomplete: 'current-password', autofocus: true })
  document.body.replaceChildren(h('main', { class: 'gate' }, logo, form({}, async (values) => {
    await api('login', 'POST', values)
    await start()
  }, h('label', {}, 'Admin token', token), h('button', { class: 'primary' }, 'Sign in'))))
  logo.run()
  token.focus()
}

async function start() {
  state.projects = await api('projects')
  await open(location.hash.slice(1))
}

/** The address keeps the project, dashboard and range, so a reload or a shared link lands in the same place. */
const remember = () => history.replaceState(null, '', `#${state.key}/${state.tab}/${state.days}`)

async function open(hash) {
  const [key, tab, days] = hash.split('/')
  const found = state.projects.find((p) => p.key === key) ?? state.projects[0]
  state.key = found?.key ?? ''
  state.config = found ? await project('') : null
  state.tab = state.config?.dashboards[tab] ? Number(tab) : 0
  if (RANGES[days]) state.days = Number(days)
  if (dashboard()) seen('dashboard_viewed')
  await draw()
}

async function draw() {
  const current = state.projects.find((p) => p.key === state.key)
  document.title = current ? `${current.name} · blood-stats` : 'blood-stats'
  if (current) remember()
  const results = load()
  const nothing = current ? missing(results) : null
  await Promise.race([nothing, sleep(400)])
  await morph(async () => {
    document.body.replaceChildren(top(current), line, current ? board() : welcome())
    document.querySelectorAll('.slide').forEach(slide)
    if (current) await mount(results, nothing)
  }, 'open')
  celebrate()
}

function celebrate() {
  line.run()
  logo.run()
}

function top(current) {
  const live = h('button', { class: 'live', 'aria-pressed': String(state.live), title: 'Refresh every 10 seconds', onclick: () => {
    state.live = !state.live
    live.setAttribute('aria-pressed', String(state.live))
    tick()
  } }, 'Live')
  return h('header', { class: 'top' }, logo, current ? switcher(current) : h('h1', {}, 'blood-stats'),
    current ? h('div', { class: 'actions' }, live,
      h('button', { onclick: editTransformers }, 'Transformers', state.config.transformers.length ? h('span', { class: 'count' }, state.config.transformers.length) : null),
      h('button', { onclick: connect }, 'Connect')) : null)
}

function switcher(current) {
  const menu = h('div', { id: 'projects', popover: true, class: 'menu' },
    state.projects.map((p) => h('button', { 'aria-current': String(p.key === state.key), onclick: () => { menu.hidePopover(); open(p.key) } }, p.name)),
    h('hr'), h('button', { onclick: () => { menu.hidePopover(); newProject() } }, 'New project'))
  return h('h1', {}, h('button', { class: 'switch', popovertarget: 'projects', 'aria-label': `Project ${current.name}. Change project` }, current.name), menu)
}

/** What a place says while there is nothing in it, and the way out. */
const empty = (title, text, ...actions) => h('div', { class: 'empty' }, frieze(), h('h2', {}, title), h('p', { class: 'muted' }, text), h('div', { class: 'row' }, actions))
const agentButton = () => h('button', { onclick: connect }, 'Use a coding agent')

const welcome = () => h('main', { class: 'gate' }, empty('Create your first project', 'One project for each app. It gives you a key to put in the app, and a first dashboard.', h('button', { class: 'primary', onclick: newProject }, 'New project')))

/** Moves the marker of a tab row under the current button. */
function slide(row) {
  const on = row.querySelector('[aria-current=true], [aria-pressed=true]')
  if (!on) return
  row.style.setProperty('--x', on.offsetLeft + 'px')
  row.style.setProperty('--w', on.offsetWidth + 'px')
}
function choose(row, attribute, button) {
  for (const b of row.querySelectorAll(`[${attribute}]`)) b.setAttribute(attribute, String(b === button))
  slide(row)
}

function board() {
  const tabs = h('div', { class: 'tabs', role: 'group', 'aria-label': 'Dashboards' },
    state.config.dashboards.map((d, i) => h('button', { 'aria-current': String(i === state.tab), onclick: (e) => {
      if (i === state.tab) return
      state.tab = i
      choose(tabs, 'aria-current', e.currentTarget)
      switchBoard()
    } }, d.name)),
    h('button', { class: 'add', 'aria-label': 'New dashboard', title: 'New dashboard', onclick: () => editDashboard(-1) }, '+'))
  const range = h('div', { class: 'range slide', role: 'group', 'aria-label': 'Date range' },
    Object.entries(RANGES).map(([d, text]) => h('button', { 'aria-pressed': String(Number(d) === state.days), onclick: (e) => {
      state.days = Number(d)
      choose(range, 'aria-pressed', e.currentTarget)
      remember()
      refresh()
    } }, text)))
  return h('main', { class: 'board' },
    h('div', { class: 'controls' }, tabs, range),
    h('section', { class: 'void', 'aria-live': 'polite' }),
    h('section', { class: 'numbers' }),
    h('section', { class: 'panels' }),
    h('footer', {}, dashboard() ? [h('button', { class: 'more', onclick: () => editPanel(-1) }, 'Add panel'), h('button', { onclick: () => editDashboard(state.tab) }, 'Dashboard settings')] : null))
}

const load = () => (dashboard()?.panels ?? []).map((p) => query(p.sql).catch((e) => ({ error: e.message })))
/** Why there is nothing to see here, or null when there is. */
async function missing(results) {
  const panels = dashboard()?.panels
  if (!panels) return { why: 'dashboards' }
  if (!panels.length) return { why: 'panels' }
  const all = await Promise.all(results)
  if (!all.every(({ rows }, i) => rows && (!rows.length || (panels[i].chart === 'number' && !rows[0][0])))) return null
  // Zeros can be the answer, such as no errors. It is only empty when no event at all came in.
  const { rows } = await query('SELECT EXISTS(SELECT 1 FROM events WHERE ts BETWEEN {from} AND {to}), (SELECT ts FROM events ORDER BY id DESC LIMIT 1)').catch(() => ({ rows: [[1]] }))
  const [[any, last]] = rows
  return any ? null : last ? { why: 'range', last } : { why: 'events' }
}

const NOTHING = {
  dashboards: () => empty('No dashboards yet', 'A dashboard is a page of charts, each drawn from one query. Start one yourself, or let your coding agent build it.', h('button', { class: 'primary', onclick: () => editDashboard(-1) }, 'New dashboard'), agentButton()),
  panels: () => empty('This dashboard is a blank page', 'Add a number, a line, a funnel or a heatmap. Your coding agent can fill it too.', h('button', { class: 'primary', onclick: () => editPanel(-1) }, 'Add panel'), agentButton()),
  events: () => empty('Waiting for the first event', 'Connect your app and use it once. While Live is on, the charts appear here by themselves.', h('button', { class: 'primary', onclick: connect }, 'Connect your app')),
  range: ({ last }) => empty('Nothing in these dates', `The latest event is from ${new Date(last).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}.`, h('button', { class: 'primary', onclick: () => [...document.querySelectorAll('.range button')].at(-1).click() }, 'Show everything')),
}

/** Puts the reason in place of the charts, or brings them back. */
function explain(nothing) {
  const page = document.querySelector('.board')
  if (!page || (page.dataset.nothing ?? '') === (nothing?.why ?? '')) return
  if (nothing) page.dataset.nothing = nothing.why
  else delete page.dataset.nothing
  page.querySelector('.void').replaceChildren(...(nothing ? [NOTHING[nothing.why](nothing)] : []))
  if (!nothing) shown().forEach(paint)
}

const shown = () => [...document.querySelectorAll('.panel')]
let run = 0
let busy = false

/** Puts the current dashboard's panels on the page. Each takes over the state of the one it replaces and grows out of it. */
async function mount(results, nothing) {
  const mine = ++run
  explain(null)
  const old = shown()
  const panels = (dashboard()?.panels ?? []).map(panel)
  const heirs = {}
  for (const el of panels) {
    const nth = (heirs[el.spec.chart] = (heirs[el.spec.chart] ?? -1) + 1)
    // A shape can flow into any other, but a number only makes sense next to its own past.
    if (el.spec.chart !== 'number') el.state = old.filter((o) => o.spec.chart === el.spec.chart)[nth]?.state
    el.style.viewTransitionName = `${el.spec.chart}-${nth}`
  }
  const numbers = panels.filter((el) => el.spec.chart === 'number')
  const row = document.querySelector('.numbers')
  row.replaceChildren(...numbers)
  row.hidden = !numbers.length
  document.querySelector('.panels').replaceChildren(...panels.filter((el) => el.spec.chart !== 'number'))
  // Whatever has already arrived is painted before the morph is captured.
  await Promise.race([Promise.all(results.map(async (r, i) => {
    panels[i].data = await r
    if (mine === run) paint(panels[i])
  })).then(() => nothing).then((n) => mine === run && explain(n)), sleep(60)])
}

async function switchBoard() {
  remember()
  seen('dashboard_viewed')
  const mine = ++run
  const results = load()
  const nothing = missing(results)
  await Promise.race([nothing, sleep(400)])
  if (mine !== run) return
  await morph(() => mount(results, nothing), 'switch')
  celebrate()
}

/** A quiet refresh is the live one: it only touches what changed, and leaves a panel alone while someone reads it. */
async function refresh(quiet = false) {
  if (quiet && busy) return
  busy = true
  const mine = ++run
  const panels = shown()
  let changed = !quiet
  const results = load()
  await Promise.all(results.map(async (r, i) => {
    const data = await r
    const el = panels[i] && shownFor(i, panels)
    if (mine !== run || !el) return
    if (quiet && (JSON.stringify(data.rows) === JSON.stringify(el.data?.rows) || el.body.matches(':hover') || el.body.contains(document.activeElement))) return
    changed = true
    el.data = data
    paint(el)
  }))
  const nothing = await missing(results)
  busy = false
  if (mine === run && (document.querySelector('.board')?.dataset.nothing ?? '') !== (nothing?.why ?? '')) await morph(() => explain(nothing), 'switch')
  if (changed && mine === run) celebrate()
}
const shownFor = (i, panels) => panels.find((el) => el.index === i)

/** Claude or another tab may have changed the dashboards: then the page is drawn again, otherwise only the data. */
const tick = async () => {
  const idle = () => state.live && state.config && !document.hidden && !document.querySelector('dialog')
  if (!idle()) return
  const { key } = state
  const now = await project('').catch(() => null)
  if (!now || key !== state.key || !idle()) return
  if (same(now)) return refresh(true)
  state.config = now
  if (!dashboard()) state.tab = 0
  await draw()
}
const same = (config) => JSON.stringify(config) === JSON.stringify(state.config)
setInterval(tick, LIVE_MS)
document.addEventListener('visibilitychange', tick)
addEventListener('resize', () => {
  document.querySelectorAll('.slide').forEach(slide)
  shown().filter((el) => el.spec.chart === 'line').forEach(paint)
})

function panel(spec, index) {
  const body = h('div', { class: 'body' })
  const toggle = spec.chart !== 'number' && spec.chart !== 'table' ? h('button', { 'aria-pressed': 'false', onclick: () => {
    el.asTable = !el.asTable
    toggle.setAttribute('aria-pressed', String(el.asTable))
    morph(() => paint(el), 'switch')
  } }, 'Table') : null
  const el = h('article', { class: 'panel ' + spec.chart },
    h('header', {}, h('h2', {}, spec.title), h('div', { class: 'tools' }, toggle, h('button', { 'aria-label': `Edit ${spec.title}`, onclick: () => editPanel(index) }, 'Edit'))), body)
  return Object.assign(el, { spec, body, index })
}

function paint(el) {
  if (!el.data || !el.body.clientWidth) return // hidden: painted when it shows
  const node = el.data.error
    ? h('p', { class: 'error' }, el.data.error)
    : render(el.asTable ? 'table' : el.spec.chart, el.data, el.body.clientWidth, el.state)
  el.state = node.state ?? el.state
  el.body.replaceChildren(node)
}

function dialog(title, action, submit, ...kids) {
  const el = h('dialog', { onclose: () => el.remove(), 'aria-label': title, onclick: (e) => e.target === el && !el.dirty && el.close(), oninput: () => (el.dirty = true) },
    form({}, async (values) => { if (submit) { await submit(values); el.close(); await draw() } else el.close() },
      h('h2', {}, title), ...kids,
      h('div', { class: 'row end' }, submit ? h('button', { type: 'button', onclick: () => el.close() }, 'Cancel') : null, h('button', { class: 'primary' }, action))))
  document.body.append(el)
  el.showModal()
  return el
}

function newProject() {
  dialog('New project', 'Create', async ({ name }) => {
    const created = await api('projects', 'POST', { name })
    state.projects.push(created)
    state.key = created.key
    state.tab = 0
    state.config = await project('')
  }, h('label', {}, 'Name', h('input', { name: 'name', required: true, maxlength: 100, placeholder: 'My app' })))
}

function connect() {
  seen('connect_opened')
  const code = `// npm install https://github.com/uripg/blood-stats/releases/download/v0.1.0/blood-stats-0.1.0.tgz
import { createStats } from 'blood-stats'

export const stats = createStats({
  url: '${location.origin}',
  key: '${state.key}',
})

stats.track('signup', { plan: 'pro' })`
  const block = (text) => {
    const copy = h('button', { type: 'button', onclick: async () => {
      try {
        await navigator.clipboard.writeText(text)
        copy.textContent = 'Copied'
      } catch {
        copy.textContent = 'Select the text to copy it'
      }
    } }, 'Copy')
    return [h('pre', { tabindex: 0 }, text), h('div', {}, copy)]
  }
  const agent = `Set up blood-stats analytics in this project.
My server: ${location.origin}
Use this existing project: ${state.projects.find((p) => p.key === state.key).name}
Its key, which can only send events: ${state.key}
Read this guide and follow it step by step: https://raw.githubusercontent.com/uripg/blood-stats/master/docs/agent-setup.md`
  dialog('Connect', 'Done', null,
    h('h3', {}, 'With a coding agent'),
    h('p', { class: 'muted' }, 'Paste this into Claude Code, Codex, Cursor or any other, inside your app\'s project. It connects itself, asks you what to track and builds the dashboard. The key is for this project only: for another app, create a new project first.'),
    block(agent),
    h('h3', {}, 'By hand'),
    h('p', { class: 'muted' }, 'The key can only write, so it is safe to ship.'),
    block(code),
    h('p', { class: 'muted' }, 'To let an agent read and edit your dashboards without setting up an app, add this MCP server to it: ', h('code', {}, location.origin + '/mcp')))
}

/** Saving sends the whole list, so it must never go over a change made somewhere else. */
async function unchanged() {
  if (!same(await project(''))) throw new Error('This project was changed somewhere else in the meantime. Reload the page, then try again.')
}

/** Saves a changed copy, so a failed save leaves the screen as it was. */
async function saveDashboards(change) {
  await unchanged()
  const next = structuredClone(state.config.dashboards)
  change(next)
  await project('/dashboards', 'PUT', next)
  state.config.dashboards = next
  state.tab = Math.max(0, Math.min(state.tab, next.length - 1))
}

function remove(what, change) {
  return h('button', { type: 'button', class: 'danger', onclick: async (e) => {
    const button = e.currentTarget
    if (!confirm(`Delete ${what}? This cannot be undone.`)) return
    try {
      await saveDashboards(change)
      button.closest('dialog').close()
      await draw()
    } catch (err) {
      button.after(h('span', { class: 'error' }, err.message))
    }
  } }, 'Delete')
}

function editDashboard(i) {
  const old = state.config.dashboards[i]
  dialog(old ? 'Dashboard settings' : 'New dashboard', 'Save', ({ name }) => saveDashboards((d) => {
    if (old) d[i].name = name
    else state.tab = d.push({ name, panels: [] }) - 1
  }),
    h('label', {}, 'Name', h('input', { name: 'name', required: true, value: old?.name ?? '' })),
    old ? h('div', {}, remove(`the dashboard "${old.name}"`, (d) => d.splice(i, 1))) : null)
}

function editPanel(i) {
  const old = dashboard().panels[i]
  const sql = h('textarea', { name: 'sql', required: true, spellcheck: 'false' })
  sql.value = old?.sql ?? 'SELECT event, count(*) AS total\nFROM events\nWHERE ts BETWEEN {from} AND {to}\nGROUP BY 1 ORDER BY 2 DESC'
  const chart = h('select', { name: 'chart', onchange: () => { needs.textContent = CHARTS[chart.value]; run() } }, Object.keys(CHARTS).map((c) => h('option', { value: c, selected: c === old?.chart }, c[0].toUpperCase() + c.slice(1))))
  const needs = h('span', {}, CHARTS[chart.value])
  const preview = h('div', { class: 'preview', 'aria-live': 'polite' })
  let last
  const run = async () => {
    const t = performance.now()
    try {
      const data = await query(sql.value)
      const ms = Math.round(performance.now() - t)
      const node = render(chart.value, data, preview.clientWidth, last)
      last = node.state
      preview.replaceChildren(node, h('p', { class: 'muted' }, `${ms} ms, ${data.rowsRead.toLocaleString('en')} rows read`))
    } catch (e) {
      preview.replaceChildren(h('p', { class: 'error' }, e.message))
    }
  }
  sql.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run() } })
  dialog(old ? 'Edit panel' : 'New panel', 'Save', (values) => saveDashboards((d) => {
    const { panels } = d[state.tab]
    if (old) panels[i] = values
    else panels.push(values)
  }),
    h('div', { class: 'row' }, h('label', { class: 'grow' }, 'Title', h('input', { name: 'title', required: true, value: old?.title ?? '' })), h('label', {}, 'Chart', chart)),
    h('label', {}, 'SQL', sql),
    h('p', { class: 'muted' }, needs, ' The table is ', h('code', {}, 'events(id, ts, event, user, session, props)'), '. Read a prop with ', h('code', {}, "props->>'plan'"), '. ', h('code', {}, '{from}'), ' and ', h('code', {}, '{to}'), ' follow the date range.'),
    h('div', { class: 'row' }, h('button', { type: 'button', onclick: run }, 'Run'), h('span', { class: 'muted' }, 'or Ctrl+Enter'), old ? remove(`the panel "${old.title}"`, (d) => d[state.tab].panels.splice(i, 1)) : null),
    preview)
  run()
}

function editTransformers() {
  const rowFor = (t = { when: '', target: '', expr: '' }) => {
    const el = h('div', { class: 'transformer' },
      h('input', { name: 'when', value: t.when, placeholder: "event = 'signup'", 'aria-label': 'When' }),
      h('input', { name: 'target', value: t.target, required: true, list: 'targets', placeholder: 'props.tier', 'aria-label': 'Set' }),
      h('input', { name: 'expr', value: t.expr, placeholder: "'free'", 'aria-label': 'To' }),
      h('button', { type: 'button', 'aria-label': 'Remove transformer', onclick: () => el.remove() }, '×'))
    return el
  }
  const rows = h('div', { class: 'transformers' }, state.config.transformers.map(rowFor))
  dialog('Transformers', 'Save', async () => {
    const next = [...rows.children].map((r) => Object.fromEntries([...r.querySelectorAll('input')].map((i) => [i.name, i.value])))
    await unchanged()
    await project('/transformers', 'PUT', next)
    state.config.transformers = next
  },
    h('p', { class: 'muted' }, 'SQL that runs on every new event before it is stored, top to bottom. Leave When empty to match every event. Set can be drop, event, user or props.<key>.'),
    h('datalist', { id: 'targets' }, ['drop', 'event', 'user', 'props.'].map((v) => h('option', { value: v }))),
    h('div', { class: 'transformer head', 'aria-hidden': 'true' }, h('span', {}, 'When'), h('span', {}, 'Set'), h('span', {}, 'To'), h('span')),
    rows,
    h('div', {}, h('button', { type: 'button', onclick: () => { rows.append(rowFor()); rows.lastChild.querySelector('input').focus() } }, 'Add transformer')))
}

addEventListener('hashchange', () => open(location.hash.slice(1)))
start().catch((e) => { if (!document.querySelector('.gate')) document.body.replaceChildren(h('p', { class: 'error' }, e.message)) })
