import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { matchDbPath } from '@/lib/match-db/schema'

/** Short per-chat memory for free-form LINE questions, shared by every PM2
 *  process through one small JSON file per chat. File names are a hash of the
 *  LINE user ID; the ID itself is never written. Nothing here throws. */

export type MemoryTurn = { q: string; a: string; at: number }
export const MEMORY_TURNS = 3
export const MEMORY_TTL_MS = 600_000
const MEMORY_TEXT_MAX_CHARS = 1_800

const file = z.object({ turns: z.array(z.object({ q: z.string(), a: z.string(), at: z.number() })) })

export function memoryDir(): string {
  return path.join(path.dirname(matchDbPath()), 'line-memory')
}

function chatFile(dir: string, userId: string): string {
  return path.join(dir, `${createHash('sha256').update(userId).digest('hex')}.json`)
}

function fresh(turns: MemoryTurn[], now: number): MemoryTurn[] {
  return turns.filter(t => t.at <= now && now - t.at <= MEMORY_TTL_MS)
}

export function readMemory(userId: string, opts: { dir?: string; now?: number } = {}): MemoryTurn[] {
  try {
    const raw = fs.readFileSync(chatFile(opts.dir ?? memoryDir(), userId), 'utf8')
    return fresh(file.parse(JSON.parse(raw)).turns, opts.now ?? Date.now()).slice(-MEMORY_TURNS)
  } catch {
    return []
  }
}

export function saveTurn(userId: string, q: string, a: string, opts: { dir?: string; now?: number } = {}): void {
  const dir = opts.dir ?? memoryDir()
  const now = opts.now ?? Date.now()
  try {
    fs.mkdirSync(dir, { recursive: true })
    const target = chatFile(dir, userId)
    const turns = [...readMemory(userId, { dir, now }),
      { q: q.slice(0, MEMORY_TEXT_MAX_CHARS), a: a.slice(0, MEMORY_TEXT_MAX_CHARS), at: now }].slice(-MEMORY_TURNS)
    const tmp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    fs.writeFileSync(tmp, JSON.stringify({ turns }))
    fs.renameSync(tmp, target)
    prune(dir, target)
  } catch { /* memory is best-effort */ }
}

/** Deletes other chats' files untouched for longer than the memory lasts. */
function prune(dir: string, keep: string): void {
  const cutoff = Date.now() - MEMORY_TTL_MS
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name)
    if (full === keep || !name.endsWith('.json')) continue
    try { if (fs.statSync(full).mtimeMs < cutoff) fs.unlinkSync(full) } catch { /* gone already */ }
  }
}
