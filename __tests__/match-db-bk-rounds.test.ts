import { parseBkRounds } from '@/lib/match-db/bk-rounds'

const player = (id: string, name: string, seed?: string) =>
  `<span class="bk-player" data-player-id="${id}" data-country="tha"><img class="bk-flag" src="x.png" alt="">${name}${seed ? `<span class="bk-seed">${seed}</span>` : ''}</span>`
const row = (players: string, win = false, result = '') =>
  `<div class="bk-row${win ? ' winner' : ''}"><div class="bk-team-players">${players || '<span class="bk-player"></span>'}</div><div class="bk-team-result">${result}</div></div>`
const box = (a: string, b: string) => `<div class="bk-match-slot"><div class="bk-match-box">${a}${b}</div></div>`
const round = (label: string, boxes: string[]) =>
  `<div class="bk-round" style="height:10px"><div class="bk-round-label" data-round-index="0">${label}</div>${boxes.join('')}</div>`

const HTML = `<div class="bk-wrap">${[
  round('R16', [
    box(row(player('1', 'Ravin CHUCHAISRI', '1') + player('2', 'Shuwichak MEECHAI'), true, '<span>21</span>'), row(player('3', 'Do Yeol CHOI') + player('4', 'LIM Hyun Woo'))),
    box(row(player('5', 'Hikari KAWAKAMI') + player('6', 'Soma YOSHIMURA')), row(player('7', 'LEE Joo Won') + player('8', 'PARK Geon Hui'), true)),
  ]),
  round('QF', [box(row(player('1', 'Ravin CHUCHAISRI', '1') + player('2', 'Shuwichak MEECHAI')), row(''))]),
].join('')}</div>`

describe('parseBkRounds', () => {
  const rounds = parseBkRounds(HTML)

  test('one entry per round, matches in bracket order', () => {
    expect(rounds.map(r => [r.name, r.matches.length])).toEqual([['R16', 2], ['QF', 1]])
  })

  test('players with ids, the seed per row, and the winning row', () => {
    const m = rounds[0].matches[0]
    expect(m.teams).toEqual([
      [{ name: 'Ravin CHUCHAISRI', playerId: '1' }, { name: 'Shuwichak MEECHAI', playerId: '2' }],
      [{ name: 'Do Yeol CHOI', playerId: '3' }, { name: 'LIM Hyun Woo', playerId: '4' }],
    ])
    expect(m.seeds).toEqual(['1', undefined])
    expect(m.winner).toBe(1)
    expect(rounds[0].matches[1].winner).toBe(2)
  })

  test('an empty slot is an empty team, and an undecided match has no winner', () => {
    expect(rounds[1].matches[0].teams[1]).toEqual([])
    expect(rounds[1].matches[0].winner).toBeNull()
  })

  test('markup without bk rounds parses to nothing', () => {
    expect(parseBkRounds('<div class="bracket js-bracket"></div>')).toEqual([])
    expect(parseBkRounds('')).toEqual([])
  })
})
