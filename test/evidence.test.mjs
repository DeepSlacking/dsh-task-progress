import assert from 'node:assert/strict'
import test from 'node:test'

import { buildEvidenceLedger } from '../lib/evidence.js'

function initialEvents() {
  return [
    { type: 'turn/start', time: 1, data: { turn: 1 } },
    { type: 'todo/write', time: 2, data: { turn: 1, todos: [
      { content: '实现修复', status: 'in_progress' },
      { content: '验证修复', status: 'pending' },
    ] } },
    { type: 'tool/result', time: 3, data: { turn: 2, message: { toolCallId: 'c1', content: [{ type: 'text', text: 'passed' }] } } },
    { type: 'todo/write', time: 4, data: { turn: 1, todos: [
      { content: '实现修复', status: 'completed' },
      { content: '验证修复', status: 'in_progress' },
    ] } },
  ]
}

test('todo milestones have stable IDs, deterministic verified progress and linked evidence', () => {
  const ledger = buildEvidenceLedger(initialEvents(), 1)
  assert.equal(ledger.verifiedPercent, 50)
  assert.equal(ledger.milestones.length, 2)
  assert.equal(ledger.milestones[0].title, '实现修复')
  assert.equal(ledger.milestones[0].status, 'done')
  assert.equal(ledger.current.title, '验证修复')
  assert.ok(ledger.milestones[0].evidence.some(item => item.summary.includes('passed')))
  assert.ok(ledger.milestones[0].evidence.some(item => item.status === 'passed'))
  assert.ok(ledger.planVersion !== '')
})

test('reordering the same todo items preserves IDs and plan version', () => {
  const first = buildEvidenceLedger(initialEvents(), 1)
  const events = [...initialEvents(), { type: 'todo/write', time: 5, data: { turn: 1, todos: [
    { content: '验证修复', status: 'in_progress' },
    { content: '实现修复', status: 'completed' },
  ] } }]
  const reordered = buildEvidenceLedger(events, 1)
  const byTitle = Object.fromEntries(reordered.milestones.map(item => [item.title, item.id]))
  for (const item of first.milestones) assert.equal(byTitle[item.title], item.id)
  assert.equal(reordered.planVersion, first.planVersion)
  assert.equal(reordered.verifiedPercent, 50)
})

test('plan edits create a new version while failures never add verified progress', () => {
  const events = [...initialEvents(), { type: 'todo/write', time: 5, data: { turn: 1, todos: [
    { content: '实现修复', status: 'completed' },
    { content: '验证修复', status: 'in_progress' },
    { content: '重新评估范围', status: 'pending' },
  ] } }]
  const changed = buildEvidenceLedger(events, 1)
  const previous = buildEvidenceLedger(initialEvents(), 1)
  assert.notEqual(changed.planVersion, previous.planVersion)
  assert.equal(Math.round(changed.verifiedPercent), 33)
  const allDone = buildEvidenceLedger([...initialEvents(), { type: 'todo/write', time: 5, data: { turn: 1, todos: [
    { content: '实现修复', status: 'completed' },
    { content: '验证修复', status: 'completed' },
  ] } }], 1)
  assert.equal(allDone.verifiedPercent, 100)
  assert.equal(allDone.next, null)
})
