import fs from 'fs'
import path from 'path'

/** Folder of finished tournaments moved out of public/tournaments.txt, one
 *  file per provider and year (bat-2025.txt, bwf-2026.txt, …). Same format as
 *  tournaments.txt, `# deny` / `# level` lines included. `npm run
 *  archive-done` moves `[done]` lines here. */
export const ARCHIVE_DIR = path.join('public', 'tournaments-archive')

/** The hand-kept tournament list: public/tournaments.txt followed by every
 *  .txt in the archive folder, in name order, as one text for
 *  parseTournamentsTxt. Throws if tournaments.txt is unreadable, like the
 *  plain read it replaces; a missing archive folder is just empty. */
export function readTournamentsTxt(rootDir: string = process.cwd()): string {
  const main = fs.readFileSync(path.join(rootDir, 'public', 'tournaments.txt'), 'utf-8')
  const dir = path.join(rootDir, ARCHIVE_DIR)
  let names: string[]
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.txt')).sort()
  } catch {
    return main
  }
  const parts = [main]
  for (const n of names) parts.push(fs.readFileSync(path.join(dir, n), 'utf-8'))
  return parts.join('\n')
}
