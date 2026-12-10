import { createHmac, timingSafeEqual } from 'node:crypto'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { getRanking } from '@/mcp/batmatch-db/ranking'
import { inFlight, runInBackground } from '@/lib/line/background'
import { answerFreeForm, FALLBACK_TEXT } from '@/lib/line/free-form'
import { createChatCreate, readLlmConfig, type LlmConfig } from '@/lib/line/llm'
import { openBatmatchTools } from '@/lib/line/mcp-tools'
import { readMemory, saveTurn } from '@/lib/line/memory'

export const runtime = 'nodejs'

const MAX_BODY = 256 * 1024
const MAX_EVENTS = 4096
const SEEN_MS = 5 * 60_000
const RANK_LIMIT = 5
const RANK_COMMAND = /^!bat[ \t]+ranking[ \t]+((?:BS|GS|BD|GD|XD)[ \t]+U[1-9]\d?|MS|WS|MD|WD|XD)$/i
const USER_ID = /^U[0-9a-f]{32}$/
const GROUP_ID = /^C[0-9a-f]{32}$/
const REPLY_URL = 'https://api.line.me/v2/bot/message/reply'
const LOADING_URL = 'https://api.line.me/v2/bot/chat/loading/start'
const FREE_FORM = /^!bat[ \t]+(\S[\s\S]*)$/i
/** Text already addressed to the bot. In a DM everything is, so the prefix is optional there. */
const HAS_PREFIX = /^!bat(?![^\s])/i
const QUESTION_MAX_CHARS = 500
const MAX_IN_FLIGHT = 2
const TOO_LONG = 'Please keep questions under 500 characters.'
const BUSY = 'BatMatch is busy, try again in a minute.'
const UNAVAILABLE = 'BatMatch rankings are temporarily unavailable. https://batmatch.app/leaderboards'
const recentEvents = new Map<string, number>()
/** Unknown DM senders told their ID, so a chatty one gets it once per window. */
const idReplies = new Map<string, number>()
const ID_REPLY_MS = 10 * 60_000
const MAX_ID_REPLIES = 1000
const idReply = (userId: string) =>
  `LINE user ID ของคุณ:\n${userId}\n\nส่ง ID นี้ให้ผู้ดูแล BatMatch เพื่อขอใช้งาน\n(Your LINE user ID. Send it to the BatMatch admin to get access.)`

function claimIdReply(userId: string, now = Date.now()): boolean {
  for (const [id, until] of Array.from(idReplies)) if (until <= now) idReplies.delete(id)
  if (idReplies.has(userId) || idReplies.size >= MAX_ID_REPLIES) return false
  idReplies.set(userId, now + ID_REPLY_MS)
  return true
}

const lineEvent = z.object({
  type: z.string(), mode: z.string().optional(),
  source: z.object({
    type: z.string(), groupId: z.string().optional(), userId: z.string().optional(), roomId: z.string().optional(),
  }).optional(),
  message: z.object({ type: z.string(), text: z.string().optional(), quoteToken: z.string().max(256).optional() }).optional(),
  replyToken: z.string().min(1).max(256).optional(),
  webhookEventId: z.string().min(1).max(128).optional(),
})
const envelope = z.object({ events: z.array(z.unknown()) })
const ranking = z.object({
  boards: z.array(z.object({
    publishDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    entries: z.array(z.object({ rank: z.number(), players: z.array(z.string().min(1)).min(1).max(2), points: z.number() })),
  })).length(1),
})

// A small bound is enforced while reading, including chunked requests.
async function readBody(request: Request): Promise<Buffer | null> {
  if (Number(request.headers.get('content-length')) > MAX_BODY) return null
  if (!request.body) return Buffer.alloc(0)
  const reader = request.body.getReader()
  try {
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks, size)
      size += value.length
      if (size > MAX_BODY) {
        void reader.cancel().catch(() => {})
        return null
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
}

function claimEvent(id: string): boolean {
  const now = Date.now()
  const entries = recentEvents.entries()
  for (let cursor = entries.next(); !cursor.done; cursor = entries.next()) {
    const [key, expires] = cursor.value
    if (expires > now) break
    recentEvents.delete(key)
  }
  if (recentEvents.has(id) || recentEvents.size >= MAX_EVENTS) return false
  recentEvents.set(id, now + SEEN_MS)
  return true
}

async function rankingReply(category: string): Promise<string> {
  const client = new Client({ name: 'batmatch-line', version: '1.0.0' })
  const db = process.env.BATMATCH_DB || path.join(process.cwd(), '.cache', 'batmatch.db')
  const server = new McpServer({ name: 'batmatch-line-ranking', version: '1.0.0' })
  server.registerTool('get_ranking', { description: 'Read the selected published BAT board.', inputSchema: {},
    annotations: { readOnlyHint: true, destructiveHint: false } }, async () => ({
    content: [{ type: 'text', text: JSON.stringify(await getRanking({
      provider: 'bat', category, limit: RANK_LIMIT, publishedBoardCacheDir: path.join(path.dirname(db), 'players'),
    })) }],
  }))
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  try {
    await server.connect(serverTransport)
    await client.connect(clientTransport, { timeout: 3000 })
    // Fixed tool name and empty MCP arguments. Only the validated category selects the board.
    const result = await client.callTool({ name: 'get_ranking', arguments: {} }, undefined, { timeout: 3000 })
    const block = Array.isArray(result.content) ? result.content[0] : undefined
    if (result.isError || block?.type !== 'text') return UNAVAILABLE
    const [board] = ranking.parse(JSON.parse(block.text)).boards
    if (!board.entries.length) return UNAVAILABLE
    const rows = board.entries.slice(0, RANK_LIMIT).map(({ rank, players, points }) => {
      const names = players.map(name => name.replace(/\s+/g, ' ').trim().slice(0, 120)).join(' / ')
      return `${rank}. ${names} — ${points.toLocaleString('en-US')} pts`
    })
    return [`BAT ${category} rankings · published ${board.publishDate}`, ...rows,
      'Unofficial BatMatch mirror: https://batmatch.app/leaderboards'].join('\n')
  } finally {
    await Promise.allSettled([client.close(), server.close()])
  }
}

async function replyToLine(token: string, replyToken: string, text: string, quoteToken?: string) {
  try {
    const response = await fetch(REPLY_URL, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ replyToken, messages: [{ type: 'text', text, ...(quoteToken && { quoteToken }) }] }),
    })
    void response.body?.cancel().catch(() => {})
    if (!response.ok) console.warn('[line-webhook] LINE reply rejected', response.status)
    // A rejected request leaves the reply token unused: resend without the quote.
    if (response.status === 400 && quoteToken) await replyToLine(token, replyToken, text)
  } catch {
    console.warn('[line-webhook] LINE reply request failed')
  }
}

function showLoading(token: string, chatId: string): void {
  fetch(LOADING_URL, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ chatId, loadingSeconds: 60 }),
  }).then(r => { void r.body?.cancel().catch(() => {}) }, () => {})
}

/** Where a free-form question came from. memoryKey is absent when LINE sent
 *  no user ID; quoteToken is set only for group replies. */
type Chat = { kind: 'dm' | 'group'; memoryKey?: string; quoteToken?: string }

/** Answers one question after the webhook has returned. Logs metadata only. */
async function answerInBackground(token: string, replyToken: string, question: string, cfg: LlmConfig, chat: Chat): Promise<void> {
  const started = Date.now()
  const history = chat.memoryKey ? readMemory(chat.memoryKey) : []
  let text = FALLBACK_TEXT
  let log: Record<string, unknown> = { model: cfg.model, rounds: 0, tools: [], promptTokens: 0, completionTokens: 0, outcome: 'error', chat: chat.kind, memory: history.length }
  try {
    const tools = await openBatmatchTools()
    try {
      const result = await answerFreeForm(question, { create: createChatCreate(cfg), model: cfg.model, tools, history })
      text = result.text
      if (result.outcome === 'answered' && chat.memoryKey) saveTurn(chat.memoryKey, question, result.text)
      log = { model: cfg.model, rounds: result.rounds, tools: result.tools,
        promptTokens: result.promptTokens, completionTokens: result.completionTokens, outcome: result.outcome, chat: chat.kind, memory: history.length,
        ...(result.toolErrors?.length && { toolErrors: result.toolErrors }),
        ...(result.error && { error: result.error }) }
    } finally {
      await tools.close()
    }
  } catch { /* tools failed to open: reply with the fallback */ }
  await replyToLine(token, replyToken, text, chat.quoteToken)
  console.info('[line-freeform]', JSON.stringify({ ...log, ms: Date.now() - started }))
}

export async function POST(request: Request): Promise<Response> {
  const secret = process.env.LINE_CHANNEL_SECRET
  if (!secret) return new Response(null, { status: 503 })
  const signature = request.headers.get('x-line-signature')
  if (!signature || !/^[A-Za-z0-9+/]{43}=$/.test(signature)) return new Response(null, { status: 401 })

  let body: Buffer | null
  try { body = await readBody(request) } catch { return new Response(null, { status: 400 }) }
  if (!body) return new Response(null, { status: 413 })
  const expected = createHmac('sha256', secret).update(body).digest()
  if (!timingSafeEqual(Buffer.from(signature, 'base64'), expected)) return new Response(null, { status: 401 })

  let payload: z.infer<typeof envelope>
  try { payload = envelope.parse(JSON.parse(body.toString('utf8'))) } catch {
    return new Response(null, { status: 400 })
  }
  // Log the ID of any group the bot is added to, so it can be configured.
  for (const item of payload.events) {
    const joined = lineEvent.safeParse(item)
    const groupId = joined.success && joined.data.type === 'join' && joined.data.source?.type === 'group'
      ? joined.data.source.groupId : undefined
    if (groupId && GROUP_ID.test(groupId)) console.info('[line-webhook] joined group', groupId)
  }
  const mode = process.env.LINE_PILOT_MODE ?? 'group'
  const group = mode === 'group' || mode === 'both' ? process.env.LINE_ALLOWED_GROUP_ID || undefined : undefined
  // A comma-separated list. One bad entry turns DMs off rather than guessing.
  const userList = mode === 'dm' || mode === 'both' ? process.env.LINE_ALLOWED_USER_ID?.split(/[ \t]*,[ \t]*/) : undefined
  const users = new Set(userList?.every(u => USER_ID.test(u)) ? userList : [])
  const dmEnabled = users.size > 0
  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN
  if (!token || (!group && !dmEnabled)) return new Response(null, { status: 200 })
  for (const item of payload.events) {
    const parsed = lineEvent.safeParse(item)
    if (!parsed.success) continue
    const event = parsed.data
    const source = event.source
    const sender = source?.userId
    const isDm = dmEnabled && source?.type === 'user' && sender !== undefined && users.has(sender) &&
      source.groupId === undefined && source.roomId === undefined
    const isGroup = group !== undefined && source?.type === 'group' && source.groupId === group
    if (!isDm && !isGroup) {
      // A 1:1 sender who is not on the list gets their own user ID, so they
      // can ask to be added. Never in a group or room, never the bot's answers.
      if (dmEnabled && source?.type === 'user' && sender && USER_ID.test(sender) &&
        source.groupId === undefined && source.roomId === undefined && event.mode === 'active' &&
        event.type === 'message' && event.replyToken && event.webhookEventId &&
        claimEvent(event.webhookEventId) && claimIdReply(sender)) {
        await replyToLine(token, event.replyToken, idReply(sender))
      }
      continue
    }
    if (event.mode !== 'active' || event.type !== 'message' ||
      event.message?.type !== 'text' || !event.replyToken || !event.webhookEventId) continue
    const raw = event.message.text?.trim() ?? ''
    const text = isDm && raw && !HAS_PREFIX.test(raw) ? `!bat ${raw}` : raw
    const match = RANK_COMMAND.exec(text)
    if (!match) {
      const question = FREE_FORM.exec(text)?.[1].trim()
      const cfg = question && (isDm || (isGroup && mode === 'both')) ? readLlmConfig() : null
      if (!question || !cfg || !claimEvent(event.webhookEventId)) continue
      const chat: Chat = isDm ? { kind: 'dm', memoryKey: sender }
        : { kind: 'group', memoryKey: sender && USER_ID.test(sender) ? `${group}:${sender}` : undefined,
            quoteToken: event.message.quoteToken }
      if (question.length > QUESTION_MAX_CHARS) { await replyToLine(token, event.replyToken, TOO_LONG, chat.quoteToken); continue }
      if (inFlight() >= MAX_IN_FLIGHT) { await replyToLine(token, event.replyToken, BUSY, chat.quoteToken); continue }
      if (isDm) showLoading(token, sender as string)
      const replyToken = event.replyToken
      runInBackground(() => answerInBackground(token, replyToken, question, cfg, chat))
      continue
    }
    const category = match[1].toUpperCase().replace(/[ \t]+/g, ' ')
    if (isGroup && mode === 'group' && category !== 'BS U15') continue
    if (!claimEvent(event.webhookEventId)) continue

    const reply = await rankingReply(category).catch(() => UNAVAILABLE)
    await replyToLine(token, event.replyToken, reply)
  }
  return new Response(null, { status: 200 })
}
