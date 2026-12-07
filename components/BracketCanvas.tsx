'use client'

import { useEffect, useRef, useState, useCallback, useMemo } from 'react'
import { applyPlayerHighlight } from '@/lib/usePlayerHighlight'
import { useLanguage } from '@/lib/LanguageContext'
import { longRoundL } from '@/lib/i18n'
import { formatMatchTime } from '@/lib/upcoming-match'

interface BracketCanvasProps {
  bracketHtml: string
  playerQuery: string
  bracketRef: React.RefObject<HTMLDivElement>
  onRoundClick?: (roundIndex: number) => void
  onPlayerClick?: (playerId: string) => void
  playerClubMap?: Record<string, string>
}

const MIN_ZOOM = 0.25
const MAX_ZOOM = 3

export default function BracketCanvas({
  bracketHtml,
  playerQuery,
  bracketRef,
  onRoundClick,
  onPlayerClick,
  playerClubMap,
}: BracketCanvasProps) {
  const { lang, t } = useLanguage()
  const containerRef = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(1)
  const scaleRef = useRef(1)
  const [activeMatchIdx, setActiveMatchIdx] = useState(0)
  const [isPinching, setIsPinching] = useState(false)
  const lastTouchDistance = useRef<number | null>(null)
  const [hintAcknowledged, setHintAcknowledged] = useState(() => {
    if (typeof window === 'undefined') return true
    try { return localStorage.getItem('batbracket.bracketHintAck') === '1' } catch { return true }
  })

  useEffect(() => { scaleRef.current = scale }, [scale])

  // Pre-compute HTML with tracked/highlighted classes embedded so all elements
  // (including off-screen) are styled correctly from initial render. Also tally
  // how many matches (bk-match-box) contain a highlighted row, so the search
  // can surface a match count without leaving the bracket view.
  const { html: displayHtml, matchCount } = useMemo(() => {
    if (!bracketHtml || typeof document === 'undefined') return { html: bracketHtml, matchCount: 0 }
    const wrapper = document.createElement('div')
    wrapper.innerHTML = bracketHtml

    wrapper.querySelectorAll<HTMLElement>('.bk-round-label').forEach((el) => {
      const raw = el.textContent ?? ''
      el.textContent = longRoundL(raw, lang)
    })

    wrapper.querySelectorAll<HTMLElement>('.bk-time').forEach((el) => {
      const raw = el.textContent ?? ''
      el.textContent = formatMatchTime(raw, lang)
    })

    applyPlayerHighlight(wrapper, playerQuery, playerClubMap)

    // A bracket match is one .bk-match-box; it's "matched" if either team row
    // got the .tracked class from the search above.
    let matchCount = 0
    wrapper.querySelectorAll<HTMLElement>('.bk-match-box').forEach((box) => {
      if (box.querySelector('.bk-row.tracked')) matchCount++
    })

    // Gold/silver/bronze medals: final round awards 🥇/🥈,
    // semi-final awards 🥉 to each losing team.
    const addMedal = (row: HTMLElement, emoji: string) => {
      row.querySelectorAll<HTMLElement>('.bk-player').forEach((p) => {
        if (!p.textContent?.trim()) return
        if (p.querySelector('.bk-medal')) return
        const m = document.createElement('span')
        m.className = 'bk-medal'
        m.textContent = `${emoji} `
        p.insertBefore(m, p.firstChild)
      })
    }
    const rounds = wrapper.querySelectorAll<HTMLElement>('.bk-round')
    if (rounds.length >= 1) {
      const finalBox = rounds[rounds.length - 1].querySelector<HTMLElement>('.bk-match-box')
      if (finalBox && finalBox.querySelector('.bk-row.winner')) {
        finalBox.querySelectorAll<HTMLElement>('.bk-row').forEach((row) => {
          addMedal(row, row.classList.contains('winner') ? '🥇' : '🥈')
        })
      }
    }
    if (rounds.length >= 2) {
      rounds[rounds.length - 2].querySelectorAll<HTMLElement>('.bk-match-box').forEach((box) => {
        if (!box.querySelector('.bk-row.winner')) return
        box.querySelectorAll<HTMLElement>('.bk-row').forEach((row) => {
          if (!row.classList.contains('winner')) addMedal(row, '🥉')
        })
      })
    }

    return { html: wrapper.innerHTML, matchCount }
  }, [bracketHtml, playerQuery, playerClubMap, lang])

  // Pulse the 2nd round header on every fresh bracket load to advertise the
  // collapse-on-click affordance. Stops once the user has clicked any round
  // header (acknowledgement persisted via localStorage).
  useEffect(() => {
    if (hintAcknowledged) return
    if (!bracketHtml || !containerRef.current) return
    const labels = containerRef.current.querySelectorAll<HTMLElement>('.bk-round-label')
    labels[1]?.classList.add('bk-round-label--hint')
  }, [bracketHtml, hintAcknowledged])

  const scrollToMatchedIndex = useCallback((index: number) => {
    if (!containerRef.current) return
    const boxes = Array.from(containerRef.current.querySelectorAll<HTMLElement>('.bk-match-box'))
      .filter((box) => box.querySelector('.bk-row.tracked'))
    const target = boxes[index] ?? containerRef.current.querySelector<HTMLElement>('.bk-row.tracked, .match__row.highlighted')
    if (!target) return
    const scrollEl = containerRef.current.parentElement
    if (!scrollEl) return
    const elemRect = target.getBoundingClientRect()
    const scrollRect = scrollEl.getBoundingClientRect()
    const s = scaleRef.current
    scrollEl.scrollTo({
      top: Math.max(0, scrollEl.scrollTop + (elemRect.top - scrollRect.top - 80) / s),
      left: Math.max(0, scrollEl.scrollLeft + (elemRect.left - scrollRect.left - 50) / s),
      behavior: 'smooth',
    })
  }, [])

  // Scroll to first match after DOM updates with new displayHtml
  useEffect(() => {
    setActiveMatchIdx(0)
    if (!containerRef.current || !playerQuery.trim()) return
    scrollToMatchedIndex(0)
  }, [displayHtml, playerQuery, scrollToMatchedIndex])

  // Pinch-zoom handling
  const handleTouchStart = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2) {
      setIsPinching(true)
      const dx = e.touches[1].clientX - e.touches[0].clientX
      const dy = e.touches[1].clientY - e.touches[0].clientY
      lastTouchDistance.current = Math.sqrt(dx * dx + dy * dy)
    }
  }, [])

  const handleTouchMove = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    if (!isPinching || e.touches.length !== 2 || lastTouchDistance.current === null) return
    const dx = e.touches[1].clientX - e.touches[0].clientX
    const dy = e.touches[1].clientY - e.touches[0].clientY
    const dist = Math.sqrt(dx * dx + dy * dy)
    const delta = dist / lastTouchDistance.current
    lastTouchDistance.current = dist
    setScale((s) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, s * delta)))
  }, [isPinching])

  const handleTouchEnd = useCallback(() => {
    setIsPinching(false)
    lastTouchDistance.current = null
  }, [])

  // Wheel zoom (ctrl+wheel or pinch on trackpad)
  const handleWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault()
      const delta = e.deltaY > 0 ? 0.9 : 1.1
      setScale((s) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, s * delta)))
    }
  }, [])

  const zoomIn = useCallback(() => setScale((s) => Math.min(MAX_ZOOM, s * 1.2)), [])
  const zoomOut = useCallback(() => setScale((s) => Math.max(MIN_ZOOM, s / 1.2)), [])
  const resetZoom = useCallback(() => setScale(1), [])
  const fitToWidth = useCallback(() => {
    const contentEl = containerRef.current
    const scrollEl = contentEl?.parentElement
    if (!contentEl || !scrollEl) return
    const naturalWidth = contentEl.scrollWidth
    const viewportWidth = scrollEl.clientWidth - 24
    if (naturalWidth <= 0 || viewportWidth <= 0) return
    const next = Math.min(1, Math.max(MIN_ZOOM, viewportWidth / naturalWidth))
    setScale(next)
    scrollEl.scrollTo({ left: 0, behavior: 'smooth' })
  }, [])

  const stepMatch = useCallback((delta: number) => {
    if (matchCount <= 1) return
    setActiveMatchIdx((prev) => {
      const next = (prev + delta + matchCount) % matchCount
      scrollToMatchedIndex(next)
      return next
    })
  }, [matchCount, scrollToMatchedIndex])

  const handleClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const label = (e.target as Element).closest('.bk-round-label')
    if (label) {
      if (!hintAcknowledged) {
        try { localStorage.setItem('batbracket.bracketHintAck', '1') } catch {}
        setHintAcknowledged(true)
        containerRef.current?.querySelectorAll<HTMLElement>('.bk-round-label--hint')
          .forEach((el) => el.classList.remove('bk-round-label--hint'))
      }
      const idx = parseInt(label.getAttribute('data-round-index') ?? '', 10)
      if (!isNaN(idx)) onRoundClick?.(idx)
      return
    }
    const playerEl = (e.target as Element).closest('.bk-player[data-player-id]')
    if (playerEl) {
      const playerId = playerEl.getAttribute('data-player-id')
      if (playerId) onPlayerClick?.(playerId)
    }
  }, [onRoundClick, onPlayerClick, hintAcknowledged])

  if (!bracketHtml) return null

  const showMatchCount = playerQuery.trim() !== ''

  return (
    <div className="relative w-full h-full">
      {/* Match count & Prev/Next stepper for the current search */}
      {showMatchCount && (
        <div className="absolute top-4 left-4 z-50 inline-flex items-center gap-1.5 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs font-semibold text-[var(--fg)] shadow-sm">
          <span>
            {matchCount > 1
              ? `${activeMatchIdx + 1} / ${matchCount}`
              : t('filterMatchCount').replace('{n}', String(matchCount)).replace('{s}', matchCount === 1 ? '' : 'es')}
          </span>
          {matchCount > 1 && (
            <>
              <button
                type="button"
                onClick={() => stepMatch(-1)}
                aria-label={t('bracketPrevMatch')}
                title={t('bracketPrevMatch')}
                className="px-1.5 py-0.5 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--brand)] leading-none"
              >‹</button>
              <button
                type="button"
                onClick={() => stepMatch(1)}
                aria-label={t('bracketNextMatch')}
                title={t('bracketNextMatch')}
                className="px-1.5 py-0.5 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--brand)] leading-none"
              >›</button>
            </>
          )}
        </div>
      )}
      {/* Zoom controls. Min-width rather than a fixed width: the column
          stretches all buttons to the widest, so "100%" never overflows when
          text is scaled up on phones. */}
      <div className="absolute top-4 right-4 z-50 flex flex-col gap-1">
        <button
          onClick={zoomIn}
          className="min-w-[2rem] h-8 px-1 bg-[var(--surface)] border border-[var(--border)] text-[var(--fg)] rounded-md text-sm font-bold shadow-sm hover:bg-[var(--bg)]"
          title="Zoom in"
        >+</button>
        <button
          onClick={zoomOut}
          className="min-w-[2rem] h-8 px-1 bg-[var(--surface)] border border-[var(--border)] text-[var(--fg)] rounded-md text-sm font-bold shadow-sm hover:bg-[var(--bg)]"
          title="Zoom out"
        >−</button>
        <button
          onClick={resetZoom}
          className="min-w-[2rem] h-8 px-1 bg-[var(--surface)] border border-[var(--border)] text-[var(--fg)] rounded-md text-xs font-bold shadow-sm hover:bg-[var(--bg)]"
          title="Reset zoom"
        >{Math.round(scale * 100)}%</button>
        <button
          type="button"
          onClick={fitToWidth}
          className="min-w-[2rem] h-8 px-1.5 bg-[var(--surface)] border border-[var(--border)] text-[var(--fg)] rounded-md text-xs font-semibold shadow-sm hover:bg-[var(--bg)]"
          title={t('bracketFitWidth')}
          aria-label={t('bracketFitWidth')}
        >{t('bracketFitWidth')}</button>
      </div>

      {/* Zoomable container */}
      <div
        className="bracket-canvas w-full h-full overflow-auto"
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onWheel={handleWheel}
        onClick={handleClick}
        style={{ cursor: isPinching ? 'grabbing' : 'grab' }}
      >
        <div
          ref={(el) => {
            ;(containerRef as React.MutableRefObject<HTMLDivElement | null>).current = el
            if (bracketRef) (bracketRef as React.MutableRefObject<HTMLDivElement | null>).current = el
          }}
          dangerouslySetInnerHTML={{ __html: displayHtml }}
          style={{
            transform: `scale(${scale})`,
            transformOrigin: 'top left',
            transition: isPinching ? 'none' : 'transform 0.1s ease-out',
          }}
        />
      </div>
    </div>
  )
}
