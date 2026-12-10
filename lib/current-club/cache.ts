import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { matchDbPath } from '@/lib/match-db/schema'

/** The club (สโมสร) on a BAT player's profile, by match-DB player key. */
export type ClubEntry = { club: string | null; profileUrl: string; fetchedAt: string }

const entrySchema = z.object({ club: z.string().nullable(), profileUrl: z.string(), fetchedAt: z.string() })
const fileSchema = z.record(z.string(), entrySchema)

export function currentClubFile(): string {
  return path.join(path.dirname(matchDbPath()), 'players', 'bat-current-club.json')
}

export function readClubCache(file = currentClubFile()): Record<string, ClubEntry> {
  try { return fileSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8'))) } catch { return {} }
}

/** Read-modify-write of one entry; the file is replaced atomically. */
export function writeClubEntry(key: string, entry: ClubEntry, file = currentClubFile()): void {
  const all = readClubCache(file)
  all[key] = entry
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(all))
  fs.renameSync(tmp, file)
}
