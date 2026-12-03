// Run with: npx tsx scripts/build-match-db.ts [--force]
// Builds .cache/batmatch.db (the match DB the batmatch-db MCP server reads)
// from the current .cache/, the same inputs the player index rebuild uses.
// Normally the app does this itself after each index rebuild; use this for the
// first build, after deleting the DB, or to debug.
//
// Covers only tournaments with a pinned .cache/full file. Tournaments still in
// progress live only in the running app's memory (activeData), so they appear
// once the app's own rebuild runs; until then this script's DB lacks them.
import { collectProviderInputs } from '@/lib/player-index-rebuild'
import { syncMatchDb } from '@/lib/match-db/sync'

async function main() {
  const force = process.argv.includes('--force')
  const bat = await collectProviderInputs('bat')
  const bwf = await collectProviderInputs('bwf')
  const result = await syncMatchDb({ bat, bwf }, { force })
  console.log(JSON.stringify({ ...result, tournaments: { bat: bat.length, bwf: bwf.length } }))
  if (result.status === 'failed') process.exit(1)
}
main()
