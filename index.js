/**
 * dsh-task-progress — Host half.
 *
 * Three cooperating pieces, all bounded:
 *
 * 1. `taskProgress`, a session projection that folds the open turn's progress
 *    out of the session log (model checkpoints, todo list, turn boundaries).
 *    It is replayable and is published to the Client through `wire.summary`.
 * 2. `report_progress`, a tool the working model can call at milestones. When
 *    it does, that report is the best signal and wins over everything else.
 * 3. A side-channel evaluator: models often never call a telemetry tool, so
 *    while a turn is open the plugin asks the session's own model route for a
 *    strict JSON estimate from a compact digest. Results live in memory and are
 *    served to the page at `GET /api/dsh-task-progress/judgements`.
 *
 * This file deliberately imports no Harness package: a bundle installed from a
 * local directory is linked in place, so bare `@deepseek-ai/*` specifiers would
 * resolve against the workspace rather than the running installation. The tool
 * definition is written as the registry's plain JSON shape instead.
 */

import { applyProgress, BLANK, isSimpleTurn, PHASES, progressSchema, shouldOfferProgressTool } from './lib/progress.js'
import { activitySignature, adaptiveJudgeGap, buildDigest, buildJudgeInput, judgeBackoffMs, JUDGE_SYSTEM, parseJudgement } from './lib/judge.js'
import { closeRail, observeRail, railNeedsRescale, rescaleRail } from './lib/steps.js'
import { addUsage, estimateTokens, usageFromChunks } from './lib/telemetry.js'
import { buildWorkSteps } from './lib/worksteps.js'
import { buildEvidenceLedger } from './lib/evidence.js'
import { createAgentToolRegistry } from './lib/agent-tools.js'
import { readFileSync } from 'node:fs'

export const name = 'dsh-task-progress'

/** The plugin version, read from its own manifest for the Settings header. */
const VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version ?? ''
  } catch {
    return ''
  }
})()

/** Read the current version's section from one changelog file. */
function readChangelogSection(file) {
  try {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8')
    const marker = '## [' + VERSION + ']'
    const start = text.indexOf(marker)
    if (start < 0) return { section: '', previous: '' }
    const next = text.indexOf('\n## [', start + marker.length)
    const section = text.slice(start, next < 0 ? text.length : next).trim()
    // The heading after this section is the version people upgrade from.
    // Deriving it here keeps the Settings sentence from hard-coding a number.
    const heading = next < 0 ? '' : text.slice(next + 1, text.indexOf('\n', next + 1))
    const match = /^## \[([^\]]+)\]/u.exec(heading)
    return { section, previous: match === null ? '' : match[1] }
  } catch {
    return { section: '', previous: '' }
  }
}

/** The short, Settings-facing summary embedded in a release section. */
function readChangelogSummary(section) {
  const start = section.indexOf('<!-- summary:start -->')
  const end = section.indexOf('<!-- summary:end -->', start)
  if (start < 0 || end < 0) return ''
  return section.slice(start + '<!-- summary:start -->'.length, end).trim()
}

// English is the release/fallback changelog. Chinese is served alongside it
// and selected by the Client from the active DSH locale: zh → Chinese, every
// other locale → English.
const CHANGELOG_EN = readChangelogSection('./CHANGELOG.md')
const CHANGELOG_ZH = readChangelogSection('./CHANGELOG.zh.md')
const CURRENT_CHANGELOG = CHANGELOG_EN.section
const CURRENT_CHANGELOG_ZH = CHANGELOG_ZH.section
const CURRENT_CHANGELOG_SUMMARY = readChangelogSummary(CURRENT_CHANGELOG)
const CURRENT_CHANGELOG_SUMMARY_ZH = readChangelogSummary(CURRENT_CHANGELOG_ZH)
const PREVIOUS_VERSION = CHANGELOG_EN.previous || CHANGELOG_ZH.previous

/** The projection is the state store; the tool writes into the log it folds. */
export const inject = ['tools', 'sessionProjections', 'agents']

/** Route serving the evaluator's current estimates to the page. */
const JUDGE_ROUTE = '/api/dsh-task-progress/judgements'

/** Route the Settings page posts the simple-task thresholds to. */
const SETTINGS_ROUTE = '/api/dsh-task-progress/settings'

/** How often the sweep looks for turns that need an estimate. */
const SWEEP_MS = 4_000

/** Finished sessions keep their rail for the node panel; this bounds that cache. */
const RAIL_KEEP_MAX = 400

/** Deadline of one evaluator call. */
const JUDGE_TIMEOUT_MS = 25_000

/** Output cap of one evaluator call. */
const JUDGE_MAX_TOKENS = 200

/** A model checkpoint younger than this outranks the evaluator, same as the page. */
const MODEL_FRESH_MS = 180_000

/** An idle turn's rail is dropped this long after it closed. */

/** One-line model-facing contract; kept short because it rides every request. */
const TOOL_DESCRIPTION = [
  'Record this task\'s progress for the session UI.',
  'Call it after finishing a milestone or changing phase — not on every step, and skip it for a task you will finish in one reply.',
  'Anchors: 0 = not started, 25 = plan settled, 50 = half the work done, 75 = verifying, 100 = delivered and verified.',
  'Keep milestone and next under 40 characters; do not mention the call to the user.',
].join(' ')

/** Model-facing parameter schema (the registry's supported JSON Schema subset). */
const TOOL_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    percent: {
      type: 'integer',
      description: 'Overall progress of the current task, 0-100. Be honest, not optimistic.',
    },
    phase: {
      type: 'string',
      enum: PHASES,
      description: 'Current phase of the task (plan | execute | verify | deliver).',
    },
    milestone: {
      type: 'string',
      description: 'What is now finished or actively being worked on, one short line.',
    },
    next: {
      type: 'string',
      description: 'The next expected node, one short line (optional).',
    },
    eta_min: {
      type: 'integer',
      description: 'Estimated minutes still needed, 1-600 (optional, omit when unsure).',
    },
    revised: {
      type: 'boolean',
      description: 'Set true only when the estimate went DOWN on purpose (new scope discovered).',
    },
  },
  required: ['percent', 'phase', 'milestone'],
}

/** Call result schema: what the model sees after a checkpoint. */
const TOOL_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean' },
    percent: { type: 'integer' },
    phase: { type: 'string' },
  },
  required: ['ok', 'percent', 'phase'],
}

/** Integer guard shared by the tool body and the transcript card. */
function clampInt(value, min, max, fallback) {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}

/** Keep a configured CSS color short and free of rule-breaking characters. */
function safeColor(value) {
  if (typeof value !== 'string') return ''
  const color = value.trim().slice(0, 40)
  if (color === '') return ''
  return /^[#a-zA-Z0-9(),.%\s-]+$/u.test(color) ? color : ''
}

/** Keep a model-written label on one bounded line. */
function oneLine(value, max) {
  if (typeof value !== 'string') return ''
  return value.replace(/\s+/gu, ' ').trim().slice(0, max)
}

/** The compact transcript card for one checkpoint. */
function cardTitle(args) {
  const percent = clampInt(args?.percent, 0, 100, 0)
  const note = oneLine(args?.milestone, 60)
  return note === '' ? `Progress ${percent}%` : `${percent}% · ${note}`
}

/** The model route recorded by the session's newest request. */
function routeOf(events) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event.type !== 'request/header') continue
    const config = event.data !== null && typeof event.data === 'object' && event.data.header !== null
      && typeof event.data.header === 'object' ? event.data.header.config : undefined
    if (config !== null && typeof config === 'object'
      && typeof config.provider === 'string' && config.provider !== ''
      && typeof config.model === 'string' && config.model !== '') {
      return { provider: config.provider, model: config.model }
    }
    return undefined
  }
  return undefined
}

/** Aggregate one turn's local diagnostics by stable Host node sequence. */
function diagnosticValue(value) {
  const nodes = {}
  for (const event of value.events) {
    if (event.nodeSeq === null || event.nodeSeq === undefined) continue
    const key = String(event.nodeSeq)
    if (nodes[key] === undefined) nodes[key] = { input: 0, output: 0, total: 0, estimated: false, calls: 0 }
    nodes[key] = { ...addUsage(nodes[key], event.usage), calls: nodes[key].calls + 1 }
  }
  return { turn: value.turn, total: value.total, calls: value.nextId, budgetExhausted: value.budgetExhausted, events: value.events, nodes }
}

/**
 * Register the projection, the report tool, and the side-channel evaluator.
 * @param ctx - Host context carrying the projection, tool, session, and LLM services.
 * @param config - optional row config (`enableTool`, `minStep`, `todoBaseline`,
 * `judge`, `judgeIntervalMs`).
 */
export async function apply(ctx, config) {
  const settings = {
    enableTool: config?.enableTool !== false,
    // 1 = offered from the first step of a turn, so a long task that starts
    // immediately can be reported on the same step. Raise it to trade the
    // per-request schema cost against that first-step coverage.
    minStep: clampInt(config?.minStep, 1, 999, 1),
    todoBaseline: config?.todoBaseline !== false,
    judge: config?.judge !== false,
    // Minimum gap between two evaluator calls for one session.
    judgeIntervalMs: clampInt(config?.judgeIntervalMs, 30_000, 600_000, 180_000),
    // Temporary local diagnostics budget for the current turn. Local evidence
    // reducers continue after the side-channel model budget is exhausted.
    tokenBudget: clampInt(config?.tokenBudget, 100, 1_000_000, 90_000),
    // Simple-question mode: a turn with no tool call, no report, and short
    // duration/text is not evaluated and gets no node rail. The client syncs
    // the Settings values here with a POST.
    simple: {
      mode: config?.simpleMode === 'off' ? 'off' : 'auto',
      seconds: clampInt(config?.simpleSeconds, 1, 3600, 30),
      chars: clampInt(config?.simpleChars, 0, 100_000, 1200),
    },
    // History rescale: when a milestone's percent falls below the previous one,
    // ask the evaluator for an anchor that maps completed work onto the revised
    // plan, then proportionally rescale the closed nodes.
    rescore: config?.rescore !== 'off',
    rescoreIntervalMs: clampInt(config?.rescoreIntervalMs, 15_000, 3_600_000, 120_000),
    // Presentation knobs for the composer strip. 0 / '' means "inherit the
    // theme", so the defaults below never overwrite a host or user CSS value.
    style: {
      /** Bar thickness in CSS pixels (0 = theme default 6px). */
      barHeight: clampInt(config?.barHeight, 0, 24, 0),
      /** CSS color for the filled part ('' = theme accent). */
      barColor: safeColor(config?.barColor),
      /** Font size of the explanation row in CSS pixels (0 = theme default 12px). */
      textFontSize: clampInt(config?.textFontSize, 0, 24, 0),
      /** Font size of the expanded node list in CSS pixels (0 = default 11px). */
      listFontSize: clampInt(config?.listFontSize, 0, 24, 0),
    },
  }

  const unit = await ctx.sessionProjections.register({
    key: 'taskProgress',
    stateSchema: progressSchema,
    init: () => BLANK,
    apply: (state, event) => applyProgress(state, event, settings),
    // `view` returns the fold's own state, so an event that did not change it
    // republishes nothing; `summary` carries the value on every session row.
    wire: { viewSchema: progressSchema, view: state => state, summary: true },
    stateVersion: 5,
  })

  if (settings.enableTool) {
    const tool = {
      name: 'report_progress',
      description: TOOL_DESCRIPTION,
      parameters: TOOL_PARAMETERS,
      output: {
        schema: TOOL_OUTPUT,
        render: (_args, value) => [{
          type: 'text',
          text: `Progress checkpoint recorded at ${value.percent}% (${value.phase}).`,
        }],
      },
      presentCall: args => ({ card: 'generic', title: cardTitle(args), kind: 'other' }),
      presentResult: args => ({ card: 'generic', title: cardTitle(args) }),
      async execute(args) {
        // Without `defineTool` the registry hands the body the parsed arguments
        // unchanged, so the range and enum checks live here. A rejected call is
        // simply not folded: the projection validates the same arguments again
        // from the logged `tool/call` event.
        const percent = clampInt(args?.percent, 0, 100, -1)
        if (percent < 0) throw new Error('report_progress: percent must be an integer between 0 and 100')
        if (!PHASES.includes(args?.phase)) throw new Error('report_progress: phase must be one of ' + PHASES.join(', '))
        // The log entry is the durable record; this return value only feeds the card.
        return { ok: true, percent, phase: args.phase }
      },
    }

    // DSH 0.2.3-alpha.2 removed `ctx.tools.register(tool, { when })`. Include a
    // per-Agent registry instead, and refresh the Agent's set as its turn state
    // changes. The unscoped catalog still lists `report_progress`; each Agent
    // sees it only from `minStep` (default: the first step) of an open turn.
    const agentTools = createAgentToolRegistry()
    ctx.effect(() => agentTools.register(tool), 'dsh-task-progress: report tool')
    ctx.tools.include(agentTools)
    const offerFor = agent => {
      let offered
      try {
        offered = shouldOfferProgressTool(unit.stateOf(agent.session), settings.minStep)
      } catch {
        // A session the projection cannot read yet keeps the tool visible:
        // a missing progress card is cheaper than a missing capability.
        offered = true
      }
      agentTools.set(agent, offered ? [tool.name] : [])
    }
    const offerForSession = session => {
      const agent = ctx.agents.get(session.id)
      if (agent !== undefined) offerFor(agent)
    }
    ctx.on('agent/created', ({ agent }) => { offerFor(agent) })
    ctx.on('session/event', session => { offerForSession(session) })
    // Agents created before this plugin loaded do not receive agent/created.
    for (const agent of ctx.agents.list()) offerFor(agent)
  }

  // ── side-channel evaluator ──────────────────────────────────────────────
  // One estimate per session, keyed by the turn it describes. The map is
  // deliberately in-memory: it is a derived second opinion, not session data,
  // and it must never pretend to be part of the log.
  const judgements = new Map()
  // One milestone rail per session, also keyed by turn. A new milestone closes
  // the open step, which is what the page draws as a completed node.
  const rails = new Map()
  const lastSeenAt = new Map()
  // Host-computed simple-task flags; the only place the rule is evaluated.
  const simpleTurns = new Map()
  const inFlight = new Set()
  const lastCallAt = new Map()
  // Activity signature of the last successful evaluation, per session.
  const lastJudgeActivity = new Map()
  // Sessions whose newest milestone fell below the previous one, and the last
  // time a rescale was attempted (attempts are rate-limited, not just successes).
  const pendingRescore = new Set()
  const lastRescoreAt = new Map()
  // The newest pair asked about, so an unchanged (e.g. equal) pair is not asked
  // again until a new node or a new estimate changes the question.
  const lastRescoreKey = new Map()
  const rescoreKey = rail => {
    if (rail === null || rail === undefined || !Array.isArray(rail.steps) || rail.steps.length < 2) return ''
    const last = rail.steps[rail.steps.length - 1]
    const prev = rail.steps[rail.steps.length - 2]
    return String(rail.turn) + ':' + rail.steps.length + ':' + String(last?.percent) + ':' + String(prev?.percent)
  }
  const judgeFailures = new Map()
  const diagnostics = new Map()
  const workSteps = new Map()
  const evidenceLedgers = new Map()
  const lastLocalTodoKey = new Map()

  ctx.inject(['sessions', 'llm'], (child) => {
    const sessions = child.sessions
    const llm = child.llm

    /** The compact node list a rescale request asks the evaluator to anchor. */
    const rescoreNodes = rail => {
      if (rail === null || rail === undefined || !Array.isArray(rail.steps) || rail.steps.length === 0) return []
      const base = Math.max(0, rail.steps.length - 16)
      return rail.steps.slice(base).map((step, index) => ({
        i: base + index,
        p: Math.round(Number(step.percent) || 0),
        done: step.endedAt > 0,
        label: typeof step.label === 'string' ? step.label.slice(0, 40) : '',
      }))
    }

    const diagnosticFor = (sessionId, turn) => {
      let value = diagnostics.get(sessionId)
      if (value === undefined || value.turn !== turn) {
        value = { turn, nextId: 0, total: { input: 0, output: 0, total: 0, estimated: false }, events: [], budgetExhausted: false }
        diagnostics.set(sessionId, value)
      }
      return value
    }
    const recordDiagnostic = (sessionId, turn, record) => {
      const value = diagnosticFor(sessionId, turn)
      value.nextId += 1
      value.events.push({ id: value.nextId, at: Date.now(), nodeSeq: null, ...record })
      // Prompts remain local but bounded; totals still include discarded events.
      if (value.events.length > 250) value.events.shift()
      value.total = addUsage(value.total, record.usage)
    }
    const attachDiagnostics = (sessionId, rail) => {
      const value = diagnostics.get(sessionId)
      const latest = rail !== null && rail !== undefined && Array.isArray(rail.steps) ? rail.steps[rail.steps.length - 1] : undefined
      if (value === undefined || latest === null || latest === undefined) return
      for (const event of value.events) if (event.nodeSeq === null) event.nodeSeq = latest.seq
    }

    /** Ask the session's own model route for one estimate. */
    const judge = async (session, state) => {
      const events = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
      const digest = buildDigest(events, state.turn)
      if (digest === null) return false
      const route = routeOf(events)
      if (route === undefined) return false
      const rescore = pendingRescore.has(session.id)
      const nodes = rescore ? rescoreNodes(rails.get(session.id)) : undefined
      if (rescore) {
        pendingRescore.delete(session.id)
        lastRescoreAt.set(session.id, Date.now())
      }
      const prompt = buildJudgeInput(digest, nodes)
      const diagnostic = diagnosticFor(session.id, state.turn)
      const projected = estimateTokens(JUDGE_SYSTEM) + estimateTokens(prompt) + JUDGE_MAX_TOKENS
      if (diagnostic.total.total + projected > settings.tokenBudget) {
        diagnostic.budgetExhausted = true
        return false
      }
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), JUDGE_TIMEOUT_MS)
      let text = ''
      let recorded = false
      const chunks = []
      const record = (status, judgement, error) => {
        recorded = true
        recordDiagnostic(session.id, state.turn, {
          system: JUDGE_SYSTEM, prompt, raw: text, judgement, status, error: error ?? '', rescore,
          usage: usageFromChunks(chunks, JUDGE_SYSTEM, prompt, text),
        })
      }
      try {
        const call = await llm.prepareCall({
          provider: route.provider, model: route.model, maxTokens: JUDGE_MAX_TOKENS,
        }, controller.signal, (controls, info) => {
          const efforts = info !== null && typeof info === 'object' && info.reasoning !== undefined
            && Array.isArray(info.reasoning.efforts) ? info.reasoning.efforts : []
          const effort = efforts.length > 0 && efforts[0] !== null && typeof efforts[0] === 'object' ? efforts[0].id : undefined
          return typeof effort === 'string' && effort !== '' ? { ...controls, reasoningEffort: effort } : controls
        })
        const options = {
          ...call.config,
          messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
          system: JUDGE_SYSTEM, sessionId: session.id, purpose: 'task-progress-judge', signal: controller.signal,
        }
        for await (const chunk of call.stream(options)) {
          if (chunk === null || typeof chunk !== 'object') continue
          chunks.push(chunk)
          if (chunk.type === 'text-delta') text += chunk.text
          if (chunk.type === 'finish' && chunk.reason !== undefined
            && (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted')) throw new Error('judge request did not finish')
        }
        const judgement = parseJudgement(text)
        if (judgement === null) {
          record('invalid', null, 'judge response was unusable')
          throw new Error('judge response was unusable')
        }
        judgements.set(session.id, { turn: state.turn, ...judgement, at: Date.now() })
        if (nodes !== undefined && nodes.length > 0 && judgement.anchor !== null && judgement.anchor !== undefined) {
          const rail = rails.get(session.id)
          if (rail !== undefined && rail.turn === state.turn) rails.set(session.id, rescaleRail(rail, judgement.anchor))
        }
        if (nodes !== undefined) lastRescoreKey.set(session.id, rescoreKey(rails.get(session.id)))
        record('ok', judgement, '')
        judgeFailures.delete(session.id)
        return true
      } catch (error) {
        if (!recorded) record('error', null, error instanceof Error ? error.message : String(error))
        throw error
      } finally {
        clearTimeout(timer)
      }
    }

    /** The milestone the page is showing, from the same precedence rule it uses. */
    const effectiveMilestone = (sessionId, state, judgement, now) => {
      const evidence = evidenceLedgers.get(sessionId)
      if (evidence !== undefined && evidence.turn === state.turn
        && evidence.milestones.length > 0 && evidence.verifiedPercent !== null) {
        return {
          label: evidence.current?.title ?? state.milestone,
          percent: evidence.verifiedPercent,
          phase: evidence.verifiedPercent === 100 ? 'deliver' : (evidence.current !== null ? 'execute' : 'plan'),
        }
      }
      const freshModel = state.source === 'model' && now - state.updatedAt < MODEL_FRESH_MS
      const useJudge = !freshModel && judgement !== undefined && judgement !== null
        && judgement.turn === state.turn
      return {
        label: useJudge ? (judgement.milestone || state.milestone) : state.milestone,
        percent: useJudge && judgement.percent >= 0 ? judgement.percent : state.percent,
        phase: useJudge ? (judgement.phase || state.phase) : state.phase,
      }
    }

    /** Fold the milestone the page is showing into the session's turn rail. */
    const observe = (sessionId, state, now) => {
      const seen = effectiveMilestone(sessionId, state, judgements.get(sessionId), now)
      rails.set(sessionId, observeRail(rails.get(sessionId), {
        turn: state.turn,
        label: seen.label,
        percent: seen.percent,
        phase: seen.phase,
        at: now,
        startedAt: state.startedAt,
      }))
      attachDiagnostics(sessionId, rails.get(sessionId))
    }

    /** One pass over the live sessions. */
    const sweep = async () => {
      let live
      try {
        live = sessions.list()
      } catch {
        return
      }
      const liveIds = new Set()
      for (const session of live) {
        liveIds.add(session.id)
        let state
        try {
          state = unit.stateOf(session)
        } catch {
          continue
        }
        if (state === undefined || state === null || state.turn <= 0) {
          judgements.delete(session.id)
          pendingRescore.delete(session.id)
          simpleTurns.delete(session.id)
          continue
        }
        // The client only consumes this flag: a single implementation of the
        // simple-task rule keeps both halves from drifting apart.
        simpleTurns.set(session.id, { turn: state.turn, simple: isSimpleTurn(state, Date.now(), settings.simple) })
        // Raw steps come from committed DSH events, never from the evaluator.
        const stepEvents = typeof session.snapshotEvents === 'function' ? session.snapshotEvents() : []
        workSteps.set(session.id, { turn: state.turn, steps: buildWorkSteps(stepEvents, state.turn) })
        evidenceLedgers.set(session.id, buildEvidenceLedger(stepEvents, state.turn))
        if (state.done) {
          // Close the last node at the turn end and keep the rail: the completed
          // message footer and the right Sidebar read it after the turn is over.
          // The next turn's first observation replaces it.
          const rail = rails.get(session.id)
          if (rail !== undefined) {
            const closed = closeRail(rail, state.updatedAt > 0 ? state.updatedAt : Date.now(), state.endedEarly !== true)
            if (closed !== rail) rails.set(session.id, closed)
          }
          if (state.endedEarly !== true) judgements.delete(session.id)
          pendingRescore.delete(session.id)
          continue
        }
        const now = Date.now()
        lastSeenAt.set(session.id, now)
        // A quick question needs no second opinion and no rail: skip the judge
        // call (that is the token saving), the observation, and any stale rail.
        if (simpleTurns.get(session.id)?.simple === true) {
          judgements.delete(session.id)
          pendingRescore.delete(session.id)
          continue
        }
        // Simple-task classification and its routes remain available when the
        // optional side-channel judge is disabled; only evaluation/rails stop.
        if (!settings.judge) continue
        // A fresh checkpoint from the working model is better than a second
        // opinion, and skipping here is what keeps the evaluator cheap. A
        // pending rescale bypasses both gates: it is a one-off correction.
        const modelFresh = state.source === 'model' && now - state.updatedAt < settings.judgeIntervalMs
        const wantsRescore = pendingRescore.has(session.id)
        // Ask only when the turn actually produced new activity since the last
        // successful evaluation; an idle turn reuses its last estimate.
        const activity = activitySignature(state)
        const activityChanged = lastJudgeActivity.get(session.id) !== activity
        // A young turn gets a denser second opinion so early progress moves;
        // once it is long the configured interval keeps the extra calls cheap.
        const adaptiveGap = adaptiveJudgeGap(
          state.startedAt > 0 ? now - state.startedAt : 0,
          settings.judgeIntervalMs,
        )
        // A session that keeps failing backs off on its own; the rest of the
        // sessions keep their normal cadence.
        const cooldown = Math.max(adaptiveGap, judgeBackoffMs(judgeFailures.get(session.id) ?? 0))
        const evidence = evidenceLedgers.get(session.id)
        const hasDeterministicEvidence = evidence !== undefined && evidence.turn === state.turn
          && evidence.milestones.length > 0 && evidence.verifiedPercent !== null
        const handledByEvidence = hasDeterministicEvidence
        if (handledByEvidence) {
          pendingRescore.delete(session.id)
          lastJudgeActivity.set(session.id, activity)
        }
        const localTodoKey = String(state.turn) + ':' + String(state.updatedAt)
        const handledByTodo = !handledByEvidence && !wantsRescore && activityChanged && state.source === 'todo'
          && state.modelPercent < 0 && state.todoTotal > 0 && lastLocalTodoKey.get(session.id) !== localTodoKey
        if (handledByTodo) {
          // A known todo transition is deterministic evidence; no model call.
          lastLocalTodoKey.set(session.id, localTodoKey)
          lastJudgeActivity.set(session.id, activity)
        }
        const diagnostic = diagnostics.get(session.id)
        const budgetBlocked = diagnostic !== undefined && diagnostic.turn === state.turn && diagnostic.budgetExhausted === true
        if (!handledByEvidence && !handledByTodo && !budgetBlocked && !inFlight.has(session.id)
          && (wantsRescore
            || (activityChanged && !modelFresh && now - (lastCallAt.get(session.id) ?? 0) >= cooldown))) {
          inFlight.add(session.id)
          lastCallAt.set(session.id, now)
          try {
            const evaluated = await judge(session, state)
            if (evaluated === true) lastJudgeActivity.set(session.id, activity)
          } catch {
            judgeFailures.set(session.id, (judgeFailures.get(session.id) ?? 0) + 1)
          } finally {
            inFlight.delete(session.id)
          }
        }
        // The rail follows whatever the page is showing, so a model report and
        // a judge estimate both become completed nodes.
        observe(session.id, state, Date.now())
        // Compare the newest milestone with the one before it: a drop asks for
        // the history rescale, rate-limited per session.
        if (settings.rescore) {
          const rail = rails.get(session.id)
          const nowRescore = Date.now()
          if (railNeedsRescale(rail)
            && !pendingRescore.has(session.id)
            && lastRescoreKey.get(session.id) !== rescoreKey(rail)
            && nowRescore - (lastRescoreAt.get(session.id) ?? 0) >= settings.rescoreIntervalMs) {
            pendingRescore.add(session.id)
          }
        }
      }
      // A session that disappears before its turn end (a finished subagent) still
      // gets a closed rail: the last sweep that saw it is the best end time.
      for (const [id, rail] of rails) {
        if (liveIds.has(id) || rail.closedAt > 0) continue
        const closed = closeRail(rail, lastSeenAt.get(id) ?? Date.now())
        if (closed !== rail) rails.set(id, closed)
        lastSeenAt.delete(id)
      }
      for (const id of judgements.keys()) if (!liveIds.has(id)) judgements.delete(id)
      for (const id of simpleTurns.keys()) if (!liveIds.has(id)) simpleTurns.delete(id)
      for (const id of judgeFailures.keys()) if (!liveIds.has(id)) judgeFailures.delete(id)
      for (const id of lastJudgeActivity.keys()) if (!liveIds.has(id)) lastJudgeActivity.delete(id)
      for (const id of lastLocalTodoKey.keys()) if (!liveIds.has(id)) lastLocalTodoKey.delete(id)
      // A subagent's session leaves the live store when it finishes, but the
      // node panel should still show what it recorded; keep those rails and
      // drop the oldest non-live ones only when the cache grows too large.
      if (rails.size > RAIL_KEEP_MAX) {
        for (const id of rails.keys()) {
          if (rails.size <= RAIL_KEEP_MAX) break
          if (!liveIds.has(id)) { rails.delete(id); diagnostics.delete(id); workSteps.delete(id); evidenceLedgers.delete(id) }
        }
      }
      for (const id of pendingRescore) if (!liveIds.has(id)) pendingRescore.delete(id)
      for (const id of lastRescoreAt.keys()) if (!liveIds.has(id)) lastRescoreAt.delete(id)
      for (const id of lastRescoreKey.keys()) if (!liveIds.has(id)) lastRescoreKey.delete(id)
    }

    child.effect(() => {
      const timer = setInterval(() => { void sweep() }, SWEEP_MS)
      return () => clearInterval(timer)
    }, 'dsh-task-progress: judge timer')
  })

  // ── delivery ───────────────────────────────────────────────────────────
  ctx.inject(['webServer'], (child) => {
    child.effect(() => child.webServer.register({
      kind: 'prefix',
      path: JUDGE_ROUTE,
      auth: 'required',
      handler: (req, res, peer) => {
        // This route returns in-memory diagnostics and milestone rails. The
        // WebServer now authenticates by default; these plugin-owned admin
        // routes also require the owner Peer, not merely a logged-in peer.
        if (peer?.principal?.kind !== 'owner') {
          res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' })
          res.end('{"ok":false}')
          return
        }
        const url = new URL(req.url ?? '/', 'http://dsh.internal')
        if (url.pathname !== JUDGE_ROUTE) {
          res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
          res.end('{"ok":false}')
          return
        }
        const sessions = {}
        for (const [id, value] of judgements) sessions[id] = value
        // The rail is separate from the estimate: a turn can have a rail
        // before the evaluator produced its first estimate (a model report).
        const railValues = {}
        const requestedSessions = new Set(url.searchParams.getAll('session'))
        for (const [id, rail] of rails) {
          if (requestedSessions.has(id) && rail.steps.length > 0) {
            railValues[id] = { turn: rail.turn, steps: rail.steps, startedAt: rail.startedAt ?? 0, closedAt: rail.closedAt ?? 0 }
          }
        }
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        })
        const simpleValues = {}
        for (const [id, value] of simpleTurns) simpleValues[id] = value
        const diagnosticValues = {}
        for (const id of requestedSessions) {
          if (diagnostics.has(id)) diagnosticValues[id] = diagnosticValue(diagnostics.get(id))
        }
        const workStepValues = {}
        for (const id of requestedSessions) {
          if (workSteps.has(id)) workStepValues[id] = workSteps.get(id)
        }
        const evidenceValues = {}
        for (const id of requestedSessions) {
          if (evidenceLedgers.has(id)) evidenceValues[id] = evidenceLedgers.get(id)
        }
        res.end(JSON.stringify({ ok: true, value: { sessions, rails: railValues, simple: simpleValues, diagnostics: diagnosticValues, workSteps: workStepValues, evidence: evidenceValues, style: settings.style, version: VERSION, changelog: CURRENT_CHANGELOG, changelogZh: CURRENT_CHANGELOG_ZH, changelogSummary: CURRENT_CHANGELOG_SUMMARY, changelogSummaryZh: CURRENT_CHANGELOG_SUMMARY_ZH, previousVersion: PREVIOUS_VERSION } }))
      },
    }), 'dsh-task-progress: judgements route')

    child.effect(() => child.webServer.register({
      kind: 'prefix',
      path: SETTINGS_ROUTE,
      auth: 'required',
      handler: (req, res, peer) => {
        if (peer?.principal?.kind !== 'owner') {
          res.writeHead(403, { 'content-type': 'application/json; charset=utf-8' })
          res.end('{"ok":false}')
          return
        }
        const url = new URL(req.url ?? '/', 'http://dsh.internal')
        if (url.pathname !== SETTINGS_ROUTE) {
          res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' })
          res.end('{"ok":false}')
          return
        }
        if (req.method !== 'POST') {
          res.writeHead(405, { 'content-type': 'application/json; charset=utf-8' })
          res.end('{"ok":false}')
          return
        }
        let body = ''
        req.setEncoding('utf8')
        req.on('data', chunk => {
          if (body.length < 8192) body += chunk
        })
        req.on('end', () => {
          let parsed = null
          try {
            parsed = JSON.parse(body)
          } catch {
            parsed = null
          }
          if (parsed === null || typeof parsed !== 'object') {
            res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' })
            res.end('{"ok":false}')
            return
          }
          // The Settings page owns these values; clamp before trusting them.
          if (parsed.mode === 'off' || parsed.mode === 'auto') settings.simple.mode = parsed.mode
          if (Number.isFinite(Number(parsed.seconds))) {
            settings.simple.seconds = clampInt(parsed.seconds, 1, 3600, settings.simple.seconds)
          }
          if (Number.isFinite(Number(parsed.chars))) {
            settings.simple.chars = clampInt(parsed.chars, 0, 100_000, settings.simple.chars)
          }
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          res.end('{"ok":true}')
        })
      },
    }), 'dsh-task-progress: settings route')
  })
}
