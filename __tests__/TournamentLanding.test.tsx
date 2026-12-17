/** @jest-environment jsdom */
import { render, screen, fireEvent } from '@testing-library/react'
import TournamentLanding from '@/components/TournamentLanding'
import { LanguageProvider } from '@/lib/LanguageContext'
import type { TournamentInfo } from '@/lib/types'

const ACTIVE: TournamentInfo = {
  id: 'T1',
  name: 'Thailand Championships 2026',
  startDateIso: '2026-12-04',
  done: false,
  provider: 'bat',
  level: 1,
}

const RECENT: TournamentInfo = {
  id: 'T2',
  name: 'Bangkok Open 2026',
  startDateIso: '2026-11-01',
  done: true,
  provider: 'bwf',
}

describe('TournamentLanding', () => {
  it('renders active and recent tournaments and triggers selection on click', () => {
    const onSelect = jest.fn()
    render(
      <LanguageProvider>
        <TournamentLanding
          tournaments={[ACTIVE]}
          recentPast={[RECENT]}
          myMatches={<h2>My Matches</h2>}
          loading={false}
          hasOlder={false}
          filteredBySearch={false}
          onSelectTournament={onSelect}
          onBrowseOlder={jest.fn()}
        />
      </LanguageProvider>,
    )
    expect(screen.getAllByRole('heading').slice(0, 2).map(heading => heading.textContent)).toEqual([
      'My Matches', 'Live Badminton Scoreboard & Brackets',
    ])
    expect(screen.getByText('Thailand Championships 2026')).toBeInTheDocument()
    expect(screen.getByText('Bangkok Open 2026')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Tournament schedule/ })).toHaveAttribute('href', '/schedule')
    expect(screen.getByRole('link', { name: /View Leaderboards/ })).toHaveAttribute('href', '/leaderboards')
    fireEvent.click(screen.getByText('Thailand Championships 2026'))
    expect(onSelect).toHaveBeenCalledWith('T1')
  })

  it('renders loading skeletons while loading', () => {
    render(
      <LanguageProvider>
        <TournamentLanding
          tournaments={[]}
          recentPast={[]}
          loading={true}
          hasOlder={false}
          filteredBySearch={false}
          onSelectTournament={jest.fn()}
          onBrowseOlder={jest.fn()}
        />
      </LanguageProvider>,
    )
    expect(screen.getByLabelText('Loading…')).toBeInTheDocument()
  })
})
