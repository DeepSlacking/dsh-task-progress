import assert from 'node:assert/strict'
import test from 'node:test'

import { buildWorkSteps } from '../lib/worksteps.js'

test('raw work steps preserve the current turn, tool links, status and original event object', () => {
  const old = { type: 'user/message', time: 1, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '旧轮次' }] } }
  const toolCall = { type: 'tool/call', time: 12, data: { turn: 2, step: 1, name: 'bash', callId: 'c1', arguments: '{"command":"npm test"}' } }
  const toolResult = { type: 'tool/result', time: 13, data: { turn: 2, step: 1, message: { toolCallId: 'c1', isError: true, content: [{ type: 'text', text: 'failed' }] } } }
  const unknown = { type: 'future/event', time: 14, data: { turn: 2, text: 'future fact' } }
  const events = [
    { type: 'turn/start', time: 1, data: { turn: 1 } }, old,
    { type: 'turn/end', time: 2, data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'turn/start', time: 10, data: { turn: 2 } }, toolCall, toolResult, unknown,
    { type: 'turn/end', time: 15, data: { turn: 2, reason: { kind: 'completed' } } },
  ]
  const steps = buildWorkSteps(events, 2)
  assert.equal(steps.length, 5)
  assert.equal(steps[1].title, '调用 bash')
  assert.equal(steps[2].title, 'bash 结果')
  assert.equal(steps[2].status, 'error')
  assert.equal(steps[2].toolCallId, 'c1')
  assert.equal(steps[3].title, 'future/event', 'unknown DSH events stay visible')
  assert.equal(steps[4].status, 'done')
  assert.deepEqual(steps[1].raw, toolCall, 'the original committed event is retained')
  assert.ok(steps.every(step => !step.raw || step.raw.data?.turn !== 1))
})

test('raw work steps reset at a new turn and preserve normal turn boundaries', () => {
  const events = [
    { type: 'turn/start', time: 1, data: { turn: 1 } },
    { type: 'assistant/message', time: 2, data: { turn: 1, message: { content: [{ type: 'text', text: '完成' }] } } },
    { type: 'turn/end', time: 3, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
  const steps = buildWorkSteps(events, 1)
  assert.deepEqual(steps.map(step => step.title), ['本轮开始', '助手输出', '本轮结束'])
  assert.equal(steps[1].summary, '完成')
  assert.deepEqual(buildWorkSteps(events, 2), [])
  const nullableError = { type: 'tool/result', time: 20, data: { turn: 3, message: { toolCallId: 'c', content: [{ type: 'text', text: 'ok' }] }, error: null } }
  const normalized = buildWorkSteps([{ type: 'turn/start', time: 19, data: { turn: 3 } }, nullableError], 3)
  assert.equal(normalized[1].status, 'done', 'error:null is a successful result')
})
