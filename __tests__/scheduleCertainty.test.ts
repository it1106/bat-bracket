import { readFileSync } from 'node:fs'
import { parseBracketContext, parseMatchesPartial } from '@/lib/scraper'

const row = (id?: string, won = false) => '<div class="match__row' + (won ? ' has-won' : '') + '">' +
  (id ? '<a href="/sport/player.aspx?player=' + id + '">P' + id + '</a>' : '') + '</div>'
const match = (...rows: string[]) => '<div class="match">' + rows.join('') + '</div>'
const bracket = (first: string, second: string, next: string, end = 'Final') =>
  '<div class="bracket js-bracket"><div class="swiper-subheadings-container">' +
  '<div class="js-subheading">Semi final</div><div class="js-subheading">' + end + '</div></div>' +
  '<swiper-container><swiper-slide><div class="bracket-round__match-group-wrapper">' + first + second +
  '</div></swiper-slide><swiper-slide><div class="bracket-round__match-group-wrapper">' + next +
  '</div></swiper-slide></swiper-container></div>'

it('recognises a conditional advance even when the next round has no time', () => {
  const html = bracket(match(row('1'), row('2')), match(row('3'), row('4')), match(row(), row()))
  const context = parseBracketContext(html)
  expect(context.nextMatches).toEqual([])
  expect(context.winnerRounds).toEqual([
    { players: ['1', '2'], round: 'Final' },
    { players: ['3', '4'], round: 'Final' },
  ])
})

it('does not project a result already decided, an occupied destination, a bye, or a non-knockout', () => {
  const first = match(row('1'), row('2')), second = match(row('3'), row('4'))
  expect(parseBracketContext(bracket(first, second, match(row('1'), row()))).winnerRounds)
    .toEqual([{ players: ['3', '4'], round: 'Final' }])
  expect(parseBracketContext(bracket(match(row('1', true), row('2')), match(row('3'), row()), match(row(), row()))).winnerRounds)
    .toEqual([])
  expect(parseBracketContext(bracket(first, second, match(row(), row()), 'Round 2')).winnerRounds).toEqual([])
})

it('marks a schedule unpublished only on an explicit day notice, not generic empty or hidden content', () => {
  expect(parseMatchesPartial('<div role="status">The match schedule has not yet been published.</div>'))
    .toEqual({ groups: [], scheduleUnpublished: true })
  expect(parseMatchesPartial('<p class="notice">ยังไม่ประกาศตารางการแข่งขัน</p>'))
    .toEqual({ groups: [], scheduleUnpublished: true })
  for (const html of ['', '<div role="status">No matches scheduled for this day.</div>',
    '<div hidden><p class="alert">Schedule not published yet.</p></div>']) {
    expect(parseMatchesPartial(html)).toEqual({ groups: [] })
  }
})

it('recognises a conditional Round of 64 in a saved BAT bracket', () => {
  const html = readFileSync('fixtures/bracket-bat-ysb-bsu13.html', 'utf-8')
  expect(parseBracketContext(html).winnerRounds).toContainEqual({ players: ['3147', '3289'], round: 'Round of 64' })
})
