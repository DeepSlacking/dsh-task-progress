import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

/** A tiny React stand-in: enough hooks to drive the dock's render branches. */
function makeFakeReact(options = {}) {
  let hooks = []
  let cursor = 0
  let external = null
  let pendingEffects = []
  let latestJudgement = null
  const Fragment = Symbol('Fragment')
  const React = {
    Fragment,
    createElement(type, props, ...children) {
      const merged = { ...(props ?? {}) }
      if (children.length === 1) merged.children = children[0]
      else if (children.length > 1) merged.children = children
      return { type, props: merged }
    },
    useState(initial) {
      const index = cursor++
      if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? initial() : initial
      return [
        hooks[index],
        (next) => {
          hooks[index] = typeof next === 'function' ? next(hooks[index]) : next
        },
      ]
    },
    useEffect(create, deps) {
      const index = cursor++
      if (options.effects !== true) return
      const previous = hooks[index]
      const changed = previous === undefined || deps === undefined || previous.deps === undefined
        || deps.length !== previous.deps.length || deps.some((value, i) => !Object.is(value, previous.deps[i]))
      if (changed) pendingEffects.push({ index, create, deps, previous })
    },
    useRef(initial) {
      const index = cursor++
      if (!(index in hooks)) hooks[index] = { current: initial }
      return hooks[index]
    },
    useSyncExternalStore(subscribe, getSnapshot) {
      if (options.subscribe === true) React.useEffect(() => subscribe(() => {}), [subscribe])
      const snapshot = getSnapshot()
      if (options.realJudgements === true && snapshot !== null && typeof snapshot === 'object' && 'sessions' in snapshot) {
        latestJudgement = snapshot
      }
      if (external !== null && snapshot !== null && typeof snapshot === 'object' && 'sessions' in snapshot) {
        return external
      }
      return snapshot
    },
  }
  return {
    React,
    beginRender() {
      cursor = 0
    },
    reset() {
      hooks = []
      cursor = 0
      external = null
      pendingEffects = []
      latestJudgement = null
    },
    flushEffects() {
      const pending = pendingEffects
      pendingEffects = []
      for (const item of pending) {
        if (typeof item.previous?.cleanup === 'function') item.previous.cleanup()
        const cleanup = item.create()
        hooks[item.index] = { deps: item.deps, cleanup: typeof cleanup === 'function' ? cleanup : undefined }
      }
    },
    unmount() {
      for (const hook of hooks) if (typeof hook?.cleanup === 'function') hook.cleanup()
      pendingEffects = []
    },
    resetHooks() {
      hooks = []
      cursor = 0
      pendingEffects = []
    },
    setExternal(store) {
      external = store
    },
    judgementSnapshot() { return latestJudgement },
  }
}

/** Text content of a rendered tree. */
function textOf(node) {
  if (node === null || node === undefined || node === false || node === true) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return textOf(node.props?.children)
}

/** Every element with the given class name. */
function byClass(node, className, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) byClass(item, className, out)
    return out
  }
  const classes = String(node.props?.className ?? '').split(/\s+/u)
  if (classes.includes(className)) out.push(node)
  byClass(node.props?.children, className, out)
  return out
}

/** The open turn's task and its milestone rail. */
function fixture() {
  const now = Date.now()
  return {
    progress: {
      v: 3,
      turn: 4,
      step: 10,
      percent: 40,
      source: 'model',
      phase: 'execute',
      milestone: '改客户端样式',
      next: '验证悬停与节点',
      etaMin: 5,
      revised: false,
      todoDone: 0,
      todoTotal: 0,
      done: false,
      startedAt: now - 600_000,
      updatedAt: now - 60_000,
    },
    store: {
      sessions: {},
      rails: {
        'session-1': {
          turn: 4,
          steps: [
            {
              label: '定位问题',
              percent: 15,
              phase: 'plan',
              at: now - 600_000,
              endedAt: now - 300_000,
              durationMs: 300_000,
            },
            {
              label: '改客户端样式',
              percent: 40,
              phase: 'execute',
              at: now - 300_000,
              endedAt: 0,
              durationMs: 0,
            },
          ],
        },
      },
      style: null,
    },
  }
}

/**
 * Load the browser half against the fake React and return a render function.
 * @param store - the polled evaluator/rail store the dock should read.
 * @returns {{ render: () => object }}
 */
async function loadDock(store, sessionState = { byId: {}, projectionsBySession: {} }, progressOverride, options = {}) {
  const fake = makeFakeReact(options)
  const localeListeners = new Set()
  let localeRevision = 0
  let activeLocale = options.locale ?? 'zh'
  const documentLanguage = activeLocale === 'zh' ? 'zh-CN' : activeLocale
  globalThis.window = {
    __ModuleLoader__: {
      load(spec) {
        globalThis.__dockPlugin = spec
      },
    },
    localStorage: {
      getItem: key => options.debug === true && key === 'dsh-task-progress.debug' ? '1' : null,
      setItem: () => {},
      removeItem: () => {},
    },
  }
  globalThis.document = { documentElement: { lang: documentLanguage }, visibilityState: 'visible' }
  await import('../client.js')
  const plugin = globalThis.__dockPlugin
  assert.ok(plugin, 'client.js registered a module')
  // The Host's client-module loader keys factories by the package name; a
  // stale id here makes it silently skip this half of the plugin.
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(plugin.id, manifest.name, 'client module id must equal the package name')
  const registered = {}
  const tabTypes = []
  const ctx = {
    effect(fn) {
      try {
        return fn()
      } catch {
        return undefined
      }
    },
    locale: {
      register: () => () => {},
      bind: () => (key, params) => key,
      getLocale: () => ({ active: activeLocale, locales: [], revision: localeRevision }),
      subscribe: listener => {
        localeListeners.add(listener)
        return () => { localeListeners.delete(listener) }
      },
    },
    slots: {
      inject: (_name, fn) => fn(),
      register: (spec, component) => {
        registered[spec.name] = component
        return () => {}
      },
    },
    sessions: {
      list: {
        subscribe: () => () => {},
        getSnapshot: () => sessionState,
      },
    },
    sidebarRightTabs: {
      register: definition => {
        tabTypes.push(definition)
        return () => {}
      },
    },
    sidebarRight: {
      openTabIn: () => {},
      openTabs: { getSnapshot: () => [] },
    },
    layout: { openRightbar: () => {} },
  }
  // Stand-in for the Harness primitives: the tooltip receives one anchor child,
  // which the fake React keeps in `children`.
  const FakeTooltip = props => props.children
  const FakeSwitch = props => props.children
  plugin.factory((id) => {
    if (id === 'react') return fake.React
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return { Tooltip: FakeTooltip, Switch: FakeSwitch }
    throw new Error('unexpected module: ' + id)
  }).apply(ctx)
  const Dock = registered['conversation.input.dock']
  const Settings = registered['settings.section']
  const TabPanel = registered['sidebar.right.pane.tab']
  const SettingsIcon = registered['settings.section.icon']
  assert.ok(Dock, 'dock registered')
  assert.ok(Settings, 'settings registered')
  assert.ok(TabPanel, 'node panel registered')
  assert.ok(SettingsIcon, 'settings icon registered')
  assert.equal(tabTypes.length, 1)
  assert.equal(tabTypes[0].id, 'task-progress')
  assert.equal(tabTypes[0].kind, 'task-progress')
  fake.reset()
  if (options.realJudgements !== true) fake.setExternal(store)
  const { progress: fixtureProgress } = fixture()
  const currentProgress = () => typeof progressOverride === 'function'
    ? progressOverride()
    : (progressOverride ?? fixtureProgress)
  return {
    render: () => {
      fake.beginRender()
      return Dock({
        t: undefined,
        session: {
          sessionId: typeof options.sessionId === 'function' ? options.sessionId() : (options.sessionId ?? 'session-1'),
          running: true,
        },
        useProjection: () => currentProgress(),
      })
    },
    renderSettings: () => {
      fake.beginRender()
      return Settings({ t: undefined })
    },
    renderPanel: (sessionId = 'session-1') => {
      fake.beginRender()
      return TabPanel({ t: undefined, sessionId })
    },
    renderSettingsIcon: () => {
      fake.beginRender()
      return SettingsIcon({ size: 16, active: true })
    },
    flushEffects: fake.flushEffects,
    unmount: fake.unmount,
    resetHooks: fake.resetHooks,
    judgementSnapshot: fake.judgementSnapshot,
    setLocale(next) {
      activeLocale = next
      localeRevision += 1
      if (globalThis.document !== undefined && globalThis.document.documentElement !== undefined) {
        globalThis.document.documentElement.lang = next === 'zh' ? 'zh-CN' : next
      }
      for (const listener of [...localeListeners]) listener()
    },
    getLocale: () => activeLocale,
  }
}

test('the DSH Settings nav icon is the progress glyph', async () => {
  const { store } = fixture()
  const { renderSettingsIcon } = await loadDock(store)
  const tree = renderSettingsIcon()
  const glyph = tree.type(tree.props)
  assert.equal(glyph.type, 'svg')
  assert.equal(glyph.props.viewBox, '0 0 1024 1024')
  assert.equal(glyph.props.fill, 'currentColor')
  assert.equal(glyph.props.width, 16)
  assert.ok(Array.isArray(glyph.props.children))
  assert.equal(glyph.props.children.length, 2)
})

test('the settings preview grows on hover and opens a sample node card', async () => {
  const { store } = fixture()
  const { renderSettings } = await loadDock(store)
  let tree = renderSettings()
  const bar = byClass(tree, 'dtp-set-preview-bar')[0]
  assert.ok(bar, 'preview bar rendered')
  assert.ok(textOf(tree).includes('transform:scaleY(1.5)'), 'the track grows vertically on hover')
  assert.ok(!textOf(tree).includes('.dtp-set-preview-bar:hover{'), 'hovering a sample node does not grow the bar')
  assert.ok(textOf(tree).includes('rgba(255,255,255,.55)'), 'preview hover carries a white glow')
  const nodes = byClass(tree, 'dtp-node')
  assert.equal(nodes.length, 2)
  nodes[0].props.onMouseEnter()
  tree = renderSettings()
  let tip = byClass(tree, 'dtp-tip')[0]
  assert.ok(tip, 'finished sample card')
  assert.match(textOf(tip), /节点 0/)
  assert.match(textOf(tip), /已完成/)
  assert.match(textOf(tip), /预览：节点已完成/)
  assert.match(textOf(tip), /耗时 2 分 10 秒/)
  assert.match(textOf(tip), /14:32 完成/)
  byClass(tree, 'dtp-node')[1].props.onMouseEnter()
  tree = renderSettings()
  tip = byClass(tree, 'dtp-tip')[0]
  assert.ok(tip, 'live sample card')
  assert.match(textOf(tip), /节点 1/)
  assert.match(textOf(tip), /进行中/)
  assert.match(textOf(tip), /下一步：检查节点详情卡/)
})

test('the right Sidebar panel lists every node as a card in time order', async () => {
  const { store } = fixture()
  const { renderPanel } = await loadDock(store)
  const tree = renderPanel()
  const cards = byClass(tree, 'dtp-card')
  assert.equal(cards.length, 2)
  assert.match(textOf(cards[0]), /节点 0/)
  assert.match(textOf(cards[0]), /15%/)
  assert.match(textOf(cards[0]), /定位问题/)
  assert.match(textOf(cards[0]), /耗时 5 分钟/)
  assert.match(textOf(cards[0]), /完成/)
  assert.match(textOf(cards[1]), /节点 1/)
  assert.match(textOf(cards[1]), /进行中/)
  assert.match(textOf(cards[1]), /改客户端样式/)
  assert.match(textOf(tree), /本次任务节点/)
  assert.match(textOf(tree), /2 个节点/)
})

test('the node panel shows the last node as completed once the turn is done', async () => {
  const { store } = fixture()
  const now = Date.now()
  const { renderPanel } = await loadDock(store, {
    byId: {
      'session-1': {
        projectionValues: {
          taskProgress: { v: 3, turn: 4, percent: 100, done: true, updatedAt: now },
        },
      },
    },
    projectionsBySession: {},
  })
  const tree = renderPanel()
  const cards = byClass(tree, 'dtp-card')
  assert.equal(cards.length, 2)
  assert.match(textOf(cards[1]), /节点 1/)
  assert.match(textOf(cards[1]), /40%/)
  assert.doesNotMatch(textOf(cards[1]), /进行中/)
  assert.match(textOf(cards[1]), /完成/)
})

test('the bar shows the open task percent with one node per closed milestone', async () => {
  const { progress, store } = fixture()
  const { render } = await loadDock(store)
  const tree = render()
  const nodes = byClass(tree, 'dtp-node')
  assert.deepEqual(nodes.map(node => node.props.style.left), ['15%', '40%'])
  assert.equal(nodes[1].props.className, 'dtp-node dtp-node-current')
  assert.match(textOf(tree), new RegExp(`${progress.percent}%`))
  assert.match(textOf(tree), /约 4–7 分钟/)
  assert.equal(byClass(tree, 'dtp-tip').length, 0)
})

test('expanding the node list shows the current node first and completed nodes in time order', async () => {
  const { store } = fixture()
  const { render } = await loadDock(store)
  let tree = render()
  const trigger = byClass(tree, 'dtp-expand')[0]
  assert.ok(trigger, 'expand trigger rendered')
  assert.equal(textOf(trigger), '▸节点2')
  assert.equal(trigger.props['aria-expanded'], false)
  trigger.props.onClick()
  tree = render()
  assert.equal(byClass(tree, 'dtp-expand')[0].props['aria-expanded'], true)
  const rows = byClass(tree, 'dtp-list-row')
  assert.equal(rows.length, 2)
  assert.match(textOf(rows[0]), /节点 1/)
  assert.match(textOf(rows[0]), /进行中/)
  assert.match(textOf(rows[0]), /改客户端样式/)
  assert.match(textOf(rows[0]), /已用/)
  assert.match(textOf(rows[1]), /节点 0/)
  assert.match(textOf(rows[1]), /已完成/)
  assert.match(textOf(rows[1]), /定位问题/)
  assert.match(textOf(rows[1]), /耗时 5 分钟/)
  assert.match(textOf(rows[1]), /15%/)
  assert.equal(byClass(tree, 'dtp-list-rule').length, 1)
})

test('hovering a closed milestone shows its label, duration, and finish time', async () => {
  const { store } = fixture()
  const { render } = await loadDock(store)
  let tree = render()
  byClass(tree, 'dtp-node')[0].props.onMouseEnter()
  tree = render()
  const tips = byClass(tree, 'dtp-tip')
  assert.equal(tips.length, 1)
  const text = textOf(tips[0])
  assert.match(text, /节点 0/)
  assert.match(text, /定位问题/)
  assert.match(text, /耗时 5 分钟/)
  assert.match(text, /已完成/)
  byClass(tree, 'dtp-node')[0].props.onMouseLeave()
  assert.equal(byClass(render(), 'dtp-tip').length, 0)
})

test('a completed node beyond the current fill waits at the fill head instead of vanishing', async () => {
  const { store } = fixture()
  const now = Date.now()
  store.rails['session-1'].steps = [
    {
      label: '已完成的前一步', percent: 15, phase: 'plan',
      at: now - 600_000, endedAt: now - 400_000, durationMs: 200_000,
    },
    {
      label: '未来的一步', percent: 90, phase: 'execute',
      at: now - 400_000, endedAt: now - 300_000, durationMs: 100_000,
    },
    {
      label: '改客户端样式', percent: 40, phase: 'execute',
      at: now - 300_000, endedAt: 0, durationMs: 0,
    },
  ]
  const { render } = await loadDock(store)
  const nodes = byClass(render(), 'dtp-node')
  // Both completed nodes stay on the rail; the one from the earlier, higher
  // estimate sits at the fill head instead of being dropped.
  assert.deepEqual(nodes.map(node => node.props.style.left), ['15%', '40%', '40%'])
  assert.equal(nodes[1].props.style.transform, 'translateX(-14px)', 'history moves aside instead of hiding under the current node')
  assert.equal(nodes[2].props.style.transform, undefined, 'the current node keeps its true position')
  assert.match(nodes[1].props['aria-label'], /节点 1/)
  assert.match(nodes[2].props['aria-label'], /节点 2/)
})

test('a re-estimated turn never moves a later node left of an earlier one', async () => {
  const { store } = fixture()
  const now = Date.now()
  const steps = []
  for (let i = 0; i < 18; i += 1) {
    // Node 9 was reported at 45%, then the evaluator re-estimated downward.
    const percent = i < 10 ? i * 5 : 20 + (i - 10) * 2
    steps.push({
      label: '里程碑 ' + i, percent, phase: 'execute',
      at: now - (40 - i) * 60_000, endedAt: now - (40 - i) * 60_000 + 30_000, durationMs: 30_000,
    })
  }
  steps.push({ label: '当前这一步', percent: 65, phase: 'execute', at: now - 60_000, endedAt: 0, durationMs: 0 })
  store.rails['session-1'].steps = steps
  const progress = {
    ...fixture().progress,
    percent: 65,
    milestone: '当前这一步',
    next: '收尾',
    updatedAt: now - 30_000,
  }
  const { render } = await loadDock(store, { byId: {}, projectionsBySession: {} }, progress)
  const nodes = byClass(render(), 'dtp-node')
  assert.equal(nodes.length, 19)
  const labels = nodes.map(node => node.props['aria-label'])
  assert.match(labels[17], /节点 17/)
  assert.match(labels[18], /节点 18/)
  const lefts = nodes.map(node => Number.parseFloat(node.props.style.left))
  // The rail must not spread nodes evenly by count: the first ten keep the
  // percentage recorded when they closed, and the re-estimated run holds after
  // node 9 instead of jumping left of it.
  assert.deepEqual(lefts.slice(0, 10), [0, 5, 10, 15, 20, 25, 30, 35, 40, 45])
  for (let i = 10; i <= 17; i += 1) {
    assert.ok(lefts[i] > 45 && lefts[i] < 65, 're-estimated node ' + i + ' stays after node 9')
  }
  for (let i = 1; i < lefts.length; i += 1) {
    assert.ok(lefts[i] >= lefts[i - 1], 'node ' + i + ' sits left of node ' + (i - 1))
  }
  assert.equal(lefts[18], 65)
})

test('the strip stays hidden until the model answers or calls a tool', async () => {
  const { store } = fixture()
  const now = Date.now()
  const progress = {
    ...fixture().progress,
    turn: 6,
    percent: -1,
    source: 'none',
    modelPercent: -1,
    milestone: '',
    next: '',
    done: false,
    startedAt: now - 20_000,
    updatedAt: 0,
    tools: 0,
    taskChars: 40,
    replyChars: 0,
  }
  const { render } = await loadDock(store, { byId: {}, projectionsBySession: {} }, progress)
  assert.equal(render(), null, 'nothing is drawn while the model is still thinking')
})

test('the current-step text carries the Harness tooltip only when clipped', async () => {
  const { store } = fixture()
  const { render } = await loadDock(store)
  const tree = render()
  let found = null
  const walk = node => {
    if (node === null || node === undefined || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const item of node) walk(item)
      return
    }
    if (node.props !== null && typeof node.props === 'object' && node.props.onlyWhenClipped === true) found = node
    walk(node.props?.children)
  }
  walk(tree)
  assert.ok(found, 'the strip text is wrapped in a clipping tooltip')
  assert.match(String(found.props.label), /改客户端样式/)
})

test('a simple Q&A shows the quiet note instead of a progress bar', async () => {
  const { store } = fixture()
  const now = Date.now()
  const progress = {
    ...fixture().progress,
    turn: 5,
    percent: -1,
    source: 'none',
    modelPercent: -1,
    milestone: '',
    next: '',
    done: false,
    startedAt: now - 20_000,
    updatedAt: 0,
    tools: 0,
    taskChars: 30,
    replyChars: 12,
  }
  store.simple = { 'session-1': { turn: 5, simple: true } }
  const { render } = await loadDock(store, { byId: {}, projectionsBySession: {} }, progress)
  const tree = render()
  assert.match(textOf(tree), /简单任务/)
  assert.equal(byClass(tree, 'dtp-track').length, 0, 'no progress bar is drawn')
})

test('one tool call disqualifies a simple-looking turn', async () => {
  const { store } = fixture()
  const now = Date.now()
  const progress = {
    ...fixture().progress,
    turn: 5,
    percent: -1,
    source: 'none',
    modelPercent: -1,
    milestone: '',
    next: '',
    done: false,
    startedAt: now - 20_000,
    updatedAt: 0,
    tools: 1,
    taskChars: 30,
    replyChars: 12,
  }
  store.simple = { 'session-1': { turn: 5, simple: false } }
  const { render } = await loadDock(store, { byId: {}, projectionsBySession: {} }, progress)
  const text = textOf(render())
  assert.doesNotMatch(text, /简单任务/)
})

test('a stale Host simple flag does not override current tool activity', async () => {
  const { store } = fixture()
  const now = Date.now()
  store.simple = { 'session-1': { turn: 4, simple: true } }
  const progress = {
    ...fixture().progress,
    turn: 5,
    percent: -1,
    source: 'none',
    modelPercent: -1,
    milestone: '',
    next: '',
    done: false,
    startedAt: now - 20_000,
    updatedAt: 0,
    tools: 1,
    taskChars: 30,
    replyChars: 12,
  }
  const { render } = await loadDock(store, { byId: {}, projectionsBySession: {} }, progress)
  assert.doesNotMatch(textOf(render()), /简单任务/)
})

test('the Settings heading shows the running plugin version', async () => {
  const { store } = fixture()
  store.version = '9.9.9'
  const { renderSettings } = await loadDock(store)
  const text = textOf(renderSettings())
  assert.match(text, /v9\.9\.9/)
})

test('the Settings page carries the simple-task switch and thresholds', async () => {
  const { store } = fixture()
  const { renderSettings } = await loadDock(store)
  const text = textOf(renderSettings())
  assert.match(text, /简单任务/)
  assert.match(text, /最长用时/)
  assert.match(text, /最长字符数/)
})

test('a completed node tooltip carries its final percentage', async () => {
  const { store } = fixture()
  const { render } = await loadDock(store)
  let tree = render()
  byClass(tree, 'dtp-node')[0].props.onMouseEnter()
  tree = render()
  assert.match(textOf(byClass(tree, 'dtp-tip')[0]), /15%/)
})

test('the current milestone is an outlined node with its elapsed time and next step', async () => {
  const { store } = fixture()
  const { render } = await loadDock(store)
  let tree = render()
  byClass(tree, 'dtp-node')[1].props.onMouseEnter()
  tree = render()
  const text = textOf(byClass(tree, 'dtp-tip')[0])
  assert.match(text, /节点 1/)
  assert.match(text, /进行中/)
  assert.match(text, /改客户端样式/)
  assert.match(text, /下一步：验证悬停与节点/)
  assert.match(text, /已用/)
})

test('the node panel shows final percentages and expands to the correction history', async () => {
  const { store } = fixture()
  const rail = store.rails['session-1']
  rail.steps[0].originalPercent = 10
  rail.steps[0].corrections = 2
  rail.steps[0].correctionHistory = [{ from: 10, to: 18 }, { from: 18, to: 15 }]
  const { renderPanel } = await loadDock(store)
  let tree = renderPanel()
  const cards = byClass(tree, 'dtp-card')
  assert.match(textOf(cards[0]), /15%/)
  assert.doesNotMatch(textOf(tree), /已矫正/)
  cards[0].props.onClick()
  tree = renderPanel()
  const opened = byClass(tree, 'dtp-card')
  assert.match(textOf(opened[0]), /已矫正 2 次/)
  assert.match(textOf(opened[0]), /第 1 次矫正，校正前 10%，矫正后 18%/)
  assert.match(textOf(opened[0]), /第 2 次矫正，校正前 18%，矫正后 15%/)
  assert.doesNotMatch(textOf(opened[1]), /已矫正/, 'only completed cards carry correction details')
})

test('a completed node without corrections says so when expanded', async () => {
  const { store } = fixture()
  store.rails['session-1'].steps[0].corrections = 0
  const { renderPanel } = await loadDock(store)
  let tree = renderPanel()
  byClass(tree, 'dtp-card')[0].props.onClick()
  tree = renderPanel()
  assert.match(textOf(byClass(tree, 'dtp-card')[0]), /无需矫正/)
})

test('the node panel numbers nodes with the Host seq', async () => {
  const { store } = fixture()
  store.rails['session-1'].steps[0].seq = 105
  const { renderPanel } = await loadDock(store)
  assert.match(textOf(byClass(renderPanel(), 'dtp-card')[0]), /节点 105/)
})

test('the node panel header shows the task total duration', async () => {
  const { store } = fixture()
  const now = Date.now()
  store.rails['session-1'].startedAt = now - 600_000
  const { renderPanel } = await loadDock(store, {
    byId: {
      'session-1': {
        projectionValues: {
          taskProgress: { v: 4, turn: 4, percent: 40, done: false, startedAt: now - 600_000, updatedAt: now },
        },
      },
    },
    projectionsBySession: {},
  })
  assert.match(textOf(renderPanel()), /总用时 1[01]分/)
})

test('more than a hundred nodes collapse crowded positions into counted clusters', async () => {
  const { store } = fixture()
  const now = Date.now()
  const steps = []
  for (let index = 0; index < 120; index += 1) {
    steps.push({
      label: `里程碑 ${index}`,
      percent: Math.min(90, Math.round(index / 2)),
      phase: 'execute',
      at: now - 500_000 + index * 1_000,
      endedAt: now - 400_000 + index * 1_000,
      durationMs: 1_000,
      seq: 100 + index,
    })
  }
  steps.push({ label: '当前', percent: 90, phase: 'execute', at: now, endedAt: 0, durationMs: 0, seq: 220 })
  store.rails['session-1'] = { turn: 4, startedAt: now - 600_000, steps }
  const { render } = await loadDock(store)
  let tree = render()
  const nodes = byClass(tree, 'dtp-node')
  assert.ok(nodes.length < 60, 'crowded nodes are collapsed')
  const clusters = byClass(tree, 'dtp-node-cluster')
  assert.ok(clusters.length > 0, 'cluster nodes rendered')
  assert.ok(byClass(tree, 'dtp-node-count').length > 0, 'clusters carry a count')
  for (const node of nodes) {
    const left = parseFloat(String(node.props.style.left))
    assert.ok(left >= 0 && left <= 100, 'every node stays on the rail')
  }
  clusters[0].props.onMouseEnter()
  tree = render()
  const tip = byClass(tree, 'dtp-tip')[0]
  assert.ok(tip, 'cluster hover card')
  assert.match(textOf(tip), /个节点/)
  assert.match(textOf(tip), /节点 1\d\d/, 'members keep their stable numbers')
  assert.ok(byClass(tip, 'dtp-tip-strong').length > 0, 'member labels are emphasised')
  assert.match(textOf(byClass(tip, 'dtp-tip-strong')[0]), /里程碑 \d+/)
})

test('the Settings preview opens the same viewport card', async () => {
  const { store } = fixture()
  const makeEl = tag => ({
    tag, style: {}, attrs: {}, children: [],
    setAttribute(name, value) { this.attrs[name] = value },
    appendChild(child) { this.children.push(child); return child },
    getBoundingClientRect() { return { left: 100, top: 100, width: 10, height: 10, right: 110, bottom: 110 } },
    offsetWidth: 180, offsetHeight: 60, textContent: '',
  })
  const body = makeEl('body')
  const realDocument = globalThis.document
  try {
    const { renderSettings } = await loadDock(store)
    globalThis.document = { body, documentElement: { lang: 'zh-CN' }, visibilityState: 'visible', createElement: tag => makeEl(tag) }
    const tree = renderSettings()
    const node = byClass(tree, 'dtp-node')[0]
    node.props.onMouseEnter({ currentTarget: { getBoundingClientRect: () => ({ left: 100, top: 100, width: 10, height: 10, right: 110, bottom: 110 }) } })
    const card = body.children.find(child => child.attrs && child.attrs.role === 'tooltip')
    assert.ok(card, 'the Settings preview uses the viewport card')
    const text = JSON.stringify(card.children.map(child => child.textContent ?? ''))
    assert.match(text, /预览/)
  } finally {
    globalThis.document = realDocument
  }
})

test('the Settings preview carries the running-node gap rule too', async () => {
  const { store } = fixture()
  const { renderSettings } = await loadDock(store)
  const tree = renderSettings()
  const text = textOf(tree)
  assert.ok(text.includes('0 0 0 1px var(--dsw-alias-bg-layer-1'), 'preview shares the dock CSS')
  const live = byClass(tree, 'dtp-node-current')
  assert.equal(live.length, 1, 'the preview renders a running node')
})

test('the Settings page exposes node size and the four node colors', async () => {
  const { store } = fixture()
  const { renderSettings } = await loadDock(store)
  const text = textOf(renderSettings())
  assert.match(text, /节点大小/)
  assert.match(text, /已完成节点边缘/)
  assert.match(text, /已完成节点中心/)
  assert.match(text, /进行中节点边缘/)
  assert.match(text, /进行中节点中心/)
  assert.ok(text.includes('--dtp-node-size'), 'the preview carries the node size variable')
})

test('the node center/edge settings show the bar color as their default', async () => {
  const { store } = fixture()
  store.style = { barColor: '#8b3ffd' }
  const { renderSettings } = await loadDock(store)
  const tree = renderSettings()
  const inputs = byClass(tree, 'dtp-set-color')
  const centered = inputs.find(input => String(input.props['aria-label'] ?? '').includes('已完成节点中心'))
  const edge = inputs.find(input => String(input.props['aria-label'] ?? '').includes('进行中节点边缘'))
  assert.ok(centered && edge, 'both settings rendered')
  assert.equal(centered.props.value, '#8b3ffd')
  assert.equal(edge.props.value, '#8b3ffd')
  assert.ok(byClass(tree, 'dtp-set-swatch').length >= 2, 'the bar color is shown beside them')
  const text = textOf(tree)
  assert.match(text, /默认与进度条同色/)
  assert.match(text, /默认 6/)
})

test('the node panel marks a completed turn', async () => {
  const { store } = fixture()
  const now = Date.now()
  const { renderPanel } = await loadDock(store, {
    byId: {
      'session-1': {
        projectionValues: {
          taskProgress: { v: 4, turn: 4, percent: 100, source: 'done', done: true, startedAt: now - 60_000, updatedAt: now },
        },
      },
    },
    projectionsBySession: {},
  })
  const text = textOf(renderPanel())
  assert.match(text, /已完成/)
  assert.doesNotMatch(text, /提前结束/)
})

test('the node panel marks an early-ended turn', async () => {
  const { store } = fixture()
  const now = Date.now()
  const { renderPanel } = await loadDock(store, {
    byId: {
      'session-1': {
        projectionValues: {
          taskProgress: { v: 4, turn: 4, percent: 42, source: 'model', done: true, endedEarly: true, startedAt: now - 60_000, updatedAt: now },
        },
      },
    },
    projectionsBySession: {},
  })
  assert.match(textOf(renderPanel()), /提前结束/)
})

test('a completed rail keeps its total time instead of growing', async () => {
  const { store } = fixture()
  const now = Date.now()
  store.rails['session-1'].startedAt = now - 120_000
  store.rails['session-1'].closedAt = now - 60_000
  const { renderPanel } = await loadDock(store, {
    byId: {
      'session-1': {
        projectionValues: {
          taskProgress: { v: 4, turn: 4, percent: 100, done: true, startedAt: now - 120_000, updatedAt: now },
        },
      },
    },
    projectionsBySession: {},
  })
  assert.match(textOf(renderPanel()), /总用时 1分/)
})

test('hovering a node shows its card in a viewport layer', async () => {
  const { store } = fixture()
  const makeEl = tag => {
    const el = {
      tag, style: {}, attrs: {}, children: [],
      setAttribute(name, value) { this.attrs[name] = value },
      appendChild(child) { this.children.push(child); return child },
      getBoundingClientRect() { return { left: 100, top: 100, width: 10, height: 10, right: 110, bottom: 110 } },
      offsetWidth: 180, offsetHeight: 60, textContent: '',
    }
    return el
  }
  const body = makeEl('body')
  const realDocument = globalThis.document
  const realWindow = globalThis.window
  try {
    const { render } = await loadDock(store)
    globalThis.document = { body, documentElement: { lang: 'zh-CN' }, visibilityState: 'visible', createElement: tag => makeEl(tag) }
    const listeners = {}
    globalThis.window.addEventListener = (name, callback) => { listeners[name] = callback }
    globalThis.window.removeEventListener = name => { delete listeners[name] }
    const tree = render()
    const node = byClass(tree, 'dtp-node')[0]
    let rect = { left: 100, top: 100, width: 10, height: 10, right: 110, bottom: 110 }
    node.props.onMouseEnter({ currentTarget: { getBoundingClientRect: () => rect } })
    const card = body.children.find(child => child.attrs && child.attrs.role === 'tooltip')
    assert.ok(card, 'the viewport card is attached to the body')
    const text = JSON.stringify(card.children.map(child => child.textContent ?? ''))
    assert.match(text, /定位问题/, 'the card carries the node label')
    assert.equal(card.style.left, '15px')
    rect = { left: 300, top: 200, width: 10, height: 10, right: 310, bottom: 210 }
    listeners.scroll()
    assert.equal(card.style.left, '215px', 'scroll re-reads the live anchor position')
    node.props.onMouseLeave()
    assert.equal(card.style.display, 'none', 'leaving the node hides the card')
    assert.equal(listeners.scroll, undefined, 'hiding releases the scroll listener')
    assert.equal(listeners.resize, undefined, 'hiding releases the resize listener')
  } finally {
    globalThis.document = realDocument
    globalThis.window = realWindow
  }
})

test('neighbouring nodes fold by pixel distance instead of percent buckets', async () => {
  const { store } = fixture()
  const now = Date.now()
  store.rails['session-1'] = {
    turn: 4,
    startedAt: now - 100_000,
    steps: [
      { label: 'a', percent: 20, phase: 'execute', at: now - 90_000, endedAt: now - 80_000, durationMs: 1_000, seq: 0 },
      { label: 'b', percent: 20.3, phase: 'execute', at: now - 80_000, endedAt: now - 70_000, durationMs: 1_000, seq: 1 },
      { label: 'c', percent: 20.6, phase: 'execute', at: now - 70_000, endedAt: now - 60_000, durationMs: 1_000, seq: 2 },
    ],
  }
  const { render } = await loadDock(store)
  const tree = render()
  assert.equal(byClass(tree, 'dtp-node-cluster').length, 1, 'three close nodes collapse into one')
  assert.equal(textOf(byClass(tree, 'dtp-node-count')[0]), '3')
})

test('the fill stays exactly under the current percentage', async () => {
  const { progress, store } = fixture()
  const { render } = await loadDock(store, undefined, { ...progress, percent: 1, milestone: '梳理需求' })
  const fill = byClass(render(), 'dtp-fill')[0]
  assert.equal(fill.props.style.width, '1%')
})

test('a zero-percent turn paints no fill', async () => {
  const { progress, store } = fixture()
  const { render } = await loadDock(store, undefined, { ...progress, percent: 0, milestone: '梳理需求' })
  const fill = byClass(render(), 'dtp-fill')[0]
  assert.equal(fill.props.style.width, '0%')
})

test('the dock and Settings preview restore the v0.8.0 card palette and texture', async () => {
  const { store } = fixture()
  const { render, renderSettings } = await loadDock(store)
  for (const tree of [render(), renderSettings()]) {
    const css = textOf(tree)
    assert.ok(css.includes('background:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-1,#fff));'), 'v0.8.0 overlay → layer-1 → white fallback')
    assert.ok(css.includes('border:0.5px solid var(--dsw-alias-border-l1);'), 'v0.8.0 border-l1')
    assert.ok(css.includes('box-shadow:0 8px 28px rgba(0,0,0,.18)'), 'v0.8.0 shadow')
    assert.ok(!css.includes('blur(10px)'), 'no backdrop blur')
    assert.ok(!css.includes('saturate(1.05)'), 'no extra saturation')
  }
})

test('the expanded list can show more than a hundred nodes', async () => {
  const { store } = fixture()
  const now = Date.now()
  const steps = []
  for (let index = 0; index < 150; index += 1) {
    steps.push({
      label: `里程碑 ${index}`,
      percent: Math.min(90, Math.round(index / 2)),
      phase: 'execute',
      at: now - 200_000 + index,
      endedAt: now - 100_000 + index,
      durationMs: 1_000,
      seq: index,
    })
  }
  store.rails['session-1'] = { turn: 4, startedAt: now - 300_000, closedAt: now - 1_000, steps }
  const { render } = await loadDock(store)
  let tree = render()
  byClass(tree, 'dtp-expand')[0].props.onClick()
  tree = render()
  assert.ok(byClass(tree, 'dtp-list-row').length > 100, 'the list is not capped at 100')
})

test('the node-count badge shows the true total past a retained window', async () => {
  const { store } = fixture()
  const now = Date.now()
  const steps = []
  for (let index = 0; index < 100; index += 1) {
    steps.push({
      label: `里程碑 ${index}`,
      percent: index,
      phase: 'execute',
      at: now - 100_000 + index,
      endedAt: index < 99 ? now - 90_000 + index : 0,
      durationMs: 1_000,
      seq: 100 + index,
    })
  }
  store.rails['session-1'] = { turn: 4, startedAt: now - 200_000, steps }
  const { render } = await loadDock(store)
  const badge = byClass(render(), 'dtp-expand-badge')[0]
  assert.ok(badge, 'badge rendered')
  assert.equal(textOf(badge), '200')
})

test('the node panel header counts every node past the retained limit', async () => {
  const { store } = fixture()
  const now = Date.now()
  const steps = []
  for (let index = 0; index < 100; index += 1) {
    steps.push({
      label: `里程碑 ${index}`,
      percent: index,
      phase: 'execute',
      at: now - 100_000 + index,
      endedAt: now - 90_000 + index,
      durationMs: 1_000,
      seq: 100 + index,
    })
  }
  store.rails['session-1'] = { turn: 4, startedAt: now - 200_000, closedAt: now - 1_000, steps }
  const { renderPanel } = await loadDock(store)
  assert.match(textOf(renderPanel()), /200 个节点/)
})

test('the running node keeps a 1px gap from the rail', async () => {
  const { store } = fixture()
  const { render } = await loadDock(store)
  assert.ok(textOf(render()).includes('0 0 0 1px var(--dsw-alias-bg-layer-1'))
})

test('the stale hint dims only the text, never the bar or its nodes', async () => {
  const { store } = fixture()
  const { render } = await loadDock(store)
  const css = textOf(render())
  assert.ok(css.includes('.dtp-dock[data-stale] .dtp-meta{opacity:.72}'))
  assert.ok(!css.includes('.dtp-dock[data-stale]{opacity:.72}'))
})

test('an early-ended model checkpoint is not overwritten by an older judgement', async () => {
  const { progress, store } = fixture()
  const now = Date.now()
  store.sessions['session-1'] = {
    turn: 4, percent: 30, phase: 'plan', milestone: '旧评估', next: '旧下一步', at: now - 30_000,
  }
  let current = {
    ...progress, modelPercent: 60, percent: 60, source: 'model', done: false, endedEarly: false,
    startedAt: now - 60_000, updatedAt: now - 10_000,
  }
  const realWindow = globalThis.window
  const realDocument = globalThis.document
  let dispose = () => {}
  try {
    const loaded = await loadDock(store, undefined, () => current, { effects: true })
    dispose = loaded.unmount
    loaded.render()
    loaded.flushEffects()
    current = { ...current, done: true, endedEarly: true, updatedAt: now }
    const tree = loaded.render()
    assert.match(textOf(tree), /60%/)
    assert.doesNotMatch(textOf(tree), /30%/)
    assert.match(textOf(tree), /提前结束/)
    loaded.flushEffects()
  } finally {
    dispose()
    globalThis.window = realWindow
    globalThis.document = realDocument
  }
})

test('ResizeObserver installs when the bar first appears and refolds at its real width', async () => {
  const { progress, store } = fixture()
  const now = Date.now()
  let current = {
    ...progress, percent: -1, source: 'none', milestone: '', next: '', replyChars: 0, tools: 0,
    startedAt: now - 1_000, updatedAt: now - 1_000,
  }
  store.rails['session-1'] = {
    turn: 4, startedAt: now - 100_000,
    steps: [
      { label: 'a', percent: 20, phase: 'execute', at: now - 90_000, endedAt: now - 80_000, durationMs: 1_000, seq: 0 },
      { label: 'b', percent: 30, phase: 'execute', at: now - 80_000, endedAt: now - 70_000, durationMs: 1_000, seq: 1 },
    ],
  }
  const observers = []
  const previousObserver = globalThis.ResizeObserver
  const realWindow = globalThis.window
  const realDocument = globalThis.document
  let dispose = () => {}
  globalThis.ResizeObserver = class {
    constructor(callback) { this.callback = callback; this.disconnected = false; observers.push(this) }
    observe(node) { this.node = node }
    disconnect() { this.disconnected = true }
  }
  try {
    const loaded = await loadDock(store, undefined, () => current, { effects: true })
    dispose = loaded.unmount
    assert.equal(loaded.render(), null, 'the awaiting-model frame has no bar')
    loaded.flushEffects()
    assert.equal(observers.length, 0, 'no observer without a bar')
    current = { ...current, modelPercent: 50, percent: 50, source: 'model', milestone: '当前节点' }
    let tree = loaded.render()
    const bar = byClass(tree, 'dtp-bar')[0]
    assert.ok(bar, 'the first known frame renders the bar')
    bar.props.ref.current = { clientWidth: 100 }
    loaded.flushEffects()
    assert.equal(observers.length, 1, 'the late bar is observed')
    assert.equal(observers[0].node, bar.props.ref.current)
    tree = loaded.render()
    assert.equal(byClass(tree, 'dtp-node-cluster').length, 1, '100px folds the two nodes')
    observers[0].callback([{ contentRect: { width: 1000 } }])
    tree = loaded.render()
    assert.equal(byClass(tree, 'dtp-node-cluster').length, 0, '1000px unfolds them')
    assert.equal(byClass(tree, 'dtp-node').length, 3)
    loaded.unmount()
    assert.equal(observers[0].disconnected, true)
  } finally {
    dispose()
    globalThis.window = realWindow
    globalThis.document = realDocument
    if (previousObserver === undefined) delete globalThis.ResizeObserver
    else globalThis.ResizeObserver = previousObserver
  }
})

test('a missing Host simple flag falls back to the local thresholds', async () => {
  const { store } = fixture()
  const now = Date.now()
  store.simple = {}
  const progress = {
    ...fixture().progress, turn: 5, percent: -1, source: 'none', modelPercent: -1,
    milestone: '', next: '', done: false, startedAt: now - 20_000, updatedAt: 0,
    tools: 0, taskChars: 30, replyChars: 12,
  }
  const { render } = await loadDock(store, { byId: {}, projectionsBySession: {} }, progress)
  assert.match(textOf(render()), /简单任务/)
  assert.equal(byClass(render(), 'dtp-track').length, 0)
})

test('an explicit Host simple=false overrides the local fallback', async () => {
  const { store } = fixture()
  const now = Date.now()
  store.simple = { 'session-1': { turn: 5, simple: false } }
  const progress = {
    ...fixture().progress, turn: 5, percent: -1, source: 'none', modelPercent: -1,
    milestone: '', next: '', done: false, startedAt: now - 20_000, updatedAt: 0,
    tools: 0, taskChars: 30, replyChars: 12,
  }
  const { render } = await loadDock(store, { byId: {}, projectionsBySession: {} }, progress)
  assert.doesNotMatch(textOf(render()), /简单任务/)
})

test('an early-ended rail keeps historical nodes at or behind the real fill', async () => {
  const { progress, store } = fixture()
  const now = Date.now()
  store.rails['session-1'].steps = [
    { label: '旧高值', percent: 60, phase: 'execute', at: now - 50_000, endedAt: now - 40_000, durationMs: 10_000, seq: 0 },
    { label: '最后估计', percent: 42, phase: 'execute', at: now - 40_000, endedAt: 0, durationMs: 0, seq: 1 },
  ]
  let current = { ...progress, modelPercent: 60, percent: 60, source: 'model', done: false, startedAt: now - 60_000, updatedAt: now - 10_000 }
  const realWindow = globalThis.window
  const realDocument = globalThis.document
  let dispose = () => {}
  try {
    const loaded = await loadDock(store, undefined, () => current, { effects: true })
    dispose = loaded.unmount
    loaded.render()
    loaded.flushEffects()
    current = { ...current, percent: 42, done: true, endedEarly: true, updatedAt: now }
    const tree = loaded.render()
    assert.equal(byClass(tree, 'dtp-fill')[0].props.style.width, '42%')
    assert.deepEqual(byClass(tree, 'dtp-node').map(node => node.props.style.left), ['42%'])
    loaded.flushEffects()
  } finally {
    dispose()
    globalThis.window = realWindow
    globalThis.document = realDocument
  }
})

test('current nodes and fill agree at both zero and one hundred percent', async () => {
  const { progress, store } = fixture()
  const zero = await loadDock(store, undefined, { ...progress, percent: 0, milestone: '起点' })
  let tree = zero.render()
  assert.equal(byClass(tree, 'dtp-node-current')[0].props.style.left, '0%')
  assert.equal(byClass(tree, 'dtp-fill')[0].props.style.width, '0%')
  const hundred = await loadDock(store, undefined, { ...progress, percent: 100, milestone: '终点' })
  tree = hundred.render()
  assert.equal(byClass(tree, 'dtp-node-current')[0].props.style.left, '100%')
  assert.equal(byClass(tree, 'dtp-fill')[0].props.style.width, '100%')
})

test('judgement polling requests only the subscribed session rails', async () => {
  const { progress, store } = fixture()
  const urls = []
  const timers = []
  const previousFetch = globalThis.fetch
  const previousSetInterval = globalThis.setInterval
  const previousClearInterval = globalThis.clearInterval
  const realWindow = globalThis.window
  const realDocument = globalThis.document
  let dispose = () => {}
  globalThis.fetch = async url => {
    urls.push(String(url))
    return { ok: true, json: async () => ({ ok: true, value: { sessions: {}, rails: {}, simple: {}, style: null, version: '' } }) }
  }
  globalThis.setInterval = (callback, ms) => {
    const timer = { callback, ms, cleared: false }
    timers.push(timer)
    return timer
  }
  globalThis.clearInterval = timer => { timer.cleared = true }
  try {
    const loaded = await loadDock(store, undefined, progress, { effects: true, subscribe: true })
    dispose = loaded.unmount
    loaded.render()
    loaded.flushEffects()
    await new Promise(resolve => setImmediate(resolve))
    const judgeUrls = urls.filter(url => url.includes('/api/dsh-task-progress/judgements'))
    assert.ok(judgeUrls.length > 0)
    assert.ok(judgeUrls[0].includes('session=session-1'), judgeUrls[0])
    assert.ok(!judgeUrls[0].includes('session=other'))
    loaded.unmount()
    assert.equal(timers.find(timer => timer.ms === 2000)?.cleared, true)
  } finally {
    dispose()
    globalThis.fetch = previousFetch
    globalThis.setInterval = previousSetInterval
    globalThis.clearInterval = previousClearInterval
    globalThis.window = realWindow
    globalThis.document = realDocument
  }
})

test('the Settings floating live card includes the next step', async () => {
  const { store } = fixture()
  const makeEl = tag => ({
    tag, style: {}, attrs: {}, children: [], textContent: '', offsetWidth: 180, offsetHeight: 60,
    setAttribute(name, value) { this.attrs[name] = value },
    appendChild(child) { this.children.push(child); return child },
  })
  const body = makeEl('body')
  const realDocument = globalThis.document
  const realWindow = globalThis.window
  try {
    const { renderSettings } = await loadDock(store)
    globalThis.document = { body, documentElement: { lang: 'zh-CN' }, visibilityState: 'visible', createElement: tag => makeEl(tag) }
    globalThis.window.addEventListener = () => {}
    globalThis.window.removeEventListener = () => {}
    const tree = renderSettings()
    const target = { getBoundingClientRect: () => ({ left: 100, top: 100, width: 10, height: 10, right: 110, bottom: 110 }) }
    byClass(tree, 'dtp-node')[1].props.onMouseEnter({ currentTarget: target })
    const card = body.children.find(child => child.attrs?.role === 'tooltip')
    const text = JSON.stringify(card.children.map(child => child.textContent ?? ''))
    assert.match(text, /下一步：检查节点详情卡/)
    assert.equal(card.style.background, '#fff', 'preview floating card uses the v0.8.0 fallback surface')
    assert.equal(card.style.backdropFilter, 'none', 'preview floating card has no backdrop blur')
    byClass(tree, 'dtp-node')[1].props.onMouseLeave()
  } finally {
    globalThis.document = realDocument
    globalThis.window = realWindow
  }
})

test('the sidebar exposes total and per-node tokens with expandable prompt and report details', async () => {
  const { store } = fixture()
  const usage = (input, output, estimated = false) => ({ input, output, total: input + output, estimated })
  store.diagnostics = {
    'session-1': {
      turn: 4,
      total: { input: 180, output: 70, total: 250, estimated: true },
      calls: 2,
      budgetExhausted: true,
      nodes: {
        '0': { ...usage(80, 30), calls: 1 },
        '1': { ...usage(100, 40, true), calls: 1 },
      },
      events: [
        { id: 1, nodeSeq: 0, status: 'ok', error: '', system: 'SYSTEM-0', prompt: '{"t":"修复插件"}', raw: '{"p":15}', judgement: { percent: 15, phase: 'plan' }, usage: usage(80, 30) },
        { id: 2, nodeSeq: 1, status: 'ok', error: '', system: 'SYSTEM-1', prompt: '{"t":"验证插件"}', raw: '{"p":40}', judgement: { percent: 40, phase: 'execute' }, usage: usage(100, 40, true) },
        { id: 3, nodeSeq: null, status: 'error', error: 'unassigned', system: 'SYSTEM-UNASSIGNED', prompt: '', raw: '', judgement: null, usage: usage(0, 0, true) },
      ],
    },
  }
  const { renderPanel } = await loadDock(store, undefined, undefined, { debug: true })
  let tree = renderPanel()
  let text = textOf(tree)
  assert.match(text, /Token 250（本地估算）/)
  assert.match(text, /2 次评估/)
  assert.match(text, /本地诊断/)
  assert.match(text, /Token 预算已暂停旁路评估/)
  assert.match(text, /Token 110（实测）/)
  assert.match(text, /Token 140（本地估算）/)
  byClass(tree, 'dtp-card')[0].props.onClick()
  tree = renderPanel()
  const first = textOf(byClass(tree, 'dtp-card')[0])
  assert.match(first, /提交的 Prompt/)
  assert.match(first, /SYSTEM-0/)
  assert.match(first, /修复插件/)
  assert.match(first, /原始报告/)
  assert.match(first, /\{"p":15\}/)
  assert.match(first, /解析后的进度详情/)
  assert.match(first, /"percent": 15/)
  assert.doesNotMatch(first, /SYSTEM-UNASSIGNED/)
  const details = byClass(byClass(tree, 'dtp-card')[0], 'dtp-diag-event')[0]
  let stopped = false
  details.props.onClick({ stopPropagation() { stopped = true } })
  assert.equal(stopped, true, 'opening a prompt does not toggle the whole card')
  byClass(tree, 'dtp-card')[1].props.onClick()
  tree = renderPanel()
  assert.match(textOf(byClass(tree, 'dtp-card')[1]), /SYSTEM-1/, 'the live node can also expand diagnostics')
})

test('progress, enhanced steps and raw steps switch without losing original events', async () => {
  const { store } = fixture()
  const firstAt = store.rails['session-1'].steps[0].at
  const secondAt = store.rails['session-1'].steps[1].at
  store.workSteps = {
    'session-1': {
      turn: 4,
      steps: [
        { id: '4:0', type: 'tool/call', title: '读取代码', summary: '读取 steps.js', status: 'done', time: firstAt + 1_000, raw: { type: 'tool/call', data: { turn: 4, name: 'read' } } },
        { id: '4:1', type: 'tool/call', title: '修改代码', summary: '修改 steps.js', status: 'done', time: secondAt + 1_000, raw: { type: 'tool/call', data: { turn: 4, name: 'edit' } } },
      ],
    },
  }
  const { renderPanel } = await loadDock(store, undefined, undefined, { debug: true })
  let tree = renderPanel()
  assert.equal(byClass(tree, 'dtp-card').length, 2)
  const tabs = byClass(tree, 'dtp-panel-tab')
  assert.deepEqual(tabs.map(tab => textOf(tab)), ['进度', '增强步骤', '证据', '原始步骤'])
  tabs[3].props.onClick()
  tree = renderPanel()
  assert.equal(byClass(tree, 'dtp-card').length, 0, 'raw view replaces semantic cards')
  assert.equal(byClass(tree, 'dtp-work-step').length, 2)
  assert.match(textOf(tree), /原始事件直接来自 DSH 日志/)
  assert.match(textOf(tree), /"name": "read"/)
  byClass(tree, 'dtp-panel-tab')[1].props.onClick()
  tree = renderPanel()
  byClass(tree, 'dtp-card')[0].props.onClick()
  tree = renderPanel()
  const first = textOf(byClass(tree, 'dtp-card')[0])
  assert.match(first, /关联 1 步/)
  assert.match(first, /读取 steps.js/)
  assert.doesNotMatch(first, /修改 steps.js/, 'the second node timeline stays separate')
})

test('a newer projection hides the previous turn rail until Host catches up', async () => {
  const { progress, store } = fixture()
  store.diagnostics = {
    'session-1': { turn: 4, total: { input: 1, output: 1, total: 2, estimated: true }, calls: 1, events: [], nodes: {} },
  }
  store.workSteps = {
    'session-1': { turn: 4, steps: [{ id: 'old', title: '旧轮次动作', summary: '', status: 'done', time: 1, raw: { type: 'old' } }] },
  }
  const sessionState = {
    byId: {
      'session-1': { projectionValues: { taskProgress: { ...progress, turn: 5, percent: 0, milestone: '新轮次' } } },
    },
    projectionsBySession: {},
  }
  const { renderPanel } = await loadDock(store, sessionState, undefined, { debug: true })
  let tree = renderPanel()
  assert.match(textOf(tree), /本轮还没有节点记录/)
  assert.doesNotMatch(textOf(tree), /定位问题/)
  assert.doesNotMatch(textOf(tree), /评估 Token 2/)
  byClass(tree, 'dtp-panel-tab')[3].props.onClick()
  tree = renderPanel()
  assert.doesNotMatch(textOf(tree), /旧轮次动作/)
  assert.match(textOf(tree), /本轮还没有节点记录/)
  store.rails['session-1'] = {
    turn: 5, startedAt: progress.startedAt,
    steps: [{ label: '新轮次节点', percent: 0, phase: 'plan', at: Date.now(), endedAt: 0, durationMs: 0, seq: 0 }],
  }
  byClass(tree, 'dtp-panel-tab')[0].props.onClick()
  tree = renderPanel()
  assert.match(textOf(tree), /新轮次节点/)
  assert.doesNotMatch(textOf(tree), /定位问题/)
})

test('verified evidence drives progress while the estimate and acceptance details stay visible', async () => {
  const { progress, store } = fixture()
  store.evidence = {
    'session-1': {
      turn: 4, verifiedPercent: 50, planVersion: 'plan-v1', confidence: 'verified',
      current: { id: 'todo-verify', title: '验证修复' }, next: null,
      milestones: [
        { id: 'todo-implement', title: '实现修复', status: 'done', weight: 1, acceptance: '代码与状态测试完成', evidence: [{ id: 'e1', summary: '实现已提交', status: 'passed', at: Date.now() }] },
        { id: 'todo-verify', title: '验证修复', status: 'in_progress', weight: 1, acceptance: '全套回归通过', evidence: [{ id: 'e2', summary: 'npm test 104/104', status: 'passed', at: Date.now() }] },
      ],
    },
  }
  const sessionState = {
    byId: { 'session-1': { projectionValues: { taskProgress: progress } } },
    projectionsBySession: {},
  }
  const { render } = await loadDock(store, sessionState, progress)
  const { renderPanel } = await loadDock(store, sessionState, progress)
  let tree = render()
  assert.equal(textOf(byClass(tree, 'dtp-pct')[0]), '50%')
  assert.match(textOf(tree), /预计 40%/)
  tree = renderPanel()
  assert.match(textOf(tree), /已验证 50%/)
  assert.match(textOf(tree), /预计 40%/)
  byClass(tree, 'dtp-panel-tab')[2].props.onClick()
  tree = renderPanel()
  const text = textOf(tree)
  assert.match(text, /ID todo-implement/)
  assert.match(text, /代码与状态测试完成/)
  assert.ok(text.includes('npm test 104/104'))
  assert.match(text, /计划 plan-v1/)
  const completed = { ...progress, done: true, source: 'done', percent: 100 }
  let current = progress
  const realWindow = globalThis.window
  const realDocument = globalThis.document
  const completedDock = await loadDock(store, sessionState, () => current, { effects: true })
  try {
    completedDock.render()
    completedDock.flushEffects()
    current = completed
    assert.equal(textOf(byClass(completedDock.render(), 'dtp-pct')[0]), '100%', 'normal completion stays 100 even with incomplete verified evidence')
    completedDock.flushEffects()
  } finally {
    completedDock.unmount()
    globalThis.window = realWindow
    globalThis.document = realDocument
  }
})

test('Settings enables local diagnostics and shows the current version changelog', async () => {
  const { store } = fixture()
  store.version = '0.10.2'
  store.previousVersion = '0.8.2'
  store.changelog = '## [0.10.2]\n\n### Fixed\n- DSH 0.3.0-rc.2 compatibility'
  store.changelogZh = '## [0.10.2]\n\n### 修复\n- 适配 DSH 0.3.0-rc.2'
  store.diagnostics = {
    'session-1': { turn: 4, total: { input: 2, output: 2, total: 4, estimated: true }, calls: 1, events: [], nodes: {} },
  }
  store.workSteps = {
    'session-1': { turn: 4, steps: [{ id: 'raw-tool', type: 'tool/call', title: '调用 bash', summary: 'npm test', status: 'done', time: Date.now(), raw: { type: 'tool/call', data: { turn: 4, name: 'bash' } } }] },
  }
  const { renderPanel, renderSettings, resetHooks } = await loadDock(store)
  let settings = renderSettings()
  assert.match(textOf(settings), /更新日志/)
  assert.doesNotMatch(textOf(settings), /相比.*npm 已发布版本|新增功能与修复/)
  assert.equal(byClass(settings, 'dtp-set-changelog').length, 0, 'the changelog starts collapsed')
  let changelogToggle = byClass(settings, 'dtp-changelog-toggle')[0]
  assert.equal(changelogToggle.props['aria-expanded'], false)
  assert.match(textOf(changelogToggle), /展开更新日志/)
  changelogToggle.props.onClick()
  settings = renderSettings()
  assert.equal(byClass(settings, 'dtp-set-changelog').length, 1)
  assert.match(textOf(settings), /适配 DSH 0\.3\.0-rc\.2/)
  assert.doesNotMatch(textOf(settings), /DSH 0\.3\.0-rc\.2 compatibility/)
  changelogToggle = byClass(settings, 'dtp-changelog-toggle')[0]
  assert.equal(changelogToggle.props['aria-expanded'], true)
  assert.match(textOf(changelogToggle), /收起更新日志/)
  changelogToggle.props.onClick()
  settings = renderSettings()
  assert.equal(byClass(settings, 'dtp-set-changelog').length, 0, 'the changelog can be collapsed again')
  const debugSwitch = byClass(settings, 'dtp-debug-switch')[0]
  resetHooks()
  let panel = renderPanel()
  assert.equal(byClass(panel, 'dtp-panel-tab').length, 3, 'raw tool events are hidden by default')
  assert.equal(byClass(panel, 'dtp-diag').length, 0)
  assert.doesNotMatch(textOf(panel), /评估 Token 4/)
  if (typeof debugSwitch.props.onChange === 'function') debugSwitch.props.onChange(true)
  else debugSwitch.props.onClick()
  panel = renderPanel()
  assert.equal(byClass(panel, 'dtp-panel-tab').length, 4)
  assert.match(textOf(panel), /评估 Token 4/)
  byClass(panel, 'dtp-panel-tab')[3].props.onClick()
  panel = renderPanel()
  assert.match(textOf(panel), /调用 bash/)
  assert.match(textOf(panel), /"name": "bash"/)
})

test('the changelog follows the active DSH locale and uses English outside Chinese', async () => {
  const { store } = fixture()
  store.version = '0.10.2'
  store.previousVersion = '0.8.2'
  store.changelog = 'EN-CHANGELOG-CONTENT'
  store.changelogZh = '中文更新日志内容'
  const { renderSettings, setLocale } = await loadDock(store, undefined, undefined, { locale: 'zh' })
  let settings = renderSettings()
  byClass(settings, 'dtp-changelog-toggle')[0].props.onClick()
  settings = renderSettings()
  assert.match(textOf(settings), /中文更新日志内容/)
  assert.doesNotMatch(textOf(settings), /EN-CHANGELOG-CONTENT/)

  setLocale('en')
  settings = renderSettings()
  assert.match(textOf(settings), /EN-CHANGELOG-CONTENT/)
  assert.doesNotMatch(textOf(settings), /中文更新日志内容/)

  setLocale('ja')
  settings = renderSettings()
  assert.match(textOf(settings), /EN-CHANGELOG-CONTENT/, 'other languages use the English changelog')
  assert.doesNotMatch(textOf(settings), /中文更新日志内容/)

  setLocale('zh-CN')
  settings = renderSettings()
  assert.match(textOf(settings), /中文更新日志内容/, 'Chinese locale variants use the Chinese changelog')
  assert.doesNotMatch(textOf(settings), /EN-CHANGELOG-CONTENT/)

  store.changelogZh = ''
  assert.match(textOf(renderSettings()), /EN-CHANGELOG-CONTENT/, 'a missing Chinese section falls back to English')
})

test('Settings shows the short Host changelog summary before the full release notes', async () => {
  const { store } = fixture()
  store.version = '0.10.2'
  store.changelog = 'FULL-ENGLISH-CHANGELOG'
  store.changelogZh = '完整中文更新日志'
  store.changelogSummary = 'SHORT-ENGLISH-SUMMARY'
  store.changelogSummaryZh = '精简中文更新总结'
  const { renderSettings, setLocale } = await loadDock(store, undefined, undefined, { locale: 'zh' })
  let settings = renderSettings()
  byClass(settings, 'dtp-changelog-toggle')[0].props.onClick()
  settings = renderSettings()
  assert.match(textOf(settings), /精简中文更新总结/)
  assert.doesNotMatch(textOf(settings), /完整中文更新日志|FULL-ENGLISH-CHANGELOG/)

  setLocale('en')
  settings = renderSettings()
  assert.match(textOf(settings), /SHORT-ENGLISH-SUMMARY/)
  assert.doesNotMatch(textOf(settings), /FULL-ENGLISH-CHANGELOG/)

  setLocale('ja')
  assert.match(textOf(renderSettings()), /SHORT-ENGLISH-SUMMARY/, 'other languages show the English summary')
})

test('a stale response cannot overwrite a newer session subscription', async () => {
  const { progress, store } = fixture()
  let watched = 'session-A'
  const pending = []
  const timers = []
  const previousFetch = globalThis.fetch
  const previousSetInterval = globalThis.setInterval
  const previousClearInterval = globalThis.clearInterval
  const realWindow = globalThis.window
  const realDocument = globalThis.document
  let dispose = () => {}
  const responseFor = sessionId => ({
    ok: true,
    json: async () => ({
      ok: true,
      value: {
        sessions: {}, simple: {}, style: null, version: '',
        rails: { [sessionId]: { turn: 4, startedAt: 1, steps: [{ label: sessionId, percent: 10, phase: 'execute', at: 1, endedAt: 2, durationMs: 1, seq: 0 }] } },
      },
    }),
  })
  globalThis.fetch = url => {
    const text = String(url)
    if (!text.includes('/api/dsh-task-progress/judgements')) {
      return Promise.resolve({ ok: true, json: async () => ({ ok: true, value: {} }) })
    }
    return new Promise(resolve => pending.push({ url: text, resolve: () => resolve(responseFor(text.includes('session-A') ? 'session-A' : 'session-B')) }))
  }
  globalThis.setInterval = (callback, ms) => {
    const timer = { callback, ms, cleared: false }
    timers.push(timer)
    return timer
  }
  globalThis.clearInterval = timer => { timer.cleared = true }
  const flush = async () => { for (let index = 0; index < 8; index += 1) await new Promise(resolve => setImmediate(resolve)) }
  try {
    const loaded = await loadDock(store, undefined, progress, {
      effects: true, subscribe: true, realJudgements: true, sessionId: () => watched,
    })
    dispose = loaded.unmount
    loaded.render()
    loaded.flushEffects()
    assert.equal(pending.length, 1)
    assert.ok(pending[0].url.includes('session=session-A'))
    watched = 'session-B'
    loaded.render()
    loaded.flushEffects()
    pending[0].resolve()
    await flush()
    loaded.render()
    assert.deepEqual(loaded.judgementSnapshot().rails, {}, 'old A response is discarded after switching to B')
    const b = pending.find(item => item.url.includes('session=session-B'))
    assert.ok(b, 'the newer B subscription polls after the stale response')
    b.resolve()
    await flush()
    loaded.render()
    assert.ok(loaded.judgementSnapshot().rails['session-B'])
    assert.equal(loaded.judgementSnapshot().rails['session-A'], undefined)
    loaded.unmount()
  } finally {
    dispose()
    globalThis.fetch = previousFetch
    globalThis.setInterval = previousSetInterval
    globalThis.clearInterval = previousClearInterval
    globalThis.window = realWindow
    globalThis.document = realDocument
  }
})
