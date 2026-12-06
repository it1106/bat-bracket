/** @jest-environment jsdom */
import { fireEvent, render, screen, within } from '@testing-library/react'
import MatchSchedule from '@/components/MatchSchedule'
import { LanguageProvider } from '@/lib/LanguageContext'

jest.mock('../lib/today', () => ({ ...jest.requireActual('../lib/today'), getTodayIso: () => '2026-12-31' }))

it('uses compact relative labels across New Year and marks only published player match days', () => {
  const onDayChange = jest.fn()
  render(<LanguageProvider>
    <MatchSchedule groups={[]} days={[
      { date: '25691230', dateIso: '2026-12-30', label: '30/12', hasMatches: false },
      { date: '25691231', dateIso: '2026-12-31', label: '31/12' },
      { date: '25700101', dateIso: '2027-01-01', label: '01/01', hasMatches: true },
    ]} selectedDay="25691231" onDayChange={onDayChange} loading={false}
      playerQuery="Player One" playerSchedule={{ matchDates: ['25700101'] }} />
  </LanguageProvider>)
  const today = screen.getByRole('button', { name: 'Today, 31/12' })
  const tomorrow = screen.getByRole('button', { name: 'Tomorrow, 01/01, Selected player has matches' })
  expect(within(today).getByText('Today')).toBeInTheDocument()
  expect(today).toHaveAttribute('aria-current', 'date')
  expect(today).toHaveAttribute('aria-pressed', 'true')
  expect(today.querySelector('.ms-date-player-dot')).toBeNull()
  expect(tomorrow.querySelector('.ms-date-player-dot')).not.toBeNull()
  expect(screen.getByRole('button', { name: '30/12' }).querySelector('.ms-date-player-dot')).toBeNull()
  fireEvent.click(tomorrow)
  expect(onDayChange).toHaveBeenCalledWith('25700101')
})
