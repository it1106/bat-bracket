import type { ChatCompletion, ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import { readLlmConfig, type ChatCreate } from '@/lib/line/llm'
import { answerFreeForm, buildSystemPrompt, FALLBACK_TEXT } from '@/lib/line/free-form'

type Msg = ChatCompletion['choices'][0]['message']
const completion = (message: Partial<Msg>, usage?: { prompt_tokens: number; completion_tokens: number }): ChatCompletion => ({
  id: 'c', object: 'chat.completion', created: 0, model: 'm',
  choices: [{ index: 0, finish_reason: 'stop', logprobs: null, message: { role: 'assistant', content: null, refusal: null, ...message } as Msg }],
  ...(usage && { usage: { ...usage, total_tokens: usage.prompt_tokens + usage.completion_tokens } }),
})
const toolCall = (name: string, args: string, id = `call-${name}`) =>
  completion({ tool_calls: [{ id, type: 'function', function: { name, arguments: args } }] })
const answer = (content: string, usage?: { prompt_tokens: number; completion_tokens: number }) => completion({ content }, usage)

function scripted(...queue: ChatCompletion[]) {
  const bodies: Array<{ messages: ChatCompletionMessageParam[]; max_tokens?: number | null }> = []
  const create: jest.MockedFunction<ChatCreate> = jest.fn(async (body, _opts) => {
    bodies.push(JSON.parse(JSON.stringify(body)))
    const next = queue.shift()
    if (!next) throw new Error('script ran out')
    return next
  })
  return { create, bodies }
}
const fakeTools = (result = 'tool-result') => ({
  tools: [{ type: 'function' as const, function: { name: 'find_player', description: 'd', parameters: { type: 'object' } } }],
  call: jest.fn(async () => result),
})
const run = (create: ChatCreate, tools = fakeTools(), extra = {}) =>
  answerFreeForm('วริณ ปีนี้ชนะกี่ครั้ง', { create, model: 'm', tools, now: new Date('2026-12-10T05:00:00Z'), ...extra })

test('readLlmConfig needs key and model', () => {
  expect(readLlmConfig({})).toBeNull()
  expect(readLlmConfig({ LLM_API_KEY: 'k' })).toBeNull()
  expect(readLlmConfig({ LLM_API_KEY: 'k', LLM_MODEL: 'm' }))
    .toEqual({ baseURL: 'https://openrouter.ai/api/v1', apiKey: 'k', model: 'm' })
  expect(readLlmConfig({ LLM_API_KEY: 'k', LLM_MODEL: 'm', LLM_BASE_URL: 'https://api.openai.com/v1' })?.baseURL)
    .toBe('https://api.openai.com/v1')
})

test('direct answer', async () => {
  const { create, bodies } = scripted(answer('Warin won 12'))
  const result = await run(create)
  expect(result.outcome).toBe('answered')
  expect(result.rounds).toBe(1)
  expect(result.text.startsWith('Warin won 12')).toBe(true)
  expect(result.text.endsWith('https://batmatch.app')).toBe(true)
  expect(bodies[0].max_tokens).toBe(4000)
})

test('one tool round', async () => {
  const { create, bodies } = scripted(toolCall('find_player', '{"name":"วริณ"}'), answer('12 wins'))
  const tools = fakeTools('{"hits":1}')
  const result = await run(create, tools)
  expect(tools.call).toHaveBeenCalledWith('find_player', '{"name":"วริณ"}')
  const toolMsg = bodies[1].messages.find(m => m.role === 'tool') as { tool_call_id: string; content: string }
  expect(toolMsg).toEqual(expect.objectContaining({ tool_call_id: 'call-find_player', content: '{"hits":1}' }))
  expect(result.tools).toEqual(['find_player'])
  expect(result.outcome).toBe('answered')
})

test('tool error is passed back to the model', async () => {
  const { create, bodies } = scripted(toolCall('find_player', '{}'), answer('no data'))
  const result = await run(create, fakeTools('Error: boom'))
  expect(JSON.stringify(bodies[1].messages)).toContain('Error: boom')
  expect(result.outcome).toBe('answered')
})

test('stops after max rounds', async () => {
  const { create } = scripted(toolCall('find_player', '{}', 'a'), toolCall('find_player', '{}', 'b'), toolCall('find_player', '{}', 'c'))
  const result = await run(create, fakeTools(), { maxRounds: 3 })
  expect(create).toHaveBeenCalledTimes(3)
  expect(result.outcome).toBe('fallback')
  expect(result.text).toBe(FALLBACK_TEXT)
})

test('timeout falls back', async () => {
  const create: ChatCreate = (_body, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason))
  })
  const result = await run(create, fakeTools(), { timeoutMs: 20 })
  expect(result.outcome).toBe('timeout')
  expect(result.text).toBe(FALLBACK_TEXT)
})

test('model error falls back', async () => {
  const create: ChatCreate = async () => { throw new Error('503') }
  const result = await run(create)
  expect(result.outcome).toBe('fallback')
  expect(result.text).toBe(FALLBACK_TEXT)
})

test('empty model answer falls back', async () => {
  const { create } = scripted(answer('   '))
  expect((await run(create)).text).toBe(FALLBACK_TEXT)
})

test('long answers are cut', async () => {
  const { create } = scripted(answer('x'.repeat(5000)))
  const { text } = await run(create)
  expect(text.length).toBeLessThanOrEqual(1800 + '\nhttps://batmatch.app'.length)
  expect(text.endsWith('https://batmatch.app')).toBe(true)
})

test('an answer that already links BatMatch gets no second link', async () => {
  const { create } = scripted(answer('See https://batmatch.app/leaderboards'))
  expect((await run(create)).text).toBe('See https://batmatch.app/leaderboards')
})

test('token usage is summed', async () => {
  const { create } = scripted(
    completion({ tool_calls: [{ id: 'x', type: 'function', function: { name: 'find_player', arguments: '{}' } }] },
      { prompt_tokens: 100, completion_tokens: 10 }),
    answer('done', { prompt_tokens: 150, completion_tokens: 20 }))
  const result = await run(create)
  expect(result.promptTokens).toBe(250)
  expect(result.completionTokens).toBe(30)
})

test('system prompt carries the date', () => {
  const prompt = buildSystemPrompt(new Date('2026-12-10T20:00:00Z'))
  expect(prompt).toContain('2026-12-11')
  expect(prompt).toContain('unofficial')
})

test('time limit also stops tool calls', async () => {
  const calls = [1, 2, 3].map(i => ({ id: `t${i}`, type: 'function' as const, function: { name: 'find_player', arguments: '{}' } }))
  const { create } = scripted(completion({ tool_calls: calls }), answer('late'))
  const tools = fakeTools()
  tools.call.mockImplementation(() => new Promise(r => setTimeout(() => r('slow'), 40)))
  const result = await run(create, tools, { timeoutMs: 20 })
  expect(tools.call).toHaveBeenCalledTimes(1)
  expect(result.outcome).toBe('timeout')
  expect(result.text).toBe(FALLBACK_TEXT)
})

test('at most four tool calls run per round', async () => {
  const calls = [1, 2, 3, 4, 5, 6].map(i => ({ id: `t${i}`, type: 'function' as const, function: { name: 'find_player', arguments: '{}' } }))
  const { create, bodies } = scripted(completion({ tool_calls: calls }), answer('ok'))
  const tools = fakeTools()
  await run(create, tools)
  expect(tools.call).toHaveBeenCalledTimes(4)
  const toolMsgs = bodies[1].messages.filter(m => m.role === 'tool') as Array<{ tool_call_id: string; content: string }>
  expect(toolMsgs.map(m => m.tool_call_id)).toEqual(['t1', 't2', 't3', 't4', 't5', 't6'])
  expect(toolMsgs.slice(4).map(m => m.content)).toEqual(['Error: too many tool calls in one step', 'Error: too many tool calls in one step'])
})

test('a failed model call records its kind and status, not its message', async () => {
  const err = Object.assign(new Error('provider said: secret prompt text'), { name: 'BadRequestError', status: 400, code: 'invalid_request' })
  const create: ChatCreate = async () => { throw err }
  const result = await run(create)
  expect(result.error).toBe('BadRequestError 400 invalid_request')
})

test('an empty answer records the finish reason', async () => {
  const empty = completion({ content: '' })
  empty.choices[0].finish_reason = 'length'
  const { create } = scripted(empty)
  expect((await run(create)).error).toBe('empty answer (finish_reason=length)')
})

test('failed tool calls are recorded with a short reason', async () => {
  const { create } = scripted(toolCall('query', '{"sql":"SELECT x"}'), answer('no data'))
  const result = await run(create, fakeTools(`Error: no such column: x${' pad'.repeat(50)}`))
  expect(result.toolErrors).toHaveLength(1)
  expect(result.toolErrors[0].startsWith('query: no such column: x')).toBe(true)
  expect(result.toolErrors[0].length).toBeLessThanOrEqual('query: '.length + 80)
})

test('successful tool calls record no errors', async () => {
  const { create } = scripted(toolCall('query', '{}'), answer('ok'))
  expect((await run(create)).toolErrors).toEqual([])
})

test('history goes between the system prompt and the question', async () => {
  const { create, bodies } = scripted(answer('ok'))
  await run(create, fakeTools(), { history: [{ q: 'Ren vs 2012?', a: '79 played', at: 0 }] })
  const msgs = bodies[0].messages
  expect(msgs.map(m => m.role)).toEqual(['system', 'user', 'assistant', 'user'])
  expect(msgs.slice(1).map(m => m.content)).toEqual(['Ren vs 2012?', '79 played', 'วริณ ปีนี้ชนะกี่ครั้ง'])
})

test('no history keeps the old shape', async () => {
  const { create, bodies } = scripted(answer('ok'))
  await run(create)
  expect(bodies[0].messages.map(m => m.role)).toEqual(['system', 'user'])
})

test('a question may take up to ten rounds', async () => {
  const steps = Array.from({ length: 9 }, () => toolCall('query', '{}'))
  const { create } = scripted(...steps, answer('ten rounds'))
  const result = await run(create)
  expect(result).toMatchObject({ outcome: 'answered', text: expect.stringContaining('ten rounds'), rounds: 10 })
})
