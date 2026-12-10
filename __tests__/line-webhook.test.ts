import { createHmac } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { POST } from '@/app/api/line/webhook/route'
import { __settleLineWorkForTesting } from '@/lib/line/background'
import { answerFreeForm, type FreeFormResult } from '@/lib/line/free-form'
import { openBatmatchTools } from '@/lib/line/mcp-tools'

jest.mock('../lib/line/free-form', () => ({ ...jest.requireActual('../lib/line/free-form'), answerFreeForm: jest.fn() }))
jest.mock('../lib/line/mcp-tools', () => ({ ...jest.requireActual('../lib/line/mcp-tools'), openBatmatchTools: jest.fn() }))
const answerMock = answerFreeForm as jest.MockedFunction<typeof answerFreeForm>
const toolsMock = openBatmatchTools as jest.MockedFunction<typeof openBatmatchTools>
const closeTools = jest.fn(async () => {})
const freeFormResult = (text = 'Warin won 12 matches\nhttps://batmatch.app'): FreeFormResult =>
  ({ text, outcome: 'answered', rounds: 2, tools: ['find_player'], toolErrors: [], promptTokens: 10, completionTokens: 5 })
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
  delete process.env.LLM_API_KEY
  delete process.env.LLM_MODEL
  delete process.env.LLM_BASE_URL
  answerMock.mockReset().mockResolvedValue(freeFormResult())
  fs.rmSync(path.join(dir, 'line-memory'), { recursive: true, force: true })
  closeTools.mockClear()
  toolsMock.mockReset().mockResolvedValue({ tools: [], call: async () => '', close: closeTools })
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
  expect((await send([null, dm('!bat ranking ZZ U17'),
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

test.each([undefined, '', 'invalid', `${userId},invalid`, `${userId},`, `${userId}\n`])('DM mode fails closed with unusable user config %#', async allowed => {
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

test('legacy group bootstrap flag is ignored: a join logs only the group ID and sends no reply', async () => {
  const log = jest.spyOn(console, 'info').mockImplementation(() => {})
  delete process.env.LINE_ALLOWED_GROUP_ID
  process.env.LINE_LOG_GROUP_JOIN = '1'
  expect((await send([event('private chat'), { type: 'join', source: { type: 'group', groupId } }])).status).toBe(200)
  expect(log.mock.calls).toEqual([['[line-webhook] joined group', groupId]])
  expect(reply).not.toHaveBeenCalled()
})

const replies = () => reply.mock.calls.filter(([url]) => url === 'https://api.line.me/v2/bot/message/reply')
  .map(([, init]) => JSON.parse((init as RequestInit).body as string))
const loadingCalls = () => reply.mock.calls.filter(([url]) => url === 'https://api.line.me/v2/bot/chat/loading/start')
const enableFreeForm = () => {
  enableDm()
  process.env.LLM_API_KEY = 'llm-fixture-key'
  process.env.LLM_MODEL = 'fixture/model'
}

test('free-form DM question is answered in the background', async () => {
  enableFreeForm()
  let release!: () => void
  answerMock.mockImplementation(() => new Promise(resolve => { release = () => resolve(freeFormResult()) }))
  expect((await send([dm('!bat วริณ ปีนี้ชนะกี่ครั้ง')])).status).toBe(200)
  expect(replies()).toHaveLength(0)
  expect(JSON.parse((loadingCalls()[0][1] as RequestInit).body as string)).toEqual({ chatId: userId, loadingSeconds: 60 })
  await new Promise(r => setImmediate(r))
  release()
  await __settleLineWorkForTesting()
  expect(answerMock).toHaveBeenCalledTimes(1)
  expect(answerMock.mock.calls[0][0]).toBe('วริณ ปีนี้ชนะกี่ครั้ง')
  expect(answerMock.mock.calls[0][1].model).toBe('fixture/model')
  expect(replies()).toHaveLength(1)
  expect(replies()[0].messages[0].text).toBe('Warin won 12 matches\nhttps://batmatch.app')
  expect(closeTools).toHaveBeenCalledTimes(1)
})

test('fixed command never reaches the LLM', async () => {
  enableFreeForm()
  await send([dm('!bat ranking BS U17')])
  await __settleLineWorkForTesting()
  expect(answerMock).not.toHaveBeenCalled()
  expect(replies()[0].messages[0].text).toContain('U17 Fixture')
})

test('malformed command goes to the LLM', async () => {
  enableFreeForm()
  await send([dm('!bat ranking XYZ')])
  await __settleLineWorkForTesting()
  expect(answerMock).toHaveBeenCalledTimes(1)
  expect(answerMock.mock.calls[0][0]).toBe('ranking XYZ')
})

test.each(['!bat', '!bat   ', '!BAT\t'])('bare !bat is ignored %#', async text => {
  enableFreeForm()
  await send([dm(text)])
  await __settleLineWorkForTesting()
  expect(answerMock).not.toHaveBeenCalled()
  expect(reply).not.toHaveBeenCalled()
})

test('a DM question without !bat is answered', async () => {
  enableFreeForm()
  await send([dm('วริณ ปีนี้ชนะกี่ครั้ง')])
  await __settleLineWorkForTesting()
  expect(answerMock).toHaveBeenCalledTimes(1)
  expect(answerMock.mock.calls[0][0]).toBe('วริณ ปีนี้ชนะกี่ครั้ง')
})

test('a DM ranking command without !bat is the fixed command', async () => {
  enableFreeForm()
  await send([dm('ranking BS U17')])
  await __settleLineWorkForTesting()
  expect(answerMock).not.toHaveBeenCalled()
  expect(replies()[0].messages[0].text).toContain('U17 Fixture')
})

test('a group message without !bat is ignored', async () => {
  enableBoth()
  await send([gm('hello')])
  await settle()
  expect(answerMock).not.toHaveBeenCalled()
  expect(reply).not.toHaveBeenCalled()
})

test('free-form off without key', async () => {
  enableFreeForm()
  delete process.env.LLM_API_KEY
  await send([dm('!bat who are you')])
  await __settleLineWorkForTesting()
  expect(answerMock).not.toHaveBeenCalled()
  expect(reply).not.toHaveBeenCalled()
})

test('group mode never reaches the LLM', async () => {
  process.env.LLM_API_KEY = 'llm-fixture-key'
  process.env.LLM_MODEL = 'fixture/model'
  await send([event('!bat who are you')])
  await __settleLineWorkForTesting()
  expect(answerMock).not.toHaveBeenCalled()
  expect(reply).not.toHaveBeenCalled()
})

test('an unknown DM sender gets only their own user ID', async () => {
  enableFreeForm()
  const stranger = `U${'c'.repeat(32)}`
  await send([dm('!bat who are you', stranger)])
  await __settleLineWorkForTesting()
  expect(answerMock).not.toHaveBeenCalled()
  expect(loadingCalls()).toHaveLength(0)
  expect(replies()).toHaveLength(1)
  expect(replies()[0].messages[0].text).toContain(stranger)
  expect(replies()[0].messages[0].text).not.toContain(userId)
})

test('an unknown sender gets the ID once per 10 minutes', async () => {
  enableDm()
  const stranger = `U${'f'.repeat(32)}`
  await send([dm('hi', stranger)])
  await send([{ ...dm('hi again', stranger), webhookEventId: 'evt-2' }])
  await __settleLineWorkForTesting()
  expect(replies()).toHaveLength(1)
})

test('a sticker from an unknown sender also gets the ID', async () => {
  enableDm()
  const stranger = `U${'9'.repeat(32)}`
  await send([{ ...dm(undefined, stranger), message: { type: 'sticker' }, webhookEventId: 'evt-sticker' }])
  expect(replies()[0].messages[0].text).toContain(stranger)
})

test('no ID reply in a group, a room, or when DMs are off', async () => {
  enableBoth()
  const stranger = `U${'8'.repeat(32)}`
  await send([gm('hello', stranger, `C${'7'.repeat(32)}`),
    { ...dm('hi', stranger), source: { type: 'room', roomId: 'r', userId: stranger }, webhookEventId: 'evt-room' }])
  process.env.LINE_ALLOWED_USER_ID = 'invalid'
  await send([{ ...dm('hi', `U${'6'.repeat(32)}`), webhookEventId: 'evt-off' }])
  await __settleLineWorkForTesting()
  expect(reply).not.toHaveBeenCalled()
})

test('an unknown sender with a malformed user ID gets nothing', async () => {
  enableDm()
  await send([{ ...dm('hi', 'not-an-id'), webhookEventId: 'evt-bad' }])
  expect(reply).not.toHaveBeenCalled()
})

test('long question gets the length reply', async () => {
  enableFreeForm()
  await send([dm(`!bat ${'ก'.repeat(501)}`)])
  await __settleLineWorkForTesting()
  expect(answerMock).not.toHaveBeenCalled()
  expect(replies()[0].messages[0].text).toBe('Please keep questions under 500 characters.')
})

test('third concurrent question gets busy reply', async () => {
  enableFreeForm()
  const waiting: Array<() => void> = []
  answerMock.mockImplementation(() => new Promise(resolve => { waiting.push(() => resolve(freeFormResult())) }))
  await send([dm('!bat one'), dm('!bat two'), dm('!bat three')])
  for (let i = 0; i < 5 && waiting.length < 2; i++) await new Promise(r => setImmediate(r))
  expect(replies().map(r => r.messages[0].text)).toEqual(['BatMatch is busy, try again in a minute.'])
  waiting.forEach(release => release())
  await __settleLineWorkForTesting()
  expect(answerMock).toHaveBeenCalledTimes(2)
  expect(replies()).toHaveLength(3)
})

test('redelivered event is answered once', async () => {
  enableFreeForm()
  const question = dm('!bat who won the U15 final')
  await send([question])
  await send([question])
  await __settleLineWorkForTesting()
  expect(answerMock).toHaveBeenCalledTimes(1)
})

test('slow answer whose reply is rejected does not throw', async () => {
  enableFreeForm()
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
  jest.spyOn(console, 'info').mockImplementation(() => {})
  reply.mockImplementation(async url => new Response('{}', { status: url === 'https://api.line.me/v2/bot/message/reply' ? 400 : 200 }))
  await send([dm('!bat slow question')])
  await expect(__settleLineWorkForTesting()).resolves.toBeUndefined()
  expect(warn).toHaveBeenCalledWith('[line-webhook] LINE reply rejected', 400)
  reply.mockImplementation(async () => new Response('{}'))
})

test('logs metadata only', async () => {
  enableFreeForm()
  const info = jest.spyOn(console, 'info').mockImplementation(() => {})
  await send([dm('!bat secret-question-text')])
  await __settleLineWorkForTesting()
  const lines = info.mock.calls.filter(([tag]) => tag === '[line-freeform]')
  expect(lines).toHaveLength(1)
  const logged = JSON.parse(lines[0][1] as string)
  expect(logged).toEqual(expect.objectContaining({ model: 'fixture/model', rounds: 2, tools: ['find_player'], outcome: 'answered' }))
  expect(JSON.stringify(info.mock.calls)).not.toContain('secret-question-text')
  expect(JSON.stringify(info.mock.calls)).not.toContain('Warin won')
})

test('route module exports only fields Next.js accepts', async () => {
  const route = await import('@/app/api/line/webhook/route')
  const allowed = ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'DELETE', 'PATCH', 'config', 'generateStaticParams',
    'revalidate', 'dynamic', 'dynamicParams', 'fetchCache', 'preferredRegion', 'runtime', 'maxDuration']
  expect(Object.keys(route).filter(k => !allowed.includes(k) && k !== 'default' && k !== '__esModule')).toEqual([])
})

test('the log line carries the failure reason', async () => {
  enableFreeForm()
  const info = jest.spyOn(console, 'info').mockImplementation(() => {})
  answerMock.mockResolvedValue({ ...freeFormResult(), outcome: 'fallback', error: 'BadRequestError 400' })
  await send([dm('!bat anything')])
  await __settleLineWorkForTesting()
  const line = info.mock.calls.find(([tag]) => tag === '[line-freeform]')
  expect(JSON.parse(line?.[1] as string).error).toBe('BadRequestError 400')
})

test('the log line carries tool errors', async () => {
  enableFreeForm()
  const info = jest.spyOn(console, 'info').mockImplementation(() => {})
  answerMock.mockResolvedValue({ ...freeFormResult(), toolErrors: ['query: no such column: x'] })
  await send([dm('!bat anything')])
  await __settleLineWorkForTesting()
  const line = info.mock.calls.find(([tag]) => tag === '[line-freeform]')
  expect(JSON.parse(line?.[1] as string).toolErrors).toEqual(['query: no such column: x'])
})

const memoryFiles = () => { try { return fs.readdirSync(path.join(dir, 'line-memory')) } catch { return [] } }

test('follow-up sees the earlier exchange', async () => {
  enableFreeForm()
  answerMock.mockResolvedValueOnce(freeFormResult('A1'))
  await send([dm('!bat first')])
  await __settleLineWorkForTesting()
  await send([dm('!bat second')])
  await __settleLineWorkForTesting()
  expect(answerMock.mock.calls[0][1].history).toEqual([])
  expect(answerMock.mock.calls[1][1].history).toEqual([expect.objectContaining({ q: 'first', a: 'A1' })])
})

test('a fallback is not saved', async () => {
  enableFreeForm()
  answerMock.mockResolvedValueOnce({ ...freeFormResult('sorry'), outcome: 'fallback' })
  await send([dm('!bat x')])
  await __settleLineWorkForTesting()
  await send([dm('!bat y')])
  await __settleLineWorkForTesting()
  expect(answerMock.mock.calls[1][1].history).toEqual([])
})

test('memory count is logged without text', async () => {
  enableFreeForm()
  const info = jest.spyOn(console, 'info').mockImplementation(() => {})
  answerMock.mockResolvedValueOnce(freeFormResult('A1'))
  await send([dm('!bat first')])
  await __settleLineWorkForTesting()
  await send([dm('!bat second')])
  await __settleLineWorkForTesting()
  const lines = info.mock.calls.filter(([tag]) => tag === '[line-freeform]').map(([, json]) => json as string)
  expect(JSON.parse(lines[0]).memory).toBe(0)
  expect(JSON.parse(lines[1]).memory).toBe(1)
  for (const l of lines) { expect(l).not.toContain('first'); expect(l).not.toContain('A1') }
})

test('fixed commands do not touch memory', async () => {
  enableDm()
  await send([dm('!bat ranking BS U15')])
  await __settleLineWorkForTesting()
  expect(memoryFiles()).toEqual([])
})

const otherUser = `U${'c'.repeat(32)}`
const gm = (text = '!bat hi', sender: string | null = userId, group = groupId) => {
  const e = event(text, group)
  return { ...e, source: { type: 'group', groupId: group, ...(sender && { userId: sender }) },
    message: { ...e.message, quoteToken: 'q-1' } }
}
const enableBoth = () => {
  enableFreeForm()
  process.env.LINE_PILOT_MODE = 'both'
}
const settle = () => __settleLineWorkForTesting()

test('both mode answers a group question with a quote', async () => {
  enableBoth()
  await send([gm('!bat hi')])
  await settle()
  expect(answerMock).toHaveBeenCalledTimes(1)
  expect(replies()[0].messages[0].quoteToken).toBe('q-1')
  expect(loadingCalls()).toHaveLength(0)
})

test('both mode still answers DM', async () => {
  enableBoth()
  await send([dm('!bat hi')])
  await settle()
  expect(answerMock).toHaveBeenCalledTimes(1)
  expect(loadingCalls()).toHaveLength(1)
  expect(replies()[0].messages[0].quoteToken).toBeUndefined()
})

test('both mode ignores other groups', async () => {
  enableBoth()
  await send([gm('!bat hi', userId, `C${'d'.repeat(32)}`)])
  await settle()
  expect(answerMock).not.toHaveBeenCalled()
  expect(replies()).toHaveLength(0)
})

test('both mode gives other DM users only their ID', async () => {
  enableBoth()
  const stranger = `U${'5'.repeat(32)}` // fresh ID: the 10-minute window is per worker and outlives a test
  await send([dm('!bat hi', stranger)])
  await settle()
  expect(answerMock).not.toHaveBeenCalled()
  expect(replies()).toHaveLength(1)
  expect(replies()[0].messages[0].text).toContain(stranger)
})

test('group mode never answers free-form', async () => {
  enableFreeForm()
  process.env.LINE_PILOT_MODE = 'group'
  await send([gm('!bat hi')])
  await settle()
  expect(answerMock).not.toHaveBeenCalled()
})

test('both mode with no group ID serves DM only', async () => {
  enableBoth()
  delete process.env.LINE_ALLOWED_GROUP_ID
  await send([gm('!bat hi')])
  await settle()
  expect(answerMock).not.toHaveBeenCalled()
  await send([dm('!bat hi')])
  await settle()
  expect(answerMock).toHaveBeenCalledTimes(1)
})

test('group memory is per member', async () => {
  enableBoth()
  answerMock.mockResolvedValueOnce(freeFormResult('A1'))
  await send([gm('!bat from A', userId)])
  await settle()
  await send([gm('!bat from B', otherUser)])
  await settle()
  await send([gm('!bat A again', userId)])
  await settle()
  expect(answerMock.mock.calls[1][1].history).toEqual([])
  expect(answerMock.mock.calls[2][1].history).toEqual([expect.objectContaining({ q: 'from A', a: 'A1' })])
})

test('group memory is separate from DM memory', async () => {
  enableBoth()
  await send([dm('!bat in dm')])
  await settle()
  await send([gm('!bat in group')])
  await settle()
  expect(answerMock.mock.calls[1][1].history).toEqual([])
})

test('group message without userId gets no memory', async () => {
  enableBoth()
  await send([gm('!bat anon', null)])
  await settle()
  expect(answerMock).toHaveBeenCalledTimes(1)
  expect(answerMock.mock.calls[0][1].history).toEqual([])
  expect(memoryFiles()).toEqual([])
})

test('log line says which chat without IDs', async () => {
  enableBoth()
  const info = jest.spyOn(console, 'info').mockImplementation(() => {})
  await send([gm('!bat hi')])
  await settle()
  const line = info.mock.calls.find(([tag]) => tag === '[line-freeform]')?.[1] as string
  expect(JSON.parse(line).chat).toBe('group')
  expect(line).not.toContain(groupId)
  expect(line).not.toContain(userId)
})

test('both mode allows any ranking category in the group', async () => {
  enableBoth()
  await send([gm('!bat ranking BS U17')])
  await settle()
  expect(replies()).toHaveLength(1)
  expect(answerMock).not.toHaveBeenCalled()
})

const join = (source: Record<string, string>) => ({ type: 'join', mode: 'active', source,
  replyToken: `reply-join-${++id}`, webhookEventId: `fixture-join-${id}` })

test.each(['dm', 'group', 'both'])('a join event logs the group ID in %s mode', async mode => {
  enableDm()
  process.env.LINE_PILOT_MODE = mode
  const info = jest.spyOn(console, 'info').mockImplementation(() => {})
  const newGroup = `C${'e'.repeat(32)}`
  await send([join({ type: 'group', groupId: newGroup })])
  expect(info).toHaveBeenCalledWith('[line-webhook] joined group', newGroup)
  expect(reply).not.toHaveBeenCalled()
})

test('a join outside a group, or with a malformed ID, logs nothing', async () => {
  enableDm()
  const info = jest.spyOn(console, 'info').mockImplementation(() => {})
  await send([join({ type: 'room', roomId: `R${'e'.repeat(32)}` }), join({ type: 'group', groupId: 'C\nforged' })])
  expect(info).not.toHaveBeenCalled()
})

test('a group answer is resent without the quote if LINE rejects the quoted reply', async () => {
  enableBoth()
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  let first = true
  reply.mockImplementation(async (url) => {
    if (url === 'https://api.line.me/v2/bot/message/reply' && first) { first = false; return new Response('{}', { status: 400 }) }
    return new Response('{}')
  })
  try {
    await send([gm('!bat hi')])
    await settle()
  } finally { reply.mockImplementation(async () => new Response('{}')) }
  const sent = replies()
  expect(sent).toHaveLength(2)
  expect(sent[0].messages[0].quoteToken).toBe('q-1')
  expect(sent[1].messages[0].quoteToken).toBeUndefined()
  expect(sent[1].messages[0].text).toBe(sent[0].messages[0].text)
})

describe('several DM users', () => {
  const second = `U${'d'.repeat(32)}`
  const outsider = `U${'e'.repeat(32)}`
  const enableTwo = () => {
    enableFreeForm()
    process.env.LINE_ALLOWED_USER_ID = `${userId}, ${second}`
  }

  test('every listed user gets an answer; others are ignored', async () => {
    enableTwo()
    await send([dm('first question', userId), dm('second question', second), dm('outsider question', outsider)])
    await settle()
    expect(answerMock.mock.calls.map(c => c[0])).toEqual(['first question', 'second question'])
  })

  test('the typing indicator goes to the sender', async () => {
    enableTwo()
    await send([dm('hi', second)])
    await settle()
    expect(JSON.parse((loadingCalls()[0][1] as RequestInit).body as string).chatId).toBe(second)
  })

  test('each user has their own memory', async () => {
    enableTwo()
    answerMock.mockResolvedValueOnce(freeFormResult('A1'))
    await send([dm('mine', userId)])
    await settle()
    await send([dm('theirs', second)])
    await settle()
    expect(answerMock.mock.calls[1][1].history).toEqual([])
  })

  test('the ranking command works for a listed user', async () => {
    enableTwo()
    await send([dm('ranking BS U17', second)])
    await settle()
    expect(replies()[0].messages[0].text).toContain('U17 Fixture')
  })
})
