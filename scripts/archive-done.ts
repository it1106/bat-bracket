// Run with: npm run archive-done        (add --dry-run to only print the plan)
//
// Moves every `[done]` line of public/tournaments.txt into
// public/tournaments-archive/<provider>-<year>.txt. The app reads the archive
// files together with tournaments.txt (lib/tournaments-txt-files.ts), so
// archived tournaments keep feeding leaderboards, player pages and the
// "older events" dropdown. Comments, `# deny` and `# level` lines stay put.
//
// The year comes from the tournament's cached start date (.cache/meta for BAT,
// public/bwf-cache.json for BWF) when this checkout has one, else from the
// year in its name or URL; failing both it goes to <provider>-undated.txt.
import fs from 'fs'
import path from 'path'
import { readMeta } from '@/lib/tournament-meta'
import { lookupByUrl } from '@/lib/providers/bwf/sidecar'
import { splitDoneLines } from '@/lib/tournaments-archive'
import { ARCHIVE_DIR } from '@/lib/tournaments-txt-files'

const HEADER = (file: string) =>
  `# Finished tournaments archived from public/tournaments.txt (${file.replace(/\.txt$/, '')}).\n` +
  '# Same format as tournaments.txt; read together with it. Written by `npm run archive-done`.\n'

async function main() {
  const dryRun = process.argv.includes('--dry-run')
  const root = process.cwd()
  const mainFile = path.join(root, 'public', 'tournaments.txt')
  const text = fs.readFileSync(mainFile, 'utf-8')

  // Preload BAT start dates (readMeta is async; the split is not).
  const batDates = new Map<string, string>()
  for (const l of text.split('\n').map((s) => s.trim())) {
    if (!l || l.startsWith('#') || l.startsWith('@bwf') || !/\[done\]\s*$/.test(l)) continue
    const id = l.split(/\s+/)[0].toUpperCase()
    const iso = (await readMeta(id))?.startDateIso
    if (iso) batDates.set(id, iso)
  }
  const startDateOf = (l: string): string | null => {
    if (l.startsWith('@bwf')) return lookupByUrl(l.split(/\s+/)[1])?.startDateIso ?? null
    return batDates.get(l.split(/\s+/)[0].toUpperCase()) ?? null
  }

  const { kept, moved } = splitDoneLines(text, startDateOf)
  if (moved.size === 0) { console.log('Nothing marked [done] in tournaments.txt.'); return }

  const dir = path.join(root, ARCHIVE_DIR)
  for (const [file, lines] of Array.from(moved).sort(([a], [b]) => a.localeCompare(b))) {
    console.log(`${file}: +${lines.length}`)
    for (const l of lines) console.log(`  ${l}`)
    if (dryRun) continue
    fs.mkdirSync(dir, { recursive: true })
    const target = path.join(dir, file)
    const existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf-8') : HEADER(file)
    const sep = existing.endsWith('\n') ? '' : '\n'
    fs.writeFileSync(target, existing + sep + lines.join('\n') + '\n')
  }
  if (dryRun) { console.log('(dry run: nothing written)'); return }
  fs.writeFileSync(mainFile, kept)
  const total = Array.from(moved.values()).reduce((n, l) => n + l.length, 0)
  console.log(`Moved ${total} finished tournament(s) out of tournaments.txt.`)
}

main().catch((err) => { console.error(err); process.exit(1) })
