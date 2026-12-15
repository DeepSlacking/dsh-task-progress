import assert from 'node:assert/strict'
import test from 'node:test'

import { apply } from '../index.js'

async function flushSweep() {
  for (let index = 0; index < 8; index += 1) {
    await new Promise(resolve => setImmediate(resolve))
  }
}

async function makeHost(t, { config = {}, state, responses = [], usage = undefined, extraEvents = [] } = {}) {
  let currentState = state
  let now = 1_800_000_000_000
  let timerCallback
  const routes = new Map()
  let projectionSpec
  let judgeCalls = 0
  const listeners = new Map()
  t.mock.method(Date, 'now', () => now)
  t.mock.method(globalThis, 'setInterval', (callback, ms) => {
    if (ms === 4_000) timerCallback = callback
    return { callback, ms }
  })
  const session = {
    id: 's1',
    snapshotEvents: () => [
      { type: 'turn/start', time: currentState.startedAt, data: { turn: 1 } },
      { type: 'user/message', time: currentState.startedAt + 10, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '修复插件' }] } },
      { type: 'request/header', time: currentState.startedAt + 20, data: { header: { config: { provider: 'p', model: 'm' } } } },
      ...extraEvents,
    ],
  }
  const agent = { id: session.id, session }
  const llm = {
    async prepareCall() {
      const response = responses[Math.min(judgeCalls, Math.max(0, responses.length - 1))] ?? 'not json'
      judgeCalls += 1
      return {
        config: {},
        async *stream() {
          yield { type: 'text-delta', text: response }
          yield { type: 'finish', reason: { kind: 'completed' }, ...(usage !== undefined ? { usage } : {}) }
        },
      }
    },
  }
  const webServer = {
    register(spec) {
      routes.set(spec.path, spec)
      return () => {}
    },
  }
  const tools = {
    included: undefined,
    include(registry) {
      tools.included = registry
      return () => {}
    },
  }
  const ctx = {
    sessionProjections: {
      async register(spec) {
        projectionSpec = spec
        return { stateOf: () => currentState }
      },
    },
    tools,
    agents: {
      list: () => [agent],
      get: id => id === session.id ? agent : undefined,
    },
    effect(fn) {
      const cleanup = fn()
      return typeof cleanup === 'function' ? cleanup : () => {}
    },
    on(name, listener) {
      if (!listeners.has(name)) listeners.set(name, [])
      listeners.get(name).push(listener)
      return () => {}
    },
    inject(names, register) {
      const effect = fn => fn()
      if (names[0] === 'sessions') return register({ sessions: { list: () => [session] }, llm, effect })
      if (names[0] === 'webServer') return register({ webServer, effect })
      throw new Error('unexpected inject: ' + names.join(','))
    },
  }
  await apply(ctx, { enableTool: false, ...config })
  assert.equal(typeof timerCallback, 'function')
  assert.equal(routes.size, 2)
  return {
    projectionSpec,
    agent,
    tools,
    routes,
    listeners,
    judgeCalls: () => judgeCalls,
    setState(next) { currentState = next },
    async sweep() {
      timerCallback()
      await flushSweep()
    },
    advance(ms) { now += ms },
    emit(name, ...args) {
      for (const listener of listeners.get(name) ?? []) listener(...args)
    },
    call(route, { method = 'GET', url = route, peer = ownerPeer, body } = {}) {
      let status = 0
      let responseBody = ''
      const spec = routes.get(route)
      assert.ok(spec, 'registered route ' + route)
      spec.handler(
        {
          url,
          method,
          setEncoding: () => {},
          on(event, listener) {
            if (event === 'data') listener(body ?? '')
            if (event === 'end' && body !== undefined) listener()
          },
        },
        {
          writeHead(code) { status = code },
          end(text) { responseBody = text ?? '' },
        },
        peer,
      )
      return { status, body: responseBody === '' ? undefined : JSON.parse(responseBody) }
    },
    request(query = '', peer = ownerPeer) {
      const result = this.call('/api/dsh-task-progress/judgements', {
        url: '/api/dsh-task-progress/judgements' + query,
        peer,
      })
      assert.equal(result.status, 200)
      return result.body.value
    },
  }
}

const ownerPeer = { principal: { kind: 'owner' } }
const viewerPeer = { principal: { kind: 'share-viewer' } }

function baseState(now = 1_800_000_000_000) {
  return {
    v: 5, turn: 1, step: 1, modelPercent: -1, percent: -1, source: 'none', phase: 'execute',
    milestone: '执行工具', next: '', etaMin: 0, revised: false, todoDone: 0, todoTotal: 0,
    tools: 1, toolResults: 0, taskChars: 4, replyChars: 0, done: false, endedEarly: false,
    startedAt: now - 10_000, updatedAt: now - 10_000,
  }
}

test('an unusable judgement is not marked as evaluated and retries after backoff', async (t) => {
  const host = await makeHost(t, { state: baseState(), responses: ['not json'] })
  await host.sweep()
  assert.equal(host.judgeCalls(), 1)
  host.advance(61_000)
  await host.sweep()
  assert.equal(host.judgeCalls(), 2, 'the same activity retries because no result was saved')
  const diagnostic = host.request('?session=s1').diagnostics.s1
  assert.equal(diagnostic.events.length, 2)
  assert.equal(diagnostic.events[0].status, 'invalid')
  assert.equal(diagnostic.total.estimated, true, 'missing provider usage is labelled as a local estimate')
  assert.ok(diagnostic.total.total > 0)
})

test('a saved judgement marks the activity and suppresses idle duplicate calls', async (t) => {
  const host = await makeHost(t, {
    state: baseState(),
    responses: ['{"p":50,"ph":"execute","m":"一半","n":"继续"}'],
  })
  await host.sweep()
  assert.equal(host.judgeCalls(), 1)
  host.advance(300_000)
  await host.sweep()
  assert.equal(host.judgeCalls(), 1)
})

test('judge=false still serves simple-task classification without evaluating', async (t) => {
  const now = 1_800_000_000_000
  const host = await makeHost(t, {
    config: { judge: false },
    state: { ...baseState(now), tools: 0, taskChars: 2, replyChars: 2, milestone: '', startedAt: now - 1_000, updatedAt: now },
  })
  await host.sweep()
  const value = host.request()
  assert.equal(value.simple.s1.simple, true)
  assert.equal(host.judgeCalls(), 0)
  assert.deepEqual(value.rails, {})
})

test('the route returns rails only for explicitly requested sessions and uses projection v5', async (t) => {
  const now = 1_800_000_000_000
  const host = await makeHost(t, {
    state: {
      ...baseState(now), modelPercent: 40, percent: 40, source: 'model', milestone: '执行中',
      startedAt: now - 10_000, updatedAt: now,
    },
  })
  assert.equal(host.projectionSpec.stateVersion, 5)
  assert.match(host.request().changelog, /0\.10\.2/)
  assert.match(host.request().changelog, /DSH 0\.3\.0-rc\.2/)
  assert.match(host.request().changelogZh, /0\.10\.2/)
  assert.match(host.request().changelogZh, /适配 DSH 0\.3\.0-rc\.2/)
  assert.match(host.request().changelogZh, /更新日志默认收起/)
  assert.equal(host.request().previousVersion, '0.8.2')
  assert.match(host.request().changelog, /work-steps and progress view/)
  assert.match(host.request().changelogZh, /增强工作步骤与进度视图/)
  assert.match(host.request().changelog, /Evidence ledger and stable IDs/)
  assert.match(host.request().changelogZh, /证据账本与稳定 ID/)
  assert.match(host.request().changelogZh, /本地调试诊断/)
  assert.match(host.request().changelogZh, /tokenBudget: 90000/)
  assert.match(host.request().changelogZh, /最近 4 条工具结果/)
  assert.match(host.request().changelogSummary, /More trustworthy progress/)
  assert.match(host.request().changelogSummaryZh, /进度更可信/)
  assert.match(host.request().changelogSummaryZh, /本地调试诊断/)
  assert.ok(host.request().changelogSummaryZh.length < host.request().changelogZh.length)
  await host.sweep()
  assert.deepEqual(host.request().rails, {}, 'no session parameter means no node details')
  assert.equal(host.request('?session=s1').rails.s1.steps.length, 1)
  assert.deepEqual(host.request('?session=other').rails, {})
  assert.deepEqual(Object.keys(host.request('?session=s1&session=s1').rails), ['s1'])
  assert.deepEqual(host.request().diagnostics, {}, 'diagnostics also stay session-scoped')
  assert.deepEqual(host.request().workSteps, {}, 'raw steps also stay session-scoped')
  assert.deepEqual(host.request().evidence, {}, 'evidence also stays session-scoped')
  assert.ok(host.request('?session=s1').workSteps.s1.steps.length >= 3)
  assert.equal(host.request('?session=s1').workSteps.s1.turn, 1)
})

test('diagnostics attach actual usage, prompt, raw report and parsed progress to the node', async (t) => {
  const host = await makeHost(t, {
    state: baseState(),
    responses: ['{"p":50,"ph":"execute","m":"一半","n":"继续"}'],
    usage: { inputTokens: 123, outputTokens: 45, totalTokens: 168 },
  })
  await host.sweep()
  const diagnostic = host.request('?session=s1').diagnostics.s1
  assert.equal(diagnostic.total.total, 168)
  assert.equal(diagnostic.total.estimated, false)
  assert.equal(diagnostic.calls, 1)
  assert.equal(diagnostic.nodes['0'].total, 168)
  assert.equal(diagnostic.nodes['0'].calls, 1)
  const event = diagnostic.events[0]
  assert.equal(event.nodeSeq, 0)
  assert.ok(event.prompt.includes('"t":"修复插件"'))
  assert.equal(event.raw, '{"p":50,"ph":"execute","m":"一半","n":"继续"}')
  assert.equal(event.judgement.percent, 50)
  assert.equal(event.judgement.phase, 'execute')
  assert.equal(event.status, 'ok')
})

test('the current-turn token budget blocks the model call but keeps the rail alive', async (t) => {
  const host = await makeHost(t, { config: { tokenBudget: 100 }, state: baseState() })
  await host.sweep()
  assert.equal(host.judgeCalls(), 0)
  assert.equal(host.request('?session=s1').diagnostics.s1.budgetExhausted, true)
  assert.ok(host.request('?session=s1').rails.s1.steps.length > 0)
})

test('a verifiable todo plan drives the rail without any side-channel model call', async (t) => {
  const now = 1_800_000_000_000
  const initial = { ...baseState(now), source: 'todo', percent: 50, todoDone: 1, todoTotal: 2, updatedAt: now }
  const host = await makeHost(t, {
    state: initial,
    extraEvents: [
      { type: 'todo/write', time: now - 1_000, data: { turn: 1, todos: [
        { content: '实现修复', status: 'completed' },
        { content: '验证修复', status: 'in_progress' },
      ] } },
    ],
  })
  await host.sweep()
  assert.equal(host.judgeCalls(), 0)
  const value = host.request('?session=s1')
  assert.equal(value.evidence.s1.verifiedPercent, 50)
  assert.equal(value.evidence.s1.current.title, '验证修复')
  assert.equal(value.rails.s1.steps.at(-1).label, '验证修复')
  assert.equal(value.rails.s1.steps.at(-1).percent, 50)
})

test('a todo transition is handled locally while a later tool result can still be evaluated', async (t) => {
  const now = 1_800_000_000_000
  const initial = {
    ...baseState(now), source: 'todo', percent: 50, todoDone: 1, todoTotal: 2, updatedAt: now,
  }
  const host = await makeHost(t, { state: initial, responses: ['{"p":50,"ph":"execute","m":"一半","n":"继续"}'] })
  await host.sweep()
  assert.equal(host.judgeCalls(), 0, 'the deterministic todo transition needs no model')
  host.setState({ ...initial, toolResults: 1 })
  await host.sweep()
  assert.equal(host.judgeCalls(), 1, 'the later tool result is a different evidence kind')
})

test('report_progress uses the per-Agent registry and follows the step gate', async (t) => {
  const now = 1_800_000_000_000
  const host = await makeHost(t, {
    config: { enableTool: true, minStep: 2 },
    state: { ...baseState(now), step: 0 },
  })
  assert.ok(host.tools.included, 'the registry is included in ctx.tools')
  assert.equal(host.tools.included.get('report_progress')?.name, 'report_progress', 'the catalog view lists the tool')
  assert.equal(host.tools.included.get('report_progress', host.agent), undefined, 'the first step is before minStep 2')

  // DSH captures the next step's tools before appending its step/start. After
  // step 1 has started, the folded step is 1 and the capture for step 2 must
  // already see the tool.
  host.setState({ ...baseState(now), step: 1 })
  host.emit('session/event', host.agent.session, { type: 'step/start' })
  assert.equal(host.tools.included.get('report_progress', host.agent)?.name, 'report_progress')

  const freshAgent = { id: 's2', session: { id: 's2', snapshotEvents: () => [] } }
  host.emit('agent/created', { agent: freshAgent })
  assert.equal(host.tools.included.get('report_progress', freshAgent)?.name, 'report_progress')
})

test('report_progress is available for the first captured step by default', async (t) => {
  const host = await makeHost(t, {
    config: { enableTool: true },
    state: { ...baseState(), step: 0 },
  })
  assert.equal(host.tools.included.get('report_progress', host.agent)?.name, 'report_progress')
})

test('the plugin routes use required admission and only admit the owner Peer', async (t) => {
  const host = await makeHost(t, { state: baseState() })
  const judgementRoute = '/api/dsh-task-progress/judgements'
  const settingsRoute = '/api/dsh-task-progress/settings'
  for (const route of [judgementRoute, settingsRoute]) {
    assert.equal(host.routes.get(route)?.auth, 'required')
  }

  const viewer = host.call(judgementRoute, { peer: viewerPeer })
  assert.equal(viewer.status, 403)
  assert.deepEqual(viewer.body, { ok: false })
  assert.equal(host.call(judgementRoute, { peer: null }).status, 403)

  const viewerSettings = host.call(settingsRoute, {
    method: 'POST', body: '{"mode":"off"}', peer: viewerPeer,
  })
  assert.equal(viewerSettings.status, 403)
  assert.deepEqual(viewerSettings.body, { ok: false })

  assert.ok(host.request('?session=s1'))
  const ownerSettings = host.call(settingsRoute, {
    method: 'POST', body: '{"mode":"off"}', peer: ownerPeer,
  })
  assert.equal(ownerSettings.status, 200)
  assert.deepEqual(ownerSettings.body, { ok: true })
})
