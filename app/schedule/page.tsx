import type { Metadata } from 'next'
import ScheduleView from '@/components/ScheduleView'
import { getTodayIso } from '@/lib/today'
import { listUpcomingEvents } from '@/lib/upcoming/list'

export const metadata: Metadata = {
  title: 'Tournament schedule · ปฏิทินการแข่งขัน · BAT Unofficial Scoreboard',
  description: 'Upcoming badminton tournaments in Thailand: dates, venues, levels and application deadlines.',
}

export const dynamic = 'force-dynamic'

export default async function SchedulePage() {
  const today = getTodayIso()
  const events = (await listUpcomingEvents())
    .filter(e => e.endDate >= today)
    .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.endDate.localeCompare(b.endDate))
    .map(({ name, startDate, endDate, venue, url, level, category, deadline, closed, prospectus }) =>
      ({ name, startDate, endDate, venue, url, level, category, deadline: deadline ?? null, closed: closed ?? false, prospectus: prospectus ?? null }))
  return <ScheduleView events={events} today={today} />
}
