import { createHmac } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { POST } from '@/app/api/line/webhook/route'
import { readRankingCache, __setRankingCacheRootForTesting } from '@/lib/ranking/cache'

const secret = 'line-fixture-signing-key'
const groupId = `C${'a'.repeat(32)}`
const userId = `U${'b'.repeat(32)}`
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'batmatch-line-'))
const reply = jest.fn<ReturnType<typeof fetch>, Parameters<typeof fetch>>(async () => new Response('{}'))
let env: NodeJS.ProcessEnv
let id = 0
const event = (text = '!bat ranking BS U15', group = groupId) => ({
  type: 'message', mode: 'active', source: { type: 'group', groupId: group },
  message: { type: 'text', text }, webhookEventId: `fixture-${++id}`, replyToken: `reply-${id}`,
})
const send = (events: unknown[], valid = true) => {
  const body = JSON.stringify({ destination: 'fixture', events })
  const signature = createHmac('sha256', valid ? secret : 'wrong').update(body).digest('base64')
  return POST(new Request('https://batmatch.app/api/line/webhook', {
    method: 'POST', headers: { 'x-line-signature': signature }, body,
  }))
}

beforeEach(() => {
  env = process.env
  process.env = { ...env, LINE_CHANNEL_SECRET: secret, LINE_CHANNEL_ACCESS_TOKEN: 'line-fixture-reply-key',
    LINE_ALLOWED_GROUP_ID: groupId, BATMATCH_DB: path.join(dir, 'read-only.db') }
  delete process.env.LINE_LOG_GROUP_JOIN
  delete process.env.LINE_PILOT_MODE
  delete process.env.LINE_ALLOWED_USER_ID
  reply.mockClear()
  jest.spyOn(global, 'fetch').mockImplementation(reply)
  fs.mkdirSync(path.join(dir, 'players'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'players', 'ranking-bat.json'), JSON.stringify({
    provider: 'bat', publishDate: '1/12/2569', rankingId: '2',
    series: [
      { seriesId: '189', label: 'Junior', rankingId: '2', publishDate: '8/12/2569' },
      { seriesId: '289', label: 'Open', rankingId: '2', publishDate: '1/12/2569' },
    ],
    events: [{ eventCode: 'U15_MS', eventName: 'U15 Boys singles', seriesId: '189', rankingId: '2', entries: [
      { rank: 1, name: 'Fixture Player', slug: 'fixture-player', points: 14000, tournaments: 1 },
    ] }, { eventCode: 'U17_MS', eventName: 'U17 Boys singles', seriesId: '189', rankingId: '2', entries: [
      { rank: 1, name: 'U17 Fixture', slug: 'u17-fixture', points: 17000, tournaments: 1 },
    ] }, { eventCode: 'U13_WD', eventName: 'U13 Girls doubles', seriesId: '189', rankingId: '2', entries: [
      { rank: 1, players: [{ name: 'Fixture One', slug: 'fixture-one' }, { name: 'Fixture Two', slug: 'fixture-two' }],
        points: 13000, tournaments: 1 },
    ] }, { eventCode: 'MS', eventName: "Men's Singles", seriesId: '289', rankingId: '2', entries: [
      { rank: 1, name: 'Open Fixture', slug: 'open-fixture', points: 12000, tournaments: 1 },
    ] }],
  }))
})
afterEach(() => {
  process.env = env
  __setRankingCacheRootForTesting(path.join(process.cwd(), '.cache', 'players'))
  jest.restoreAllMocks()
})
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

test('signed group command runs the real MCP ranking tool and formats the LINE reply', async () => {
  expect((await send([event()])).status).toBe(200)
  expect(reply).toHaveBeenCalledTimes(1)
  const [url, request] = reply.mock.calls[0] as [string, RequestInit]
  expect(url).toBe('https://api.line.me/v2/bot/message/reply')
  const { replyToken, messages } = JSON.parse(request.body as string)
  expect(replyToken).toMatch(/^reply-/)
  expect(messages[0].text).toContain('Fixture Player')
  expect(messages[0].text).toContain('14,000')
  expect(messages[0].text).toContain('2026-12-08')
  expect(messages[0].text).toContain('https://batmatch.app/leaderboards')
})

test('rejects a bad signature before replying', async () => {
  expect((await send([event()], false)).status).toBe(401)
  expect(reply).not.toHaveBeenCalled()
})

test('accepts the signed empty verification event with only the channel secret configured', async () => {
  delete process.env.LINE_CHANNEL_ACCESS_TOKEN
  delete process.env.LINE_ALLOWED_GROUP_ID
  expect((await send([])).status).toBe(200)
})

test('ignores ordinary chat, unsupported commands, unapproved groups and private messages', async () => {
  const dm = { ...event(), source: { type: 'user', userId: 'fixture' } }
  expect((await send([event('Hello'), event('!bat query SQL'), event(undefined, 'unapproved'), dm])).status).toBe(200)
  expect(reply).not.toHaveBeenCalled()
})

test('does not reprocess a duplicate webhook event in the same worker', async () => {
  const repeated = event()
  const results = await Promise.all([send([repeated]), send([repeated])])
  expect(results.map(r => r.status)).toEqual([200, 200])
  expect(reply).toHaveBeenCalledTimes(1)
})

test('returns an unavailable reply instead of inventing results if the ranking cache is missing', async () => {
  fs.rmSync(path.join(dir, 'players', 'ranking-bat.json'))
  const legacy = path.join(dir, 'players', 'bat-ranking.json')
  fs.writeFileSync(legacy, 'legacy fixture')
  expect((await send([event()])).status).toBe(200)
  const [, request] = reply.mock.calls[0] as [string, RequestInit]
  expect(JSON.parse(request.body as string).messages[0].text).toContain('temporarily unavailable')
  expect(fs.readFileSync(legacy, 'utf8')).toBe('legacy fixture')
})

test('does not change the website ranking cache location', async () => {
  const websiteDir = path.join(dir, 'website')
  const cache = JSON.parse(fs.readFileSync(path.join(dir, 'players', 'ranking-bat.json'), 'utf8'))
  fs.mkdirSync(websiteDir, { recursive: true })
  fs.writeFileSync(path.join(websiteDir, 'ranking-bat.json'), JSON.stringify({ ...cache, rankingId: 'website' }))
  __setRankingCacheRootForTesting(websiteDir)
  expect((await send([event()])).status).toBe(200)
  expect((await readRankingCache('bat'))?.rankingId).toBe('website')
})

test('does not relabel an invalid Junior publication date with the Open date or today', async () => {
  const file = path.join(dir, 'players', 'ranking-bat.json')
  const cache = JSON.parse(fs.readFileSync(file, 'utf8'))
  cache.series[0].publishDate = '31/2/2569'
  fs.writeFileSync(file, JSON.stringify(cache))
  expect((await send([event()])).status).toBe(200)
  const [, request] = reply.mock.calls[0] as [string, RequestInit]
  expect(JSON.parse(request.body as string).messages[0].text).toContain('temporarily unavailable')
})

test('rejects oversized request bodies', async () => {
  expect((await send([event('x'.repeat(270_000))])).status).toBe(413)
  expect(reply).not.toHaveBeenCalled()
})

const dm = (text?: string, sender = userId) => ({ ...event(text), source: { type: 'user', userId: sender } })
const enableDm = () => {
  process.env.LINE_PILOT_MODE = 'dm'
  process.env.LINE_ALLOWED_USER_ID = userId
}

test('a signed active DM from the configured user returns the ranking', async () => {
  enableDm()
  expect((await send([dm()])).status).toBe(200)
  expect(reply).toHaveBeenCalledTimes(1)
  expect(JSON.parse(reply.mock.calls[0][1]?.body as string).messages[0].text).toContain('Fixture Player')
})

test.each([
  ['!bat ranking BS U17', 'BAT BS U17 rankings · published 2026-12-08', 'U17 Fixture — 17,000 pts'],
  ['!BAT\tranking  gd\tU13', 'BAT GD U13 rankings · published 2026-12-08', 'Fixture One / Fixture Two — 13,000 pts'],
  ['!bat ranking MS', 'BAT MS rankings · published 2026-12-01', 'Open Fixture — 12,000 pts'],
])('authorized DM %s returns the requested ranking board', async (command, heading, entry) => {
  enableDm()
  expect((await send([dm(command)])).status).toBe(200)
  expect(reply).toHaveBeenCalledTimes(1)
  const { messages } = JSON.parse(reply.mock.calls[0][1]?.body as string)
  expect(messages[0].text).toContain(heading)
  expect(messages[0].text).toContain(entry)
})

test('a well-formed category with no published board returns an unavailable reply in DM', async () => {
  enableDm()
  expect((await send([dm('!bat ranking GS U19')])).status).toBe(200)
  expect(reply).toHaveBeenCalledTimes(1)
  expect(JSON.parse(reply.mock.calls[0][1]?.body as string).messages[0].text).toContain('temporarily unavailable')
})

test('group mode does not enable the expanded DM command set', async () => {
  expect((await send([event('!bat ranking BS U17')])).status).toBe(200)
  expect(reply).not.toHaveBeenCalled()
})

test('DM mode ignores other users, unsupported commands and malformed or inactive events', async () => {
  enableDm()
  expect((await send([null, dm('!bat ranking BS U17', `U${'c'.repeat(32)}`), dm('!bat ranking ZZ U17'),
    dm('!bat ranking BS U15 extra'), { ...dm(), mode: 'standby' },
    { ...dm(), source: { type: 'user' } }, { ...dm(), source: { type: 'user', userId: 42 } },
    { ...dm(), source: { ...dm().source, groupId } },
    { ...dm(), source: { ...dm().source, roomId: 'fixture-room' } },
    { ...dm(), source: { ...dm().source, type: 'room' } },
    { ...dm(), replyToken: '' }, { ...dm(), webhookEventId: undefined },
  ])).status).toBe(200)
  expect(reply).not.toHaveBeenCalled()
})

test('DM mode rejects invalid signatures', async () => {
  enableDm()
  expect((await send([dm()], false)).status).toBe(401)
  expect(reply).not.toHaveBeenCalled()
})

test('DM mode ignores an allowlisted group even when both IDs are configured', async () => {
  enableDm()
  expect((await send([{ ...event(), source: { ...event().source, userId } }])).status).toBe(200)
  expect(reply).not.toHaveBeenCalled()
})

test.each([undefined, 'group'])('group mode (%s) does not authorize configured DM user', async mode => {
  if (mode !== undefined) process.env.LINE_PILOT_MODE = mode
  process.env.LINE_ALLOWED_USER_ID = userId
  const groupEvent = event()
  expect((await send([dm(), groupEvent])).status).toBe(200)
  expect(reply).toHaveBeenCalledTimes(1)
  expect(JSON.parse(reply.mock.calls[0][1]?.body as string).replyToken).toBe(groupEvent.replyToken)
})

test.each([undefined, '', 'invalid', `${userId},${userId}`, `${userId}\n`])('DM mode fails closed with unusable user config %#', async allowed => {
  process.env.LINE_PILOT_MODE = 'dm'
  if (allowed !== undefined) process.env.LINE_ALLOWED_USER_ID = allowed
  expect((await send([dm(), event()])).status).toBe(200)
  expect(reply).not.toHaveBeenCalled()
})

test.each(['', 'disabled', 'DM', 'unexpected'])('mode %j does not fall back to either allowlist', async mode => {
  enableDm()
  process.env.LINE_PILOT_MODE = mode
  expect((await send([dm(), event()])).status).toBe(200)
  expect(reply).not.toHaveBeenCalled()
})

test('legacy group bootstrap flag does not log identifiers or send replies', async () => {
  const log = jest.spyOn(console, 'info').mockImplementation(() => {})
  delete process.env.LINE_ALLOWED_GROUP_ID
  process.env.LINE_LOG_GROUP_JOIN = '1'
  expect((await send([event('private chat'), { type: 'join', source: { type: 'group', groupId } }])).status).toBe(200)
  expect(log).not.toHaveBeenCalled()
  expect(reply).not.toHaveBeenCalled()
})
