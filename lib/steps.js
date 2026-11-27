/**
 * dsh-task-progress — per-turn milestone rail.
 *
 * The evaluator names the milestone the open turn is on. When it names a new
 * one, the previous milestone is finished; this reducer turns that sequence
 * into a bounded list of steps with the time each step took. It is pure, and
 * the Host keeps the result in memory so a page refresh re-reads the same rail.
 */

/** How many nodes one turn keeps on its rail (the expanded list shows all of them). */
export const RAIL_MAX = 500

/** One open step before any milestone is known. */
export function blankRail(turn, startedAt) {
  return { turn, startedAt: startedAt > 0 ? startedAt : 0, steps: [] }
}

/** Build one open step, clamping whatever the evaluator supplied. */
function newStep(label, percent, phase, at, seq) {
  const value = Number(percent)
  const number = Number(seq)
  return {
    label,
    percent: Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : 0,
    phase: typeof phase === 'string' && phase !== '' ? phase : 'execute',
    at,
    endedAt: 0,
    durationMs: 0,
    seq: Number.isFinite(number) ? number : 0,
  }
}

/** Keep a percentage inside 0-100, rounded. */
function clampPercent(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return 0
  return Math.max(0, Math.min(100, Math.round(number)))
}

/** Lowercase text without spaces, punctuation or symbols, for comparison. */
function milestoneKey(label) {
  return String(label ?? '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
}

/** Dice coefficient over character bigrams. */
function labelSimilarity(left, right) {
  if (left.length < 2 || right.length < 2) return left === right ? 1 : 0
  const grams = new Map()
  for (let index = 0; index < left.length - 1; index += 1) {
    const gram = left.slice(index, index + 2)
    grams.set(gram, (grams.get(gram) ?? 0) + 1)
  }
  let common = 0
  for (let index = 0; index < right.length - 1; index += 1) {
    const gram = right.slice(index, index + 2)
    const count = grams.get(gram) ?? 0
    if (count > 0) {
      common += 1
      grams.set(gram, count - 1)
    }
  }
  return (2 * common) / (left.length - 1 + right.length - 1)
}

/**
 * Whether two milestone labels describe the same piece of work. A more
 * frequent evaluator renames the same node instead of adding a new one.
 * @param left - one milestone label.
 * @param right - the other milestone label.
 * @returns true when the labels should share one node.
 */
/** Two labels describe related work (lower bar than sameMilestone, for plateaus). */
export function relatedMilestone(left, right) {
  const a = milestoneKey(left)
  const b = milestoneKey(right)
  if (a === '' || b === '') return false
  if (a === b) return true
  const digitSignature = value => (value.match(/\d+/gu) ?? []).join(',')
  const leftDigits = digitSignature(a)
  const rightDigits = digitSignature(b)
  if (leftDigits !== '' && rightDigits !== '' && leftDigits !== rightDigits) return false
  if (a.length === b.length) {
    let differences = 0
    for (let index = 0; index < a.length; index += 1) {
      if (a[index] !== b[index]) differences += 1
      if (differences > 1) break
    }
    if (differences === 1) return false
  }
  const shorter = Math.min(a.length, b.length)
  if (shorter < 6) return false
  if (a.includes(b) || b.includes(a)) return true
  return labelSimilarity(a, b) >= 0.55
}

/** A new node needs this much percentage growth unless the label clearly differs. */
const MIN_NODE_RISE = 2
/** A completed turn only forces its last node to 100% inside this gap. */
const COMPLETION_JUMP_MAX = 25

export function sameMilestone(left, right) {
  const a = milestoneKey(left)
  const b = milestoneKey(right)
  if (a === '' || b === '') return false
  if (a === b) return true
  // Numbered milestones ("里程碑 1" / "里程碑 2") are different work even when
  // the rest of the label is identical; only equal number sequences may merge.
  const digitSignature = value => (value.match(/\d+/gu) ?? []).join(',')
  const leftDigits = digitSignature(a)
  const rightDigits = digitSignature(b)
  if (leftDigits !== '' && rightDigits !== '' && leftDigits !== rightDigits) return false
  // "检查浅色模式" and "检查深色模式" differ by one character but are different
  // work; a single-character edit is never treated as the same node.
  if (a.length === b.length) {
    let differences = 0
    for (let index = 0; index < a.length; index += 1) {
      if (a[index] !== b[index]) differences += 1
      if (differences > 1) break
    }
    if (differences === 1) return false
  }
  const shorter = Math.min(a.length, b.length)
  if (shorter < 6) return false
  if (a.includes(b) || b.includes(a)) return true
  return labelSimilarity(a, b) >= 0.72
}

/**
 * Enforce non-decreasing recorded percentages. A judge that revises its
 * estimate downward must not make a later node read lower than an earlier
 * one; repaired nodes keep a correction record.
 * @param steps - the rail's steps.
 * @returns the same array when nothing changed.
 */
function enforceMonotonic(steps) {
  if (!Array.isArray(steps) || steps.length === 0) return steps
  let floor = 0
  let changed = false
  const next = steps.map(step => {
    if (step === null || step === undefined) return step
    const percent = clampPercent(step.percent)
    const target = Math.max(floor, percent)
    floor = target
    if (target === percent) return step
    changed = true
    const history = Array.isArray(step.correctionHistory) ? step.correctionHistory : []
    return {
      ...step,
      percent: target,
      originalPercent: Number.isFinite(Number(step.originalPercent)) ? Number(step.originalPercent) : percent,
      corrections: (Number(step.corrections) || 0) + 1,
      correctionHistory: [...history, { from: percent, to: target }],
    }
  })
  return changed ? next : steps
}

/** Fold one observation of the effective milestone into the turn's rail.
 *
 * A step starts when it is first observed, and a changed label closes the
 * open step at `at` and opens the next one there. Time before the first
 * milestone was named belongs to no step, so a restart mid-turn cannot make
 * the first node claim the whole turn.
 *
 * @param rail - the turn's current rail, or undefined for a new turn.
 * @param observation - `{turn, label, percent, phase, at, startedAt}`.
 * @returns a rail; the same reference when the observation changed nothing.
 */
export function observeRail(rail, observation) {
  const { turn, label, percent, phase, at, startedAt } = observation
  const base = rail !== null && rail !== undefined && rail.turn === turn
    ? rail
    : blankRail(turn, startedAt)
  if (typeof label !== 'string' || label === '') return base
  // Repair inversions already recorded (for example by an older build) before
  // folding the new observation, so a later node never reads lower than an
  // earlier one. The repair itself is recorded as a correction.
  const repairedSteps = enforceMonotonic(base.steps)
  const repaired = repairedSteps !== base.steps
  const steps = repairedSteps
  const observed = clampPercent(percent)
  const openPhase = typeof phase === 'string' && phase !== '' ? phase : 'execute'
  let result
  if (steps.length === 0) {
    result = { ...base, steps: [newStep(label, observed, phase, at, 0)] }
  } else {
    const open = steps[steps.length - 1]
    const sameWork = sameMilestone(open.label, label)
    // An unchanged/almost-unchanged percentage plus a related description is
    // the same working node: update it instead of adding a same-position node.
    const plateau = !sameWork
      && observed - open.percent < MIN_NODE_RISE
      && relatedMilestone(open.label, label)
    if (sameWork || plateau) {
      // The same work under a paraphrased label updates the open node instead
      // of adding a duplicate one.
      const floor = steps.slice(0, -1).reduce((max, step) => Math.max(max, Number(step.percent) || 0), 0)
      const nextPercent = Math.max(open.percent, observed, floor)
      const nextPhase = openPhase
      if (!repaired && nextPercent === open.percent && nextPhase === open.phase) return base
      result = { ...base, steps: [...steps.slice(0, -1), { ...open, percent: nextPercent, phase: nextPhase }] }
    } else {
      const closed = {
        ...open,
        endedAt: at,
        durationMs: at > open.at ? at - open.at : 0,
        originalPercent: open.originalPercent ?? open.percent,
        corrections: open.corrections ?? 0,
      }
      if (steps.length === 1) {
        // Node 0 exists before any work has been recorded (only the task
        // description is known), so it always sits at 0%.
        closed.percent = 0
        closed.originalPercent = 0
        closed.corrections = 0
        closed.correctionHistory = []
      }
      const nextSeq = (Number.isFinite(Number(open.seq)) ? Number(open.seq) : steps.length - 1) + 1
      // A newly named node never starts below the completed node before it.
      const nextPercent = Math.max(observed, Number(closed.percent) || 0)
      result = {
        ...base,
        steps: [...steps.slice(0, -1), closed, newStep(label, nextPercent, phase, at, nextSeq)],
      }
    }
  }
  const bounded = result.steps.length > RAIL_MAX ? result.steps.slice(-RAIL_MAX) : result.steps
  const stepsOut = enforceMonotonic(bounded)
  const finalSteps = stepsOut === bounded ? bounded : stepsOut
  return finalSteps === result.steps ? result : { ...result, steps: finalSteps }
}

/**
 * Close the open step when the turn ends. Idempotent, and records `closedAt`
 * so the Host can drop an idle turn's rail after its linger.
 * @param rail - the turn's rail.
 * @param at - epoch ms of the turn end.
 * @returns a rail; the same reference when it was already closed.
 */
/**
 * Whether the newest milestone did not rise above the one before it. That
 * comparison is what asks the Host for a history rescale; only a strict rise
 * means the rail moved forward on its own.
 * @param rail - the turn's rail.
 * @returns true when the last step's percent is below its predecessor's.
 */
export function railNeedsRescale(rail) {
  if (rail === null || rail === undefined || !Array.isArray(rail.steps) || rail.steps.length < 2) return false
  const last = rail.steps[rail.steps.length - 1]
  const prev = rail.steps[rail.steps.length - 2]
  if (last === null || last === undefined || prev === null || prev === undefined) return false
  const lastPercent = Number(last.percent)
  const prevPercent = Number(prev.percent)
  if (!Number.isFinite(lastPercent) || !Number.isFinite(prevPercent)) return false
  return lastPercent <= prevPercent
}

/**
 * Map the completed history onto a re-estimated plan so the newest closed node
 * lands at the anchor. Earlier nodes keep their relative spacing; the open node
 * is untouched and the anchor is clamped to it, which removes the inversion.
 * @param rail - the turn's rail.
 * @param anchor - the evaluator's share (0-100) of the current plan already done.
 * @returns a rail; the same reference when nothing changed.
 */
export function rescaleRail(rail, anchor) {
  if (rail === null || rail === undefined || !Array.isArray(rail.steps) || rail.steps.length === 0) return rail
  const value = Number(anchor)
  if (!Number.isFinite(value)) return rail
  let refIndex = -1
  for (let index = rail.steps.length - 1; index >= 0; index -= 1) {
    const step = rail.steps[index]
    if (step !== null && step !== undefined && step.endedAt > 0) {
      refIndex = index
      break
    }
  }
  if (refIndex < 0) return rail
  const ref = Number(rail.steps[refIndex].percent)
  if (!(ref > 0)) return rail
  const open = rail.steps[rail.steps.length - 1]
  const head = open !== null && open !== undefined && open.endedAt === 0 ? Number(open.percent) : 100
  const target = Math.max(0, Math.min(Number.isFinite(head) ? head : 100, Math.round(value)))
  const scale = target / ref
  if (!(scale > 0) || Math.abs(scale - 1) < 1e-3) return rail
  let changed = false
  const steps = rail.steps.map((step, index) => {
    if (index > refIndex || step === null || step === undefined || step.endedAt <= 0) return step
    const next = Math.max(0, Math.min(100, Math.round(Number(step.percent) * scale)))
    if (next === step.percent) return step
    changed = true
    const history = Array.isArray(step.correctionHistory) ? step.correctionHistory : []
    const from = Number(step.percent)
    return {
      ...step,
      percent: next,
      originalPercent: Number.isFinite(Number(step.originalPercent)) ? Number(step.originalPercent) : from,
      corrections: (Number(step.corrections) || 0) + 1,
      correctionHistory: [...history, { from, to: next }],
    }
  })
  return changed ? { ...rail, steps } : rail
}

export function closeRail(rail, at, complete = false) {
  if (rail === null || rail === undefined || rail.steps.length === 0) return rail
  const open = rail.steps[rail.steps.length - 1]
  if (open.endedAt > 0) {
    return rail.closedAt === undefined ? { ...rail, closedAt: open.endedAt } : rail
  }
  const endedAt = at > open.at ? at : open.at
  const closed = {
    ...open,
    endedAt,
    durationMs: endedAt - open.at,
    originalPercent: open.originalPercent ?? open.percent,
    corrections: open.corrections ?? 0,
  }
  if (rail.steps.length === 1) {
    closed.percent = 0
    closed.originalPercent = 0
    closed.corrections = 0
    closed.correctionHistory = []
  }
  if (complete === true && closed.percent !== 100) {
    // Only close the last node at 100% when the jump stays believable (or the
    // rail only has node 0). A 30% -> 100% fabrication hides the real progress
    // and reads worse than an honest last percentage plus a "completed" badge.
    const jump = 100 - closed.percent
    if (rail.steps.length === 1 || jump <= COMPLETION_JUMP_MAX) {
      const from = closed.percent
      const history = Array.isArray(closed.correctionHistory) ? closed.correctionHistory : []
      closed.percent = 100
      closed.originalPercent = Number.isFinite(Number(closed.originalPercent)) ? Number(closed.originalPercent) : from
      closed.corrections = (Number(closed.corrections) || 0) + 1
      closed.correctionHistory = [...history, { from, to: 100 }]
    }
  }
  const steps = enforceMonotonic([...rail.steps.slice(0, -1), closed])
  return { ...rail, closedAt: endedAt, steps }
}
