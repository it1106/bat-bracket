import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { currentClubFile } from './cache'

/** A player's profile club seen to differ from the last check. The move
 *  happened between previousCheckAt and noticedAt. */
export type ClubChange = {
  playerKey: string
  fromClub: string | null
  toClub: string | null
  noticedAt: string
  previousCheckAt: string
}

const changeSchema = z.object({
  playerKey: z.string(), fromClub: z.string().nullable(), toClub: z.string().nullable(),
  noticedAt: z.string(), previousCheckAt: z.string(),
})

export function clubChangesFile(cacheFile = currentClubFile()): string {
  return path.join(path.dirname(cacheFile), 'bat-club-changes.json')
}

function readStrict(file: string): ClubChange[] {
  let text: string
  try { text = fs.readFileSync(file, 'utf8') } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw err
  }
  return (z.array(z.unknown()).parse(JSON.parse(text)))
    .flatMap(v => { const c = changeSchema.safeParse(v); return c.success ? [c.data] : [] })
}

/** Every recorded move, oldest first; empty when unreadable. */
export function readClubChanges(file = clubChangesFile()): ClubChange[] {
  try { return readStrict(file) } catch { return [] }
}

/** Appends one move; never replaces a file it could not read. */
export function appendClubChange(change: ClubChange, file = clubChangesFile()): void {
  const all = readStrict(file)
  all.push(change)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(all))
  fs.renameSync(tmp, file)
}
