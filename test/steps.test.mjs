import assert from 'node:assert/strict'
import test from 'node:test'

import { blankRail, closeRail, observeRail, railNeedsRescale, rescaleRail, sameMilestone, RAIL_MAX } from '../lib/steps.js'

function observe(rail, label, percent, phase, at, startedAt = 1_000) {
  return observeRail(rail, { turn: 1, label, percent, phase, at, startedAt })
}

test('the first milestone starts when it is first observed', () => {
  const rail = observe(undefined, '定位问题', 10, 'plan', 20_000)
  assert.equal(rail.turn, 1)
  assert.equal(rail.steps.length, 1)
  assert.equal(rail.steps[0].label, '定位问题')
  assert.equal(rail.steps[0].at, 20_000)
  assert.equal(rail.steps[0].endedAt, 0)
})

test('the same milestone moves its percent without adding a node', () => {
  let rail = observe(undefined, '定位问题', 10, 'plan', 20_000)
  rail = observe(rail, '定位问题', 35, 'execute', 40_000)
  assert.equal(rail.steps.length, 1)
  assert.equal(rail.steps[0].percent, 35)
  assert.equal(rail.steps[0].phase, 'execute')
  assert.equal(rail.steps[0].endedAt, 0)
})

test('a genuinely advancing milestone closes the previous one with its duration', () => {
  let rail = observe(undefined, '定位问题', 10, 'plan', 20_000)
  rail = observe(rail, '定位问题', 30, 'execute', 40_000)
  rail = observe(rail, '改客户端', 55, 'execute', 90_000)
  assert.equal(rail.steps.length, 2)
  assert.deepEqual(
    { label: rail.steps[0].label, percent: rail.steps[0].percent, endedAt: rail.steps[0].endedAt, durationMs: rail.steps[0].durationMs },
    { label: '定位问题', percent: 0, endedAt: 90_000, durationMs: 70_000 },
  )
  assert.equal(rail.steps[1].label, '改客户端')
  assert.equal(rail.steps[1].endedAt, 0)
})

test('an empty label does not touch the rail', () => {
  const first = observe(undefined, '定位问题', 10, 'plan', 20_000)
  assert.equal(observe(first, '', -1, 'plan', 30_000), first)
  assert.equal(observe(undefined, '', -1, 'plan', 30_000).steps.length, 0)
})

test('closeRail closes the open step once and records closedAt', () => {
  let rail = observe(undefined, '定位问题', 100, 'deliver', 20_000)
  rail = observe(rail, '验证', 95, 'verify', 50_000)
  rail = closeRail(rail, 80_000)
  assert.equal(rail.steps.at(-1).endedAt, 80_000)
  assert.equal(rail.steps.at(-1).durationMs, 60_000, 'same-node activity renames retain its original start time')
  assert.equal(rail.closedAt, 80_000)
  assert.equal(closeRail(rail, 90_000), rail)
})

test('a new turn starts a fresh rail', () => {
  const first = observe(undefined, '定位问题', 10, 'plan', 20_000)
  const next = observeRail(first, { turn: 2, label: '新任务', percent: 5, phase: 'plan', at: 200_000, startedAt: 199_000 })
  assert.equal(next.turn, 2)
  assert.equal(next.steps.length, 1)
  assert.equal(next.steps[0].label, '新任务')
})

test('same-percent labels update current activity without creating historical nodes', () => {
  let rail = observe(undefined, 'A', 40, 'execute', 20_000)
  rail = observe(rail, 'B', 40, 'execute', 30_000)
  rail = observe(rail, 'C', 40, 'verify', 40_000)
  assert.equal(rail.steps.length, 1)
  assert.equal(rail.steps[0].label, 'C')
  assert.equal(rail.steps[0].percent, 40)
  assert.equal(rail.steps[0].phase, 'verify')
  assert.equal(rail.steps[0].seq, 0)
  assert.equal(rail.steps[0].endedAt, 0)
})

test('new history requires both current and observed progress beyond the completed floor', () => {
  let rail = observe(undefined, 'a', 20, 'execute', 10_000)
  rail = observe(rail, 'a', 60, 'execute', 20_000)
  rail = observe(rail, 'b', 70, 'execute', 30_000)
  rail = observe(rail, 'c', 80, 'execute', 40_000)
  rail = observe(rail, 'd', 70, 'execute', 50_000)
  assert.equal(rail.steps.length, 3, 'catching up to the old 70 does not close a duplicate')
  rail = observe(rail, 'e', 80, 'execute', 60_000)
  assert.equal(rail.steps.length, 3, 'the current node must first get beyond the floor')
  rail = observe(rail, 'f', 90, 'execute', 70_000)
  assert.deepEqual(rail.steps.map(step => step.percent), [0, 70, 80, 90])
})

test('a real downward estimate rescales history without losing the open percentage', () => {
  let rail = observe(undefined, 'a', 20, 'execute', 10_000)
  rail = observe(rail, 'a', 60, 'execute', 20_000)
  rail = observe(rail, 'b', 70, 'execute', 30_000)
  rail = observe(rail, 'c', 80, 'execute', 40_000)
  rail = observe(rail, 'd', 40, 'execute', 50_000)
  assert.deepEqual(rail.steps.map(step => step.percent), [0, 70, 40])
  assert.equal(railNeedsRescale(rail), true)
  const fixed = rescaleRail(rail, 30)
  assert.deepEqual(fixed.steps.map(step => step.percent), [0, 30, 40])
  assert.equal(railNeedsRescale(fixed), false)
})

test('the rescale anchor is clamped to the real open node', () => {
  let rail = observe(undefined, 'a', 20, 'execute', 10_000)
  rail = observe(rail, 'a', 80, 'execute', 20_000)
  rail = observe(rail, 'b', 90, 'execute', 30_000)
  rail = observe(rail, 'c', 95, 'execute', 40_000)
  rail = observe(rail, 'd', 50, 'execute', 50_000)
  const clamped = rescaleRail(rail, 95)
  assert.equal(clamped.steps[1].percent, 50)
  assert.equal(clamped.steps[2].percent, 50)
})

test('the same milestone accepts a real downward revision', () => {
  let rail = observe(undefined, 'a', 20, 'execute', 10_000)
  rail = observe(rail, 'a', 60, 'execute', 20_000)
  rail = observe(rail, 'a', 40, 'execute', 30_000)
  assert.equal(rail.steps.length, 1)
  assert.equal(rail.steps[0].percent, 40)
})

test('a real downward estimate survives later observations and early closing', () => {
  let rail = observe(undefined, 'a', 20, 'execute', 10_000)
  rail = observe(rail, 'a', 60, 'execute', 20_000)
  rail = observe(rail, 'b', 70, 'execute', 30_000)
  rail = observe(rail, 'c', 80, 'execute', 40_000)
  rail = observe(rail, 'd', 40, 'execute', 50_000)
  const later = observe(rail, 'd', 40, 'execute', 60_000)
  assert.equal(later.steps[2].percent, 40)
  const early = closeRail(later, 60_000, false)
  assert.equal(early.steps[2].percent, 40)
  assert.equal(early.steps[2].corrections, 0)
})

test('a zero anchor collapses completed history and survives early closing', () => {
  let rail = observe(undefined, 'a', 80, 'execute', 10_000)
  rail = observe(rail, 'b', 90, 'execute', 20_000)
  rail = observe(rail, 'c', 95, 'execute', 30_000)
  rail = observe(rail, 'd', 0, 'execute', 40_000)
  const fixed = rescaleRail(rail, 0)
  assert.deepEqual(fixed.steps.map(step => step.percent), [0, 0, 0])
  assert.deepEqual(fixed.steps[1].correctionHistory, [{ from: 90, to: 0 }])
  const early = closeRail(fixed, 50_000, false)
  assert.deepEqual(early.steps.map(step => step.percent), [0, 0, 0])
})

test('catching up to the previous percentage can request rescale without a duplicate node', () => {
  let rail = observe(undefined, 'a', 20, 'execute', 10_000)
  rail = observe(rail, 'a', 60, 'execute', 20_000)
  rail = observe(rail, 'b', 70, 'execute', 30_000)
  rail = observe(rail, 'c', 80, 'execute', 40_000)
  rail = observe(rail, 'd', 70, 'execute', 50_000)
  assert.equal(rail.steps.length, 3)
  assert.equal(railNeedsRescale(rail), true)
  const rising = observe(observe(undefined, 'a', 10, 'plan', 10_000), 'b', 30, 'execute', 20_000)
  assert.equal(railNeedsRescale(rising), false)
})

test('a paraphrased milestone with real growth still adds a node', () => {
  let rail = observe(undefined, '正在收集 Gemini 模型与评测资料', 20, 'execute', 10_000)
  rail = observe(rail, '正在抓取 Gemini 模型与评测资料', 30, 'execute', 20_000)
  assert.equal(rail.steps.length, 2)
  assert.equal(rail.steps[1].label, '正在抓取 Gemini 模型与评测资料')
})

test('flat similar wording only updates current activity', () => {
  let rail = observe(undefined, '收集模型评测资料', 40, 'execute', 10_000)
  rail = observe(rail, '整理模型评测资料', 40, 'execute', 20_000)
  assert.equal(rail.steps.length, 1)
  assert.equal(rail.steps[0].label, '整理模型评测资料')
})

test('flat different work is visible as current activity but not fake progress', () => {
  let rail = observe(undefined, '修复登录按钮', 40, 'execute', 10_000)
  rail = observe(rail, '编写发布说明文档', 40, 'execute', 20_000)
  assert.equal(rail.steps.length, 1)
  assert.equal(rail.steps[0].label, '编写发布说明文档')
})

test('only identical milestone labels are the same work identity', () => {
  assert.equal(sameMilestone('里程碑 1', '里程碑 2'), false)
  assert.equal(sameMilestone('里程碑 1', '里程碑 1'), true)
  assert.equal(sameMilestone('从数据库读取用户资料并渲染页面', '从数据库删除用户资料并渲染页面'), false)
  assert.equal(sameMilestone('使用 C++', '使用 C'), false)
})

test('a current node can remain below completed history without a new historical node', () => {
  let rail = observe(undefined, '起点', 0, 'plan', 10_000)
  rail = observe(rail, '阶段一', 30, 'execute', 20_000)
  rail = observe(rail, '阶段二', 40, 'execute', 30_000)
  rail = observe(rail, '阶段三', 22, 'execute', 40_000)
  assert.deepEqual(rail.steps.map(step => step.percent), [0, 30, 22])
})

test('legacy completed inversions are repaired while the open estimate stays truthful', () => {
  const rail = {
    ...blankRail(1, 1_000),
    steps: [
      { label: '0', percent: 0, phase: 'plan', at: 10_000, endedAt: 20_000, durationMs: 10_000, seq: 0 },
      { label: '1', percent: 30, phase: 'execute', at: 20_000, endedAt: 30_000, durationMs: 10_000, seq: 1 },
      { label: '2', percent: 22, phase: 'execute', at: 30_000, endedAt: 40_000, durationMs: 10_000, seq: 2 },
      { label: '3', percent: 10, phase: 'execute', at: 40_000, endedAt: 0, durationMs: 0, seq: 3 },
    ],
  }
  const repaired = observe(rail, '3', 10, 'execute', 50_000)
  assert.equal(repaired.steps[2].percent, 30)
  assert.equal(repaired.steps[2].originalPercent, 22)
  assert.deepEqual(repaired.steps[2].correctionHistory, [{ from: 22, to: 30 }])
  assert.equal(repaired.steps[3].percent, 10)
})

test('normal completion always closes at 100 while early ending preserves the estimate', () => {
  let rail = observe(undefined, '定位问题', 20, 'plan', 10_000)
  rail = observe(rail, '定位问题', 90, 'execute', 20_000)
  rail = observe(rail, '改客户端', 95, 'execute', 30_000)
  const completed = closeRail(rail, 40_000, true)
  assert.equal(completed.steps.at(-1).percent, 100)
  assert.deepEqual(completed.steps.at(-1).correctionHistory, [{ from: 95, to: 100 }])
  const early = closeRail(rail, 40_000, false)
  assert.equal(early.steps.at(-1).percent, 95)
})

test('an early-ended lone node keeps its real percentage and history', () => {
  const rail = observe(undefined, '唯一阶段', 42, 'execute', 10_000)
  const early = closeRail(rail, 20_000, false)
  assert.equal(early.steps[0].percent, 42)
  assert.equal(early.steps[0].originalPercent, 42)
  assert.equal(early.steps[0].corrections, 0)
})

test('normal completion closes even a far final estimate to 100 with a correction', () => {
  let rail = observe(undefined, '起点', 0, 'plan', 10_000)
  rail = observe(rail, '阶段一', 30, 'execute', 20_000)
  rail = observe(rail, '阶段二', 38, 'execute', 30_000)
  const completed = closeRail(rail, 40_000, true)
  assert.equal(completed.steps.at(-1).percent, 100)
  assert.equal(completed.steps.at(-1).originalPercent, 38)
  assert.deepEqual(completed.steps.at(-1).correctionHistory, [{ from: 38, to: 100 }])
})

test('a lone node needs no rescale', () => {
  const rail = observe(undefined, 'a', 10, 'plan', 10_000)
  assert.equal(railNeedsRescale(rail), false)
  assert.equal(rescaleRail(rail, 20), rail)
})

test('rescale preserves original percentages and each correction', () => {
  let rail = observe(undefined, 'a', 20, 'execute', 10_000)
  rail = observe(rail, 'a', 60, 'execute', 20_000)
  rail = observe(rail, 'b', 70, 'execute', 30_000)
  rail = observe(rail, 'c', 80, 'execute', 40_000)
  rail = observe(rail, 'd', 40, 'execute', 50_000)
  const once = rescaleRail(rail, 30)
  assert.equal(once.steps[1].percent, 30)
  assert.equal(once.steps[1].originalPercent, 70)
  const twice = rescaleRail(once, 20)
  assert.equal(twice.steps[1].percent, 20)
  assert.deepEqual(twice.steps[1].correctionHistory, [{ from: 70, to: 30 }, { from: 30, to: 20 }])
})

test('node 0 stays at zero when its milestone closes', () => {
  let rail = observe(undefined, '定位问题', 10, 'plan', 10_000)
  rail = observe(rail, '定位问题', 30, 'execute', 20_000)
  rail = observe(rail, '改客户端', 55, 'execute', 30_000)
  assert.equal(rail.steps[0].percent, 0)
  assert.equal(rail.steps[0].corrections, 0)
})

test('strict integer progress naturally caps newly emitted nodes at 101', () => {
  let rail = blankRail(1, 1_000)
  for (let index = 0; index < 150; index += 1) {
    rail = observe(rail, `里程碑 ${index}`, Math.min(100, index), 'execute', 10_000 + index * 1_000)
  }
  assert.equal(rail.steps.length, 101)
  assert.equal(rail.steps[0].seq, 0)
  assert.equal(rail.steps.at(-1).seq, 100)
  assert.equal(rail.steps.at(-1).percent, 100)
  assert.equal(rail.steps.at(-1).label, '里程碑 149')
})

test('legacy retained rails still trim to RAIL_MAX with stable sequence numbers', () => {
  const steps = Array.from({ length: RAIL_MAX + 5 }, (_, index) => ({
    label: `legacy ${index}`, percent: Math.min(100, index), phase: 'execute', at: 10_000 + index * 1_000,
    endedAt: index < RAIL_MAX + 4 ? 11_000 + index * 1_000 : 0, durationMs: 1_000, seq: index,
  }))
  const legacy = { ...blankRail(1, 1_000), steps }
  const bounded = observe(legacy, `legacy ${RAIL_MAX + 4}`, 100, 'execute', 600_000)
  assert.equal(bounded.steps.length, RAIL_MAX)
  assert.equal(bounded.steps[0].seq, 5)
  assert.equal(bounded.steps.at(-1).seq, RAIL_MAX + 4)
})
