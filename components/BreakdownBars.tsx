'use client'

import { percentLabel, type DonutSlice } from '@/lib/donut'

/**
 * A breakdown as one row per slice: name, a bar as long as its share, the
 * count and the share. Uses the donuts' colour slots, so a country or device
 * keeps its colour across /bmstats. Bars suit a breakdown with one big slice
 * (most users are in Thailand) better than a donut, where the small slices
 * shrink to slivers.
 */
export default function BreakdownBars({ slices, label }: { slices: DonutSlice[]; label: string }) {
  return (
    <ul className="bms-donut-wrap bms-bars" aria-label={label}>
      {slices.map((s) => (
        <li key={s.key} className="bms-bars-row">
          <span className="bms-bars-name">{s.name}</span>
          <span className="bms-track bms-bars-track" aria-hidden="true">
            <span className="bms-fill" style={{ width: `${Math.max(1.5, s.percent)}%`, background: `var(--bms-c${s.slot})` }} />
          </span>
          <span className="bms-bars-num">{s.count.toLocaleString('en-US')}</span>
          <span className="bms-bars-num bms-bars-share">{percentLabel(s.percent)}</span>
        </li>
      ))}
    </ul>
  )
}
