/** @jest-environment jsdom */
import { fireEvent, render, screen, within } from '@testing-library/react'
import MatchSchedule from '@/components/MatchSchedule'
import { LanguageProvider } from '@/lib/LanguageContext'
import { splitAssignedCourt } from '@/lib/courtDisplay'
import type { MatchDay, MatchEntry, MatchScheduleGroup } from '@/lib/types'

const player = 'ภานุรุจ แก้ววิมล'
const day: MatchDay = { date: '25691206', dateIso: '2026-12-06', label: '06/12' }
const nextDay: MatchDay = { date: '25691207', dateIso: '2026-12-07', label: '07/12' }
const match: MatchEntry = {
  draw: 'BS U11', drawNum: '1', round: 'R16', team1: [{ name: player, playerId: '1' }],
  team2: [{ name: 'Player Two', playerId: '2' }], winner: 2,
  scores: [{ t1: 5, t2: 15 }, { t1: 9, t2: 15 }],
  court: 'Main Gym - A-02', walkover: false, retired: false, nowPlaying: false,
}
const groups = (m: MatchEntry): MatchScheduleGroup[] => [{ type: 'time', time: '10:00', matches: [m] }]
const base = { groups: groups(match), days: [day, nextDay], selectedDay: day.date,
  onDayChange: jest.fn(), playerQuery: player, loading: false }

it('recognises a court identifier without inventing one from a venue name', () => {
  expect(splitAssignedCourt('อาคาร 4,000 ที่นั่ง - 5')).toEqual({ number: '5', venue: 'อาคาร 4,000 ที่นั่ง' })
  expect(splitAssignedCourt('Main Gym - A-02')).toEqual({ number: 'A-02', venue: 'Main Gym' })
  expect(splitAssignedCourt('Court - 3')).toEqual({ number: '3', venue: '' })
  expect(splitAssignedCourt('Hall 2', true)).toBeNull()
  expect(splitAssignedCourt('Main Location - Warmup', true)).toBeNull()
})

it('puts the court first, keeps the venue, and aligns game scores by side with a winner check', () => {
  const { container } = render(<LanguageProvider><MatchSchedule {...base} /></LanguageProvider>)
  expect(screen.getByText('Court A-02')).toHaveClass('ms-court-badge')
  expect(screen.getAllByText('Main Gym').length).toBeGreaterThan(0)
  const rows = Array.from(container.querySelectorAll<HTMLElement>('.ms-board-row'))
  expect(rows.map(row => Array.from(row.querySelectorAll('.ms-board-set')).map(cell => cell.textContent)))
    .toEqual([['5', '9'], ['15', '15']])
  expect(within(rows[0]).queryByRole('img', { name: 'Winner' })).toBeNull()
  expect(within(rows[1]).getByRole('img', { name: 'Winner' })).toHaveTextContent('✓')
})

it('does not promote an unassigned court to a badge', () => {
  const { container } = render(<LanguageProvider><MatchSchedule {...base}
    groups={[{ type: 'court', court: 'Main Gym - 5', matches: [{ ...match, winner: null, scores: [], sequenceLabel: 'Court and time TBA' }] }]} />
  </LanguageProvider>)
  expect(container.querySelector('.ms-court-badge')).toBeNull()
})

it('adds the compact shortcut only with a confirmed upcoming match and follows its date', () => {
  const next = { day: nextDay, time: '14:00', opponent: 'Player Two', match: { ...match, winner: null, scores: [] } }
  const { rerender } = render(<LanguageProvider><MatchSchedule {...base} playerSchedule={{ next }} /></LanguageProvider>)
  expect(screen.queryByRole('complementary', { name: 'Selected player shortcut' })).toBeNull()
  rerender(<LanguageProvider><MatchSchedule {...base} playerSchedule={{ next }} showCourtsideBar /></LanguageProvider>)
  const bar = within(screen.getByRole('complementary', { name: 'Selected player shortcut' }))
  expect(bar.getByText(player)).toBeInTheDocument()
  fireEvent.click(bar.getByRole('button', { name: 'Next match' }))
  expect(base.onDayChange).toHaveBeenCalledWith(nextDay.date)
  rerender(<LanguageProvider><MatchSchedule {...base} playerSchedule={{ latest: next }}
    playerScheduleStatus="ready" showCourtsideBar /></LanguageProvider>)
  expect(screen.queryByRole('complementary', { name: 'Selected player shortcut' })).toBeNull()
})

it.each([1, 2] as const)('puts the walkover badge opposite winner %s, with no score cells', winner => {
  const { container } = render(<LanguageProvider><MatchSchedule {...base}
    groups={groups({ ...match, walkover: true, winner })} />
  </LanguageProvider>)
  const card = container.querySelector('.ms-match')!
  expect(card).toHaveClass('ms-match--score-columns')
  expect(card.querySelectorAll('.ms-board-row')).toHaveLength(2)
  expect(card.querySelectorAll('.ms-board-set')).toHaveLength(0)
  expect(card.querySelector('.ms-board-row.winner .ms-winner-check')).toHaveTextContent('✓')
  const badge = screen.getByText('Walkover')
  expect(badge).toHaveClass('ms-result-status')
  const rows = card.querySelectorAll('.ms-board-row')
  expect(badge.closest('.ms-board-row')).toBe(rows[2 - winner])
  expect(rows[winner - 1]).toHaveClass('winner')
  expect(rows[winner - 1].querySelector('.ms-result-status')).toBeNull()
  expect(card.querySelector('.ms-meta .ms-result-status')).toBeNull()
})

it('places the retirement badge on the losing row and keeps the recorded partial score', () => {
  const { container } = render(<LanguageProvider><MatchSchedule {...base}
    groups={groups({ ...match, retired: true, scores: [{ t1: 15, t2: 7 }, { t1: 2, t2: 5 }] })} />
  </LanguageProvider>)
  const rows = Array.from(container.querySelectorAll('.ms-board-row'))
  expect(screen.getByText('Retired').closest('.ms-board-row')).toBe(rows[0])
  expect(rows[1]).toHaveClass('winner')
  expect(rows[1].querySelector('.ms-result-status')).toBeNull()
  expect(rows.map(row => Array.from(row.querySelectorAll('.ms-board-set')).map(cell => cell.textContent)))
    .toEqual([['15', '2'], ['7', '5']])
})

it('keeps the walkover status in the match details if no winner is reported', () => {
  const { container } = render(<LanguageProvider><MatchSchedule {...base}
    groups={groups({ ...match, walkover: true, winner: null })} />
  </LanguageProvider>)
  expect(screen.getByText('Walkover').closest('.ms-meta')).not.toBeNull()
  expect(container.querySelector('.ms-board .ms-winner-check')).toBeNull()
})
