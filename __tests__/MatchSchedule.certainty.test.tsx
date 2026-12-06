/** @jest-environment jsdom */
import { fireEvent, render, screen, within } from '@testing-library/react'
import MatchSchedule from '@/components/MatchSchedule'
import { LanguageProvider } from '@/lib/LanguageContext'
import type { MatchDay, MatchEntry, MatchScheduleGroup } from '@/lib/types'

const day: MatchDay = { date: '25691206', dateIso: '2026-12-06', label: '06/12' }
const match: MatchEntry = {
  draw: 'BS U11', drawNum: '1', round: 'R16',
  team1: [{ name: 'ภานุรุจ แก้ววิมล', playerId: '100' }], team2: [{ name: 'Player Two', playerId: '200' }],
  winner: null, scores: [], court: 'Court 2', walkover: false, retired: false, nowPlaying: false,
  winnerNextRound: 'Quarter final',
}
const groups: MatchScheduleGroup[] = [{ type: 'time', time: '14:00', matches: [match] }]
const base = { days: [day], selectedDay: day.date, onDayChange: jest.fn(), loading: false,
  playerQuery: match.team1[0].name, tournamentId: 'test-tournament' }

afterEach(() => localStorage.clear())

it('separates a verified conditional round from the scheduled match and keeps one match link', () => {
  render(<LanguageProvider><MatchSchedule {...base} groups={groups}
    playerSchedule={{ next: { day, match, time: '14:00', opponent: 'Player Two' } }}
    playerScheduleStatus="ready" /></LanguageProvider>)
  const card = within(screen.getByRole('region', { name: 'Next scheduled match' }))
  expect(card.getByText(/14:00/)).toBeInTheDocument()
  expect(card.getByText('If they win: Quarter Final')).toBeInTheDocument()
  expect(card.getAllByRole('button', { name: 'Go to match' })).toHaveLength(1)
  fireEvent.click(card.getByRole('button', { name: 'Go to match' }))
  expect(document.activeElement).toHaveAttribute('data-schedule-match-key')
})

it('shows the Thai conditional label and does not treat the projected round as a match', async () => {
  localStorage.setItem('batbracket.lang', 'th')
  render(<LanguageProvider><MatchSchedule {...base} groups={groups}
    playerSchedule={{ next: { day, match, time: '14:00', opponent: 'Player Two' } }}
    playerScheduleStatus="ready" /></LanguageProvider>)
  expect(await screen.findByText('หากชนะ จะเข้ารอบ: รอบก่อนรองชนะเลิศ')).toBeInTheDocument()
})

it('distinguishes a source publication notice from an empty day for a searched player', () => {
  const { rerender } = render(<LanguageProvider><MatchSchedule {...base} groups={[]}
    scheduleUnpublished /></LanguageProvider>)
  expect(screen.getByText('Schedule not published yet.')).toBeInTheDocument()
  rerender(<LanguageProvider><MatchSchedule {...base} groups={[]} /></LanguageProvider>)
  expect(screen.queryByText('Schedule not published yet.')).not.toBeInTheDocument()
  expect(screen.getByText(/^No matches for this search on /)).toBeInTheDocument()
})
