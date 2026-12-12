/**
 * @jest-environment jsdom
 */
import { render, screen } from '@testing-library/react'
import BreakdownBars from '@/components/BreakdownBars'
import { countrySlices } from '@/lib/countryDonut'

describe('BreakdownBars', () => {
  it('lists each slice with its count, share and a bar as long as its share', () => {
    const slices = countrySlices([{ country: 'TH', count: 401 }, { country: 'SG', count: 6 }, { country: 'US', count: 5 }])
    const { container } = render(<BreakdownBars slices={slices} label="Today's users by country" />)
    const rows = screen.getAllByRole('listitem').map((li) => li.textContent)
    expect(rows).toEqual(['Thailand40197.3%', 'Singapore61.5%', 'United States51.2%'])
    const widths = Array.from(container.querySelectorAll<HTMLElement>('.bms-fill')).map((el) => el.style.width)
    expect(widths[0]).toBe(`${(401 / 412) * 100}%`)
    // 1.2% is drawn at the 1.5% minimum, so the sliver still shows.
    expect(widths[2]).toBe('1.5%')
    expect(screen.getByRole('list', { name: "Today's users by country" })).toBeTruthy()
  })

  it('draws a tiny share at a visible minimum width', () => {
    const { container } = render(
      <BreakdownBars slices={[{ key: 'x', name: 'X', count: 1, percent: 0.2, slot: 1 }]} label="x" />,
    )
    expect(container.querySelector<HTMLElement>('.bms-fill')?.style.width).toBe('1.5%')
  })
})
