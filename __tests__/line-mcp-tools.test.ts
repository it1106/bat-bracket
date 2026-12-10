import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openBatmatchTools, type ToolBridge } from '@/lib/line/mcp-tools'
import { __setRankingCacheRootForTesting } from '@/lib/ranking/cache'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batmatch-line-tools-'))
const rankingDir = path.join(dir, 'players')
const dbFile = path.join(dir, 'missing.db')
const open = (maxResultChars?: number) => openBatmatchTools({ dbFile, rankingDir, maxResultChars })
let bridge: ToolBridge | undefined

beforeAll(() => {
  fs.mkdirSync(rankingDir, { recursive: true })
  fs.writeFileSync(path.join(rankingDir, 'ranking-bat.json'), JSON.stringify({
    provider: 'bat', publishDate: '8/12/2569', rankingId: '2',
    series: [{ seriesId: '189', label: 'Junior', rankingId: '2', publishDate: '8/12/2569' }],
    events: [{ eventCode: 'U15_MS', eventName: 'U15 Boys singles', seriesId: '189', rankingId: '2', entries: [
      { rank: 1, name: 'Fixture Player', slug: 'fixture-player', points: 14000, tournaments: 1 },
    ] }],
  }))
})
afterEach(async () => { await bridge?.close(); bridge = undefined })
afterAll(() => {
  __setRankingCacheRootForTesting(path.join(process.cwd(), '.cache', 'players'))
  fs.rmSync(dir, { recursive: true, force: true })
})

test('lists the five BatMatch tools', async () => {
  bridge = await open()
  expect(bridge.tools.map(t => t.function.name).sort())
    .toEqual(['describe_schema', 'find_player', 'get_ranking', 'live_schedule', 'query'])
  for (const tool of bridge.tools) {
    expect(tool.type).toBe('function')
    expect((tool.function.parameters as { type: string }).type).toBe('object')
  }
})

test('get_ranking returns the board', async () => {
  bridge = await open()
  expect(await bridge.call('get_ranking', '{"category":"BS U15","provider":"bat"}')).toContain('Fixture Player')
})

test('truncates long results', async () => {
  bridge = await open(50)
  const text = await bridge.call('get_ranking', '{"category":"BS U15","provider":"bat"}')
  expect(text.endsWith('…[truncated]')).toBe(true)
  expect(text.length).toBeLessThanOrEqual(50 + '…[truncated]'.length)
})

test('bad arguments return an error result', async () => {
  bridge = await open()
  expect(await bridge.call('get_ranking', '{not json')).toMatch(/^Error:/)
  expect(await bridge.call('nope', '{}')).toMatch(/^Error:/)
})
