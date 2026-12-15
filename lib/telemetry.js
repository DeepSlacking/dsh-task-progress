/** Local diagnostics helpers. Estimates are never presented as provider billing. */
export function estimateTokens(value) {
  const text = String(value ?? '')
  if (text === '') return 0
  let units = 0
  for (const char of text) {
    if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(char)) units += 1
    else if (/\s/u.test(char)) units += 0.05
    else units += 0.25
  }
  return Math.max(1, Math.ceil(units))
}

function numberOf(value, names) {
  for (const name of names) {
    const number = Number(value?.[name])
    if (Number.isFinite(number) && number >= 0) return number
  }
  return undefined
}

export function usageFromChunks(chunks, system, prompt, rawReport) {
  let latest
  for (const chunk of Array.isArray(chunks) ? chunks : []) {
    if (chunk === null || typeof chunk !== 'object') continue
    latest = chunk.usage ?? chunk.reason?.usage ?? chunk.response?.usage ?? chunk.result?.usage ?? latest
  }
  const actualInput = numberOf(latest, ['inputTokens', 'promptTokens', 'input_tokens', 'prompt_tokens'])
  const actualOutput = numberOf(latest, ['outputTokens', 'completionTokens', 'output_tokens', 'completion_tokens'])
  const actualTotal = numberOf(latest, ['totalTokens', 'total_tokens'])
  if (actualInput !== undefined && actualOutput !== undefined) {
    return { input: actualInput, output: actualOutput, total: actualTotal ?? actualInput + actualOutput, estimated: false }
  }
  const input = estimateTokens(system) + estimateTokens(prompt)
  const estimatedOutput = estimateTokens(rawReport)
  const output = actualOutput ?? estimatedOutput
  return { input, output, total: actualTotal ?? input + output, estimated: true }
}

export function addUsage(left, right) {
  return {
    input: left.input + right.input,
    output: left.output + right.output,
    total: left.total + right.total,
    estimated: left.estimated === true || right.estimated === true,
  }
}
