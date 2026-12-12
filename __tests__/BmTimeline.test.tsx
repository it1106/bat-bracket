/**
 * @jest-environment jsdom
 */
import { render } from '@testing-library/react'
import { BmTimeline } from '@/components/BmTimeline'

const ticks = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLElement>('.bms-tl-tick')).map((el) => ({
    kind: el.className.includes('--deploy') ? 'deploy' : 'outage',
    left: parseFloat(el.style.left),
  }))

describe('BmTimeline event ticks', () => {
  it('puts a short outage and a deploy on the same day side by side', () => {
    const { container } = render(
      <BmTimeline
        generatedAt="2026-12-12T05:00:00Z" today="2026-12-12" history={[]} outages={[]} tournaments={[]}
        downMinutes={{ '2026-12-07': 1, '2026-12-08': 3 }}
        deploys={[{ at: '2026-12-07T03:00:00Z', commit: 'a', subject: 'x' }, { at: '2026-12-10T03:00:00Z', commit: 'b', subject: 'y' }]}
        slots={{}} totals={{}} highs={{}}
      />,
    )
    const day = 100 / 30
    // 13 Nov is column 0, so 7 Dec is column 24: outage left of mid-day, deploy right of it.
    const shared = ticks(container).filter((t) => t.left >= 24 * day && t.left < 25 * day)
    expect(shared.map((t) => t.kind)).toEqual(['outage', 'deploy'])
    expect(shared[0].left).toBeCloseTo(24.3 * day, 2)
    expect(shared[1].left).toBeCloseTo(24.7 * day, 2)
    // Days with only one of them keep it mid-day: the outage on 8 Dec, the deploy on 10 Dec.
    expect(ticks(container).find((t) => t.kind === 'outage' && t.left > 25 * day)?.left).toBeCloseTo(25.5 * day, 2)
    expect(ticks(container).find((t) => t.kind === 'deploy' && t.left > 25 * day)?.left).toBeCloseTo(27.5 * day, 2)
  })
})
