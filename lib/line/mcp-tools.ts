import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { ChatCompletionFunctionTool } from 'openai/resources/chat/completions'
import { createBatmatchDbServer } from '@/mcp/batmatch-db/server'
import { liveSchedulePath } from '@/lib/match-db/live'
import { MatchDbReader } from '@/lib/match-db/query'
import { matchDbPath } from '@/lib/match-db/schema'

export const TOOL_RESULT_MAX_CHARS = 12_000
const TOOL_TIMEOUT_MS = 10_000
const TRUNCATED = '…[truncated]'

export type ToolBridge = {
  tools: ChatCompletionFunctionTool[]
  /** Runs one tool. Never throws: failures come back as "Error: …" text for the model. */
  call(name: string, rawArgs: string): Promise<string>
  close(): Promise<void>
}

/** The BatMatch MCP server, in-process, exposed as chat-completion function tools.
 *  The model reaches only these read-only tools. */
export async function openBatmatchTools(opts: { dbFile?: string; rankingDir?: string; maxResultChars?: number } = {}): Promise<ToolBridge> {
  // matchDbPath(), not the MCP server's serverDbPath(): inside the Next build
  // __dirname points into .next/server, so every path is derived from dbFile here.
  const dbFile = opts.dbFile ?? matchDbPath()
  const dataDir = path.dirname(dbFile)
  const maxChars = opts.maxResultChars ?? TOOL_RESULT_MAX_CHARS
  const reader = new MatchDbReader(dbFile)
  const server = createBatmatchDbServer(reader, {
    liveFile: liveSchedulePath(dbFile),
    aliasFile: path.join(dataDir, 'search-aliases.json'),
    rankingDir: opts.rankingDir ?? path.join(dataDir, 'players'),
  })
  const client = new Client({ name: 'batmatch-line-free-form', version: '1.0.0' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport, { timeout: TOOL_TIMEOUT_MS })
  const close = async () => {
    await Promise.allSettled([client.close(), server.close()])
    try { reader.close() } catch { /* already closed */ }
  }

  let listed
  try { listed = await client.listTools(undefined, { timeout: TOOL_TIMEOUT_MS }) } catch (err) { await close(); throw err }
  const names = new Set(listed.tools.map(t => t.name))
  const tools: ChatCompletionFunctionTool[] = listed.tools.map(t => ({
    type: 'function',
    function: { name: t.name, description: t.description ?? '', parameters: t.inputSchema as Record<string, unknown> },
  }))

  const call = async (name: string, rawArgs: string): Promise<string> => {
    try {
      if (!names.has(name)) return `Error: unknown tool ${name}`
      const args: unknown = rawArgs.trim() ? JSON.parse(rawArgs) : {}
      if (!args || typeof args !== 'object' || Array.isArray(args)) return 'Error: arguments must be a JSON object'
      const result = await client.callTool({ name, arguments: args as Record<string, unknown> }, undefined, { timeout: TOOL_TIMEOUT_MS })
      const block = Array.isArray(result.content) ? result.content.find(c => c.type === 'text') : undefined
      const text = block && 'text' in block && typeof block.text === 'string' ? block.text : ''
      const out = result.isError ? `Error: ${text || 'tool failed'}` : text
      return out.length > maxChars ? out.slice(0, maxChars) + TRUNCATED : out
    } catch (err) {
      return `Error: ${err instanceof Error ? err.message : String(err)}`
    }
  }
  return { tools, call, close }
}
