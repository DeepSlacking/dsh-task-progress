/** Normalize committed DSH events into the current turn's raw work-step timeline. */
function textOf(message) {
  const content = message && Array.isArray(message.content) ? message.content : []
  return content
    .filter(block => block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join(' ')
    .replace(/\s+/gu, ' ')
    .trim()
}

function short(value, max = 160) {
  return String(value ?? '').replace(/\s+/gu, ' ').trim().slice(0, max)
}

function statusOfReason(reason) {
  const kind = reason !== null && typeof reason === 'object' && typeof reason.kind === 'string' ? reason.kind : ''
  return ['aborted', 'interrupted', 'error', 'timeout'].includes(kind) ? 'error' : 'done'
}

/**
 * Preserve the original event object in every row. Summary fields are only a
 * presentation aid; the raw view never depends on an LLM summary for truth.
 */
export function buildWorkSteps(events, turn) {
  if (!Array.isArray(events) || events.length === 0) return []
  const steps = []
  const toolNames = new Map()
  let inTurn = false
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]
    if (event === null || typeof event !== 'object') continue
    const data = event.data !== null && typeof event.data === 'object' ? event.data : {}
    if (event.type === 'turn/start') {
      inTurn = data.turn === turn
      if (inTurn) {
        steps.push({ id: String(turn) + ':' + String(index), type: event.type, title: '本轮开始', summary: '', status: 'done', time: event.time ?? 0, raw: event })
      }
      continue
    }
    if (!inTurn) continue
    if (event.type === 'turn/end') {
      if (data.turn === turn) {
        steps.push({ id: String(turn) + ':' + String(index), type: event.type, title: '本轮结束', summary: '', status: statusOfReason(data.reason), time: event.time ?? 0, raw: event })
        inTurn = false
      }
      continue
    }
    const base = { id: String(turn) + ':' + String(index), type: event.type, status: 'done', time: event.time ?? 0, raw: event }
    if (event.type === 'step/start') {
      steps.push({ ...base, title: '模型步骤 ' + String(data.step ?? ''), summary: '', status: 'running' })
      continue
    }
    if (event.type === 'step/end') {
      steps.push({ ...base, title: '步骤 ' + String(data.step ?? '') + ' 结束', summary: '', status: statusOfReason(data.reason) })
      continue
    }
    if (event.type === 'tool/call') {
      const name = String(data.name ?? 'tool')
      if (data.callId !== undefined && data.callId !== null) toolNames.set(String(data.callId), name)
      steps.push({ ...base, title: '调用 ' + name, summary: short(data.arguments ?? ''), status: 'running', toolCallId: String(data.callId ?? '') })
      continue
    }
    if (event.type === 'tool/result') {
      const message = data.message !== null && typeof data.message === 'object' ? data.message : {}
      const callId = message.toolCallId !== undefined && message.toolCallId !== null ? String(message.toolCallId) : ''
      const name = toolNames.get(callId) ?? 'tool'
      steps.push({
        ...base, title: name + ' 结果', summary: short(textOf(message) || data.error?.message || data.error || 'no output'),
        status: message.isError === true || (data.error !== undefined && data.error !== null) ? 'error' : 'done', toolCallId: callId,
      })
      continue
    }
    if (event.type === 'todo/write') {
      const todos = Array.isArray(data.todos) ? data.todos : []
      const done = todos.filter(item => item !== null && typeof item === 'object' && item.status === 'completed').length
      steps.push({ ...base, title: '更新待办 ' + done + '/' + todos.length, summary: '' })
      continue
    }
    if (event.type === 'user/message') {
      steps.push({ ...base, title: '用户输入', summary: short(textOf(data)) })
      continue
    }
    if (event.type === 'assistant/message') {
      const message = data.message !== null && typeof data.message === 'object' ? data.message : data
      steps.push({ ...base, title: '助手输出', summary: short(textOf(message)) })
      continue
    }
    if (event.type === 'request/header') {
      const config = data.header !== null && typeof data.header === 'object' ? data.header.config : undefined
      steps.push({ ...base, title: '模型路由', summary: short((config?.provider ?? '') + '/' + (config?.model ?? '')) })
      continue
    }
    // Unknown/new DSH events remain visible instead of being silently dropped.
    steps.push({ ...base, title: String(event.type), summary: short(data.text ?? data.message ?? '') })
  }
  return steps
}
