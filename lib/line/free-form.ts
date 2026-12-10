import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import type { ChatCreate } from './llm'
import type { MemoryTurn } from './memory'
import type { ToolBridge } from './mcp-tools'

export const FALLBACK_TEXT = 'ขออภัย ตอบคำถามนี้ไม่ได้ตอนนี้ / Sorry, I couldn\'t answer that right now. https://batmatch.app'
export const MAX_ROUNDS = 10
export const FREE_FORM_TIMEOUT_MS = 45_000
// Reasoning models count their reasoning against this cap, and SQL with long
// URL-encoded player keys is long: 800 cut tool-call arguments off mid-string.
const MAX_TOKENS = 4000
const REPLY_MAX_CHARS = 1_800
const MAX_CALLS_PER_ROUND = 4
const TOO_MANY_CALLS = 'Error: too many tool calls in one step'
const SITE = 'https://batmatch.app'

export type FreeFormResult = {
  text: string
  outcome: 'answered' | 'fallback' | 'timeout'
  rounds: number
  tools: string[]
  /** One "tool: reason" entry per failed tool call, reason cut to 80 characters. */
  toolErrors: string[]
  promptTokens: number
  completionTokens: number
  /** Why the answer fell back: error kind, HTTP status and code only, never a message. */
  error?: string
}

export function buildSystemPrompt(now: Date): string {
  const today = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' })
  return [
    'You answer questions in a LINE chat for BatMatch, an unofficial mirror of Badminton Association of Thailand (BAT) and BWF junior tournament data.',
    'Answer in the language of the question (Thai or English), in plain text with no Markdown, in a few short lines.',
    'Use the tools for every fact. If the data does not hold the answer, say so; never guess names, dates or numbers.',
    'Call describe_schema before writing SQL for the query tool, and prefer the player_matches view for player questions.',
    `Today is ${today} (Asia/Bangkok).`,
  ].join('\n')
}

/** Rejects when the signal aborts, so a slow tool call can't outlast the time limit. */
function aborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason)
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
}

function describeError(err: unknown): string {
  const e = err as { name?: unknown; status?: unknown; code?: unknown }
  return [e?.name, e?.status, e?.code].filter(v => typeof v === 'string' || typeof v === 'number').join(' ') || 'unknown error'
}

function finish(content: string): string {
  const body = content.trim().slice(0, REPLY_MAX_CHARS).trim()
  return body.includes('batmatch.app') ? body : `${body}\n${SITE}`
}

/** One question, answered with the BatMatch tools. Never throws: any failure,
 *  the round limit or the time limit gives FALLBACK_TEXT. */
export async function answerFreeForm(question: string, deps: {
  create: ChatCreate; model: string; tools: Pick<ToolBridge, 'tools' | 'call'>
  now?: Date; timeoutMs?: number; maxRounds?: number
  /** Earlier answered exchanges in this chat, oldest first. */
  history?: MemoryTurn[]
}): Promise<FreeFormResult> {
  const signal = AbortSignal.timeout(deps.timeoutMs ?? FREE_FORM_TIMEOUT_MS)
  const maxRounds = deps.maxRounds ?? MAX_ROUNDS
  const result: FreeFormResult = { text: FALLBACK_TEXT, outcome: 'fallback', rounds: 0, tools: [], toolErrors: [], promptTokens: 0, completionTokens: 0 }
  const messages: ChatCompletionMessageParam[] = [
    { role: 'system', content: buildSystemPrompt(deps.now ?? new Date()) },
    ...(deps.history ?? []).flatMap((t): ChatCompletionMessageParam[] =>
      [{ role: 'user', content: t.q }, { role: 'assistant', content: t.a }]),
    { role: 'user', content: question },
  ]
  const stop = aborted(signal)
  stop.catch(() => {})
  try {
    while (result.rounds < maxRounds) {
      const completion = await deps.create({
        model: deps.model, messages, tools: deps.tools.tools, tool_choice: 'auto', max_tokens: MAX_TOKENS,
      }, { signal })
      result.rounds++
      result.promptTokens += completion.usage?.prompt_tokens ?? 0
      result.completionTokens += completion.usage?.completion_tokens ?? 0
      const message = completion.choices[0]?.message
      const calls = (message?.tool_calls ?? []).filter(c => c.type === 'function')
      if (!calls.length) {
        const content = message?.content?.trim()
        if (content) { result.text = finish(content); result.outcome = 'answered' }
        else result.error = `empty answer (finish_reason=${completion.choices[0]?.finish_reason ?? 'none'})`
        return result
      }
      messages.push({ role: 'assistant', content: message?.content ?? null, tool_calls: calls })
      for (let i = 0; i < calls.length; i++) {
        const call = calls[i]
        if (i >= MAX_CALLS_PER_ROUND) {
          messages.push({ role: 'tool', tool_call_id: call.id, content: TOO_MANY_CALLS })
          continue
        }
        if (signal.aborted) throw signal.reason
        result.tools.push(call.function.name)
        const output = await Promise.race([deps.tools.call(call.function.name, call.function.arguments), stop])
        if (output.startsWith('Error:')) result.toolErrors.push(`${call.function.name}: ${output.slice(6).trim().slice(0, 80)}`)
        messages.push({ role: 'tool', tool_call_id: call.id, content: output })
      }
    }
    return result
  } catch (err) {
    if (signal.aborted) result.outcome = 'timeout'
    else result.error = describeError(err)
    return result
  }
}
