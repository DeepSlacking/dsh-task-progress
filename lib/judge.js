/**
 * dsh-task-progress — side-channel evaluator helpers.
 *
 * The in-session tool is the best signal but models often ignore it, and the
 * todo fallback only says what the plan claims. This module builds the small,
 * bounded digest and the strict JSON contract for one auxiliary model call that
 * estimates the same task from the outside, so a percentage exists even when
 * the working model never reports.
 *
 * The digest is scoped to ONE turn. A continued session keeps the whole log, so
 * "the first user message" or "the last assistant message" would otherwise
 * describe an earlier task and the evaluator would answer with that task's
 * milestone/next node — exactly the stale label this module must not produce.
 */

import { PHASES } from './progress.js'

/** Per-field character caps; together they keep the input under ~900 tokens. */
const CAP = Object.freeze({
  task: 240,
  assistant: 200,
  plan: 160,
  toolArg: 48,
  result: 80,
  results: 4,
  todoContent: 48,
  todos: 6,
  tools: 4,
})

/** Clamp one integer into a range. */
function intIn(value, min, max, fallback) {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}

/** Join one message's text blocks into a single trimmed line. */
function textOf(message) {
  const content = message && Array.isArray(message.content) ? message.content : []
  return content
    .filter(block => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join(' ')
    .replace(/\s+/gu, ' ')
    .trim()
}

/** Keep one model-written label short and single-line. */
function short(value, max = 60) {
  if (typeof value !== 'string') return ''
  return value.replace(/\s+/gu, ' ').trim().slice(0, max)
}

/**
 * Build the bounded digest of the turn's work.
 * @param events - the session's committed events, in order.
 * @param turn - the open turn to describe.
 * @returns the digest, or null when the turn has nothing to describe yet.
 */
export function buildDigest(events, turn) {
  if (!Array.isArray(events) || events.length === 0) return null
  let task = ''
  let plan = ''
  let lastAssistant = ''
  let todos = null
  let steps = 0
  let startedAt = 0
  let lastTime = 0
  let inTurn = false
  const tools = []
  const toolCounts = {}
  const results = []
  const callNames = new Map()
  for (const event of events) {
    if (event === null || typeof event !== 'object') continue
    const data = event.data !== null && typeof event.data === 'object' ? event.data : {}
    if (event.type === 'turn/start') {
      inTurn = data.turn === turn
      if (!inTurn) continue
      startedAt = typeof event.time === 'number' ? event.time : 0
      lastTime = startedAt
      // Forget everything the log carries from earlier turns.
      task = ''
      plan = ''
      lastAssistant = ''
      todos = null
      results.length = 0
      callNames.clear()
      for (const name of Object.keys(toolCounts)) delete toolCounts[name]
      continue
    }
    if (event.type === 'turn/end') {
      if (data.turn === turn) inTurn = false
      continue
    }
    if (!inTurn) continue
    if (typeof event.time === 'number') lastTime = event.time
    if (event.type === 'step/start' && data.turn === turn) steps += 1
    if (event.type === 'user/message' && task === ''
      && data.source !== null && typeof data.source === 'object' && data.source.kind === 'user') {
      const text = textOf(data)
      if (text !== '') task = text.slice(0, CAP.task)
    }
    if (event.type === 'todo/write' && Array.isArray(data.todos)) todos = data.todos
    if (event.type === 'tool/call' && data.turn === turn) {
      const name = String(data.name)
      toolCounts[name] = (toolCounts[name] ?? 0) + 1
      if (data.callId !== undefined && data.callId !== null) callNames.set(String(data.callId), name)
      tools.push(`${name}(${short(data.arguments, CAP.toolArg)})`)
    }
    // Real Host results carry turn/step; older logs may omit turn. The
    // surrounding inTurn check scopes both shapes to the requested turn.
    if (event.type === 'tool/result' && (data.turn === undefined || data.turn === turn)) {
      const message = data.message !== null && typeof data.message === 'object' ? data.message : {}
      const callId = message.toolCallId !== undefined && message.toolCallId !== null ? String(message.toolCallId) : ''
      const name = callNames.get(callId) ?? 'tool'
      if (name !== 'report_progress') {
        const failed = message.isError === true || data.error !== undefined
        const summary = textOf(message).split('\n').filter(line => line.trim() !== '')[0] ?? ''
        results.push(`${name}${failed ? ' ERROR' : ''}: ${(summary || 'no output').slice(0, CAP.result)}`)
        if (results.length > CAP.results) results.shift()
      }
    }
    if (event.type === 'assistant/message') {
      // The message body sits under `message`; `data` itself carries only turn/step.
      const message = data.message !== null && typeof data.message === 'object' ? data.message : data
      const text = textOf(message)
      if (text !== '' && plan === '') plan = text.slice(0, CAP.plan)
      if (text !== '') lastAssistant = text.slice(0, CAP.assistant)
    }
  }
  if (task === '' && lastAssistant === '' && results.length === 0) return null
  const done = todos === null ? 0 : todos.filter(item => item !== null && typeof item === 'object' && item.status === 'completed').length
  return {
    task,
    plan,
    toolCounts,
    results,
    minutes: startedAt > 0 && lastTime > startedAt ? Math.round((lastTime - startedAt) / 60000) : 0,
    steps,
    todos: todos === null
      ? []
      : todos.slice(0, CAP.todos).map(item => `${String(item.status)}: ${short(item.content, CAP.todoContent)}`),
    todosDone: done,
    todoTotal: todos === null ? 0 : todos.length,
    tools: tools.slice(-CAP.tools),
    lastAssistant,
  }
}

/** The fixed system instruction of the evaluator call. */
export const JUDGE_SYSTEM = [
  'Judge only the supplied evidence for one turn; never invent work or reuse another turn. Scale:0 start,25 plan,50 half,75 verify,100 delivered.',
  'Reply ONLY with compact JSON {"p":0-100,"ph":"plan|execute|verify|deliver","m":"current milestone","n":"next","eta":0}.',
  'm/n are <=40 chars in the task language; eta is whole minutes or 0. Tool errors mean unfinished work.',
  'When nodes are supplied, add "a":0-100 for the completed-history anchor, never above p.',
].join(' ')

/**
 * Frame the digest as one JSON line.
 * @param digest - output of {@link buildDigest}.
 * @returns the user-facing input text.
 */
/** Gap before retrying one session's evaluator after consecutive failures. */
export function judgeBackoffMs(failures) {
  const count = Number(failures)
  if (!Number.isFinite(count) || count <= 0) return 0
  return Math.min(900_000, 60_000 * (2 ** (count - 1)))
}

/** Signature of the turn's real activity, used to skip idle evaluations. */
export function activitySignature(state) {
  const value = state !== null && typeof state === 'object' ? state : {}
  return [
    value.turn ?? 0, value.updatedAt ?? 0, value.tools ?? 0, value.step ?? 0,
    value.taskChars ?? 0, value.replyChars ?? 0, value.toolResults ?? 0,
  ].join(':')
}

/** How often a young turn gets a denser second opinion than the configured one. */
export function adaptiveJudgeGap(turnAgeMs, judgeIntervalMs) {
  const base = Number(judgeIntervalMs)
  const configured = Number.isFinite(base) && base > 0 ? base : 120_000
  const age = Number(turnAgeMs) > 0 ? Number(turnAgeMs) : 0
  // The opening three minutes get a denser second opinion; after that the
  // configured interval (180 s by default) takes over.
  if (age < 180_000) return Math.min(configured, 60_000)
  return configured
}

export function buildJudgeInput(digest, nodes) {
  // Stable local state stays local. The prompt carries only the compact digest,
  // current evidence and the optional short rescore window.
  const payload = {
    t: digest.task ?? '', p: digest.plan ?? '', r: digest.results ?? [],
    tc: digest.toolCounts ?? {}, td: digest.todos ?? [], d: digest.todosDone ?? 0,
    nt: digest.todoTotal ?? 0, m: digest.minutes ?? 0, s: digest.steps ?? 0,
    a: digest.lastAssistant ?? '',
  }
  if (Array.isArray(nodes) && nodes.length > 0) payload.nodes = nodes
  return JSON.stringify(payload)
}

/**
 * Parse the evaluator's answer strictly.
 * @param text - raw model output (may carry prose or code fences).
 * @returns the canonical judgement, or null when the output is unusable.
 */
export function parseJudgement(text) {
  if (typeof text !== 'string') return null
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let raw
  try {
    raw = JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const percent = Number(raw.p ?? raw.percent)
  // Reject rather than clamp: an out-of-range answer is a bad answer, and the
  // previous estimate must survive it.
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return null
  return {
    percent: Math.round(percent),
    phase: PHASES.includes(raw.ph ?? raw.phase) ? (raw.ph ?? raw.phase) : 'execute',
    milestone: short(raw.m ?? raw.milestone, 60),
    next: short(raw.n ?? raw.next, 60),
    etaMin: intIn(raw.eta ?? raw.eta_min, 0, 600, 0),
    anchor: intIn(raw.a ?? raw.anchor, 0, 100, null),
  }
}
