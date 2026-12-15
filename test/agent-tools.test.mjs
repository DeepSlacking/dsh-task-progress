import assert from 'node:assert/strict'
import test from 'node:test'

import { createAgentToolRegistry } from '../lib/agent-tools.js'

test('the per-Agent registry keeps the catalog visible and gates each Agent set', () => {
  const registry = createAgentToolRegistry()
  const tool = { name: 'report_progress', description: 'test' }
  const dispose = registry.register(tool)
  const first = { id: 'a' }
  const second = { id: 'b' }

  assert.equal(registry.get('report_progress'), tool, 'unscoped catalog view lists the definition')
  assert.deepEqual(registry.getAll().map(item => item.name), ['report_progress'])
  assert.equal(registry.get('report_progress', first), undefined, 'Agents start with no tools')
  assert.deepEqual(registry.getAll(first), [])

  registry.set(first, ['report_progress'])
  assert.equal(registry.get('report_progress', first), tool)
  assert.deepEqual(registry.getAll(first).map(item => item.name), ['report_progress'])
  assert.equal(registry.get('report_progress', second), undefined, 'another Agent stays unchanged')

  registry.set(first, [])
  assert.equal(registry.get('report_progress', first), undefined)

  dispose()
  assert.equal(registry.get('report_progress'), undefined)
  assert.deepEqual(registry.getAll(), [])
})

test('the per-Agent registry rejects an unknown tool name', () => {
  const registry = createAgentToolRegistry()
  registry.register({ name: 'report_progress' })
  assert.throws(() => registry.set({ id: 'a' }, ['missing']), /unregistered tool/)
})
