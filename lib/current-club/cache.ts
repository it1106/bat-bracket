import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { matchDbPath } from '@/lib/match-db/schema'

/** The club (สโมสร) on a BAT player's profile, by match-DB player key. */
export type ClubEntry = { club: string | null; profileUrl: string; fetchedAt: string }

const entrySchema = z.object({ club: z.string().nullable(), profileUrl: z.string(), fetchedAt: z.string() })

export function currentClubFile(): string {
  return path.join(path.dirname(matchDbPath()), 'players', 'bat-current-club.json')
}

/** Entries that parse; a missing file is empty. Throws on any other read or
 *  JSON error, so a writer never replaces a file it could not read. */
function readStrict(file: string): Record<string, ClubEntry> {
  let text: string
  try { text = fs.readFileSync(file, 'utf8') } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw err
  }
  const raw = z.record(z.string(), z.unknown()).parse(JSON.parse(text))
  const out: Record<string, ClubEntry> = {}
  for (const [k, v] of Object.entries(raw)) {
    const e = entrySchema.safeParse(v)
    if (e.success) out[k] = e.data
  }
  return out
}

export function readClubCache(file = currentClubFile()): Record<string, ClubEntry> {
  try { return readStrict(file) } catch { return {} }
}

/** Read-modify-write of one entry; the file is replaced atomically. */
export function writeClubEntry(key: string, entry: ClubEntry, file = currentClubFile()): void {
  const all = readStrict(file)
  all[key] = entry
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(all))
  fs.renameSync(tmp, file)
}
