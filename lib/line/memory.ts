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
    const target = chatFile(opts.dir ?? memoryDir(), userId)
    const turns = fresh(file.parse(JSON.parse(fs.readFileSync(target, 'utf8'))).turns, opts.now ?? Date.now())
    if (turns.length === 0) fs.rmSync(target, { force: true })
    return turns.slice(-MEMORY_TURNS)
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
      { q: q.slice(0, MEMORY_TEXT_MAX_CHARS), a: cutKeepingLink(a), at: now }].slice(-MEMORY_TURNS)
    const tmp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    fs.writeFileSync(tmp, JSON.stringify({ turns }), { mode: 0o600 })
    fs.renameSync(tmp, target)
    removeStale(dir)
    // Delete this chat's text once it expires, even if no one writes again.
    setTimeout(() => removeStale(dir), MEMORY_TTL_MS + 1_000).unref()
  } catch { /* memory is best-effort */ }
}

/** Cuts text to the memory limit, keeping a trailing link line (the reply's
 *  BatMatch link) intact at the end. */
function cutKeepingLink(text: string): string {
  if (text.length <= MEMORY_TEXT_MAX_CHARS) return text
  const tail = /\nhttps?:\/\/\S+$/.exec(text)?.[0] ?? ''
  return text.slice(0, MEMORY_TEXT_MAX_CHARS - tail.length) + tail
}

/** Deletes chat and leftover temp files untouched for longer than the memory lasts. */
function removeStale(dir: string): void {
  const cutoff = Date.now() - MEMORY_TTL_MS
  try {
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.json') && !name.endsWith('.tmp')) continue
      const full = path.join(dir, name)
      try { if (fs.statSync(full).mtimeMs < cutoff) fs.unlinkSync(full) } catch { /* gone already */ }
    }
  } catch { /* folder gone */ }
}
