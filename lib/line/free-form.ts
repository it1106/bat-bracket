import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import type { ChatCreate } from './llm'
import type { ToolBridge } from './mcp-tools'

export const FALLBACK_TEXT = 'ขออภัย ตอบคำถามนี้ไม่ได้ตอนนี้ / Sorry, I couldn\'t answer that right now. https://batmatch.app'
export const MAX_ROUNDS = 6
export const FREE_FORM_TIMEOUT_MS = 45_000
const MAX_TOKENS = 800
const REPLY_MAX_CHARS = 1_800
const SITE = 'https://batmatch.app'

export type FreeFormResult = {
  text: string
  outcome: 'answered' | 'fallback' | 'timeout'
  rounds: number
  tools: string[]
  promptTokens: number
  completionTokens: number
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

function finish(content: string): string {
  const body = content.trim().slice(0, REPLY_MAX_CHARS).trim()
  return body.includes('batmatch.app') ? body : `${body}\n${SITE}`
}

/** One question, answered with the BatMatch tools. Never throws: any failure,
 *  the round limit or the time limit gives FALLBACK_TEXT. */
export async function answerFreeForm(question: string, deps: {
  create: ChatCreate; model: string; tools: Pick<ToolBridge, 'tools' | 'call'>
  now?: Date; timeoutMs?: number; maxRounds?: number
}): Promise<FreeFormResult> {
  const signal = AbortSignal.timeout(deps.timeoutMs ?? FREE_FORM_TIMEOUT_MS)
  const maxRounds = deps.maxRounds ?? MAX_ROUNDS
  const result: FreeFormResult = { text: FALLBACK_TEXT, outcome: 'fallback', rounds: 0, tools: [], promptTokens: 0, completionTokens: 0 }
  const messages: ChatCompletionMessageParam[] = [
    { role: 'system', content: buildSystemPrompt(deps.now ?? new Date()) },
    { role: 'user', content: question },
  ]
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
        return result
      }
      messages.push({ role: 'assistant', content: message?.content ?? null, tool_calls: calls })
      for (const call of calls) {
        result.tools.push(call.function.name)
        const output = await deps.tools.call(call.function.name, call.function.arguments)
        messages.push({ role: 'tool', tool_call_id: call.id, content: output })
      }
      if (signal.aborted) throw signal.reason
    }
    return result
  } catch {
    if (signal.aborted) result.outcome = 'timeout'
    return result
  }
}
