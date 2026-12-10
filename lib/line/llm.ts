import OpenAI from 'openai'
import type { ChatCompletion, ChatCompletionCreateParamsNonStreaming } from 'openai/resources/chat/completions'

export type LlmConfig = { baseURL: string; apiKey: string; model: string }
export type ChatCreate = (body: ChatCompletionCreateParamsNonStreaming, opts: { signal: AbortSignal }) => Promise<ChatCompletion>

const DEFAULT_BASE_URL = 'https://openrouter.ai/api/v1'

/** Free-form answers are on only when both a key and a model are set. */
export function readLlmConfig(env: Record<string, string | undefined> = process.env): LlmConfig | null {
  const apiKey = env.LLM_API_KEY?.trim()
  const model = env.LLM_MODEL?.trim()
  if (!apiKey || !model) return null
  return { baseURL: env.LLM_BASE_URL?.trim() || DEFAULT_BASE_URL, apiKey, model }
}

/** An OpenAI-format chat client for any compatible provider (OpenRouter by default). */
export function createChatCreate(cfg: LlmConfig): ChatCreate {
  const client = new OpenAI({
    baseURL: cfg.baseURL, apiKey: cfg.apiKey, maxRetries: 0,
    defaultHeaders: { 'HTTP-Referer': 'https://batmatch.app', 'X-Title': 'BatMatch LINE' },
  })
  return (body, { signal }) => client.chat.completions.create(body, { signal })
}
