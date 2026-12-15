/**
 * dsh-task-progress — per-turn milestone rail.
 *
 * The evaluator names the milestone the open turn is on. A changed label only
 * closes the previous milestone after real progress beyond completed history.
 * The reducer turns that sequence into a bounded list of timed steps. It is pure,
 * the Host keeps the result in memory so a page refresh re-reads the same rail.
 */

/** How many nodes one turn keeps on its rail (the expanded list shows all of them). */
export const RAIL_MAX = 500

/** One open step before any milestone is known. */
export function blankRail(turn, startedAt) {
  return { turn, startedAt: startedAt > 0 ? startedAt : 0, steps: [] }
}

/** Build one open step, clamping whatever the evaluator supplied. */
function newStep(label, percent, phase, at, seq, turn) {
  const value = Number(percent)
  const number = Number(seq)
  return {
    id: 't' + String(turn) + ':n' + String(seq),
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

/** Only an identical non-empty label is treated as the same work identity. */
export function sameMilestone(left, right) {
  // Neither text similarity nor punctuation stripping can establish work
  // identity: C++ / C and read / delete may both differ only by symbols.
  return typeof left === 'string' && left !== '' && left === right
}

/**
 * Enforce non-decreasing percentages across completed history. The newest
 * open node is still an estimate, so a genuine downward revision stays visible;
 * repaired completed nodes keep a correction record.
 * @param steps - the rail's steps.
 * @returns the same array when nothing changed.
 */
function enforceMonotonic(steps) {
  if (!Array.isArray(steps) || steps.length === 0) return steps
  let floor = 0
  let changed = false
  const next = steps.map((step, index) => {
    if (step === null || step === undefined || (index === steps.length - 1 && step.endedAt === 0)) return step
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
  // Repair inversions in completed history (for example from an older build)
  // before folding the new observation. The latest open estimate is exempt, and
  // completed repairs keep their correction record.
  const repairedSteps = enforceMonotonic(base.steps)
  const repaired = repairedSteps !== base.steps
  const steps = repairedSteps
  const observed = clampPercent(percent)
  const openPhase = typeof phase === 'string' && phase !== '' ? phase : 'execute'
  let result
  if (steps.length === 0) {
    result = { ...base, steps: [newStep(label, observed, phase, at, 0, turn)] }
  } else {
    const open = steps[steps.length - 1]
    const sameWork = sameMilestone(open.label, label)
    const completedFloor = steps.slice(0, -1)
      .reduce((max, step) => Math.max(max, Number(step.percent) || 0), 0)
    // A new label is only activity until the current node itself has advanced
    // beyond completed history and this observation advances it again. This
    // keeps every newly closed node strictly ahead of the previous one.
    const canAdvance = observed > open.percent
      && (steps.length === 1 || open.percent > completedFloor)
    if (sameWork || !canAdvance) {
      const nextPercent = observed
      const nextPhase = openPhase
      const nextLabel = sameWork ? open.label : label
      if (!repaired && steps.length <= RAIL_MAX && nextLabel === open.label
        && nextPercent === open.percent && nextPhase === open.phase) return base
      result = {
        ...base,
        steps: [...steps.slice(0, -1), { ...open, label: nextLabel, percent: nextPercent, phase: nextPhase }],
      }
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
      // The new current node keeps the evaluator's real estimate. If the node
      // just closed is below earlier history, enforceMonotonic repairs that history.
      const nextPercent = observed
      result = {
        ...base,
        steps: [...steps.slice(0, -1), closed, newStep(label, nextPercent, phase, at, nextSeq, turn)],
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
  // Zero is a valid anchor: it collapses completed history to zero instead of
  // silently keeping the old high percentages.
  if (Math.abs(scale - 1) < 1e-3) return rail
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
  if (rail.steps.length === 1 && complete === true) {
    // Normal completion retains the historical node-0 → 100% convention.
    // Early/disappeared turns must keep the last real estimate instead.
    closed.percent = 0
    closed.originalPercent = 0
    closed.corrections = 0
    closed.correctionHistory = []
  }
  if (complete === true && closed.percent !== 100) {
    // `complete` is the Host's normal-completion decision. Keep one consistent
    // contract across the large percentage, final node and Sidebar history.
    const from = closed.percent
    const history = Array.isArray(closed.correctionHistory) ? closed.correctionHistory : []
    closed.percent = 100
    closed.originalPercent = Number.isFinite(Number(closed.originalPercent)) ? Number(closed.originalPercent) : from
    closed.corrections = (Number(closed.corrections) || 0) + 1
    closed.correctionHistory = [...history, { from, to: 100 }]
  }
  // The node being closed is still the latest estimate, not historical floor.
  // Repair only the completed prefix so a real downward estimate survives closing.
  const history = enforceMonotonic(rail.steps.slice(0, -1))
  const steps = [...history, closed]
  return { ...rail, closedAt: endedAt, steps }
}
