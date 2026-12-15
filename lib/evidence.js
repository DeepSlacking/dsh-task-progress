import { buildWorkSteps } from './worksteps.js'

function hashText(value) {
  let hash = 2166136261
  for (const char of String(value ?? '')) {
    hash ^= char.codePointAt(0)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

function todoId(content, occurrence) {
  const normalized = String(content ?? '').trim().toLowerCase()
  return 'todo-' + hashText(normalized) + (occurrence > 0 ? '-' + String(occurrence) : '')
}

function milestoneStatus(status) {
  if (status === 'completed') return 'done'
  if (status === 'in_progress') return 'in_progress'
  if (status === 'cancelled') return 'removed'
  return 'pending'
}

/** Build a deterministic evidence ledger for one turn. No LLM is involved. */
export function buildEvidenceLedger(events, turn) {
  const empty = { turn, planVersion: '', milestones: [], verifiedPercent: null, current: null, next: null, confidence: 'verified' }
  if (!Array.isArray(events) || events.length === 0) return empty
  const known = new Map()
  const snapshots = []
  let activeIds = []
  let inTurn = false
  let latestTime = 0
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]
    if (event === null || typeof event !== 'object') continue
    const data = event.data !== null && typeof event.data === 'object' ? event.data : {}
    if (event.type === 'turn/start') {
      inTurn = data.turn === turn
      if (inTurn) {
        known.clear(); snapshots.length = 0; activeIds = []; latestTime = event.time ?? 0
      }
      continue
    }
    if (event.type === 'turn/end') {
      if (data.turn === turn) inTurn = false
      continue
    }
    if (!inTurn || event.type !== 'todo/write') continue
    latestTime = event.time ?? latestTime
    const todos = Array.isArray(data.todos) ? data.todos : []
    const occurrences = new Map()
    const nextIds = []
    for (const item of todos) {
      if (item === null || typeof item !== 'object' || typeof item.content !== 'string' || item.content.trim() === '') continue
      const content = item.content.trim()
      const key = content.toLowerCase()
      const occurrence = occurrences.get(key) ?? 0
      occurrences.set(key, occurrence + 1)
      const id = todoId(content, occurrence)
      nextIds.push(id)
      const status = milestoneStatus(item.status)
      let milestone = known.get(id)
      if (milestone === undefined) {
        milestone = { id, title: content, status, weight: 1, acceptance: 'todo status is completed', evidence: [] }
        known.set(id, milestone)
        milestone.evidence.push({ id: 'plan-' + id, kind: 'plan', status: 'info', summary: '加入当前轮次计划', at: latestTime, ref: String(turn) + ':' + String(index) })
      } else if (milestone.status !== status) {
        milestone.evidence.push({
          id: 'status-' + String(turn) + '-' + String(index) + '-' + id,
          kind: 'todo', status: status === 'done' ? 'passed' : 'changed',
          summary: content + '：' + milestone.status + ' → ' + status, at: latestTime,
          ref: String(turn) + ':' + String(index),
        })
      }
      milestone.status = status
      milestone.weight = 1
    }
    for (const id of activeIds) {
      if (!nextIds.includes(id)) {
        const removed = known.get(id)
        if (removed !== undefined) { removed.status = 'removed'; removed.weight = 0 }
      }
    }
    activeIds = nextIds
    snapshots.push({ time: latestTime, ids: [...activeIds], statuses: Object.fromEntries(activeIds.map(id => [id, known.get(id)?.status])) })
  }
  const workSteps = buildWorkSteps(events, turn)
  for (const step of workSteps) {
    if (step.type === 'todo/write' || step.type === 'turn/start' || step.type === 'turn/end' || step.type === 'request/header') continue
    let snapshot
    for (const candidate of snapshots) {
      if (candidate.time <= step.time) snapshot = candidate
      else break
    }
    if (snapshot === undefined || snapshot.ids.length === 0) continue
    const currentId = snapshot.ids.find(id => snapshot.statuses[id] === 'in_progress')
      ?? snapshot.ids.find(id => snapshot.statuses[id] === 'pending')
      ?? snapshot.ids[snapshot.ids.length - 1]
    const milestone = known.get(currentId)
    if (milestone === undefined) continue
    const passed = step.type === 'tool/result' && step.status === 'done'
    milestone.evidence.push({
      id: 'step-' + step.id, kind: step.type, status: step.status === 'error' ? 'failed' : (passed ? 'passed' : 'info'),
      summary: step.title + (step.summary !== '' ? '：' + step.summary : ''), at: step.time, ref: step.id,
    })
  }
  const active = activeIds.map(id => known.get(id)).filter(Boolean)
  const removed = [...known.values()].filter(item => !activeIds.includes(item.id))
  const milestones = [...active, ...removed]
  const total = active.reduce((sum, item) => sum + item.weight, 0)
  const done = active.filter(item => item.status === 'done').reduce((sum, item) => sum + item.weight, 0)
  const current = active.find(item => item.status === 'in_progress') ?? active.find(item => item.status === 'pending') ?? [...active].reverse().find(item => item.status === 'done')
  const currentIndex = current !== undefined ? active.findIndex(item => item.id === current.id) : -1
  const next = currentIndex >= 0 ? active.slice(currentIndex + 1).find(item => item.status === 'pending') : active.find(item => item.status === 'pending')
  return {
    turn,
    planVersion: activeIds.length > 0 ? hashText([...activeIds].sort().join('|')) : '',
    milestones,
    verifiedPercent: total > 0 ? Math.round((done / total) * 100) : null,
    current: current !== undefined ? { id: current.id, title: current.title } : null,
    next: next !== undefined ? { id: next.id, title: next.title } : null,
    confidence: 'verified',
  }
}
