'use client'
import { forwardRef, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useLanguage } from '@/lib/LanguageContext'
import {
  buildSuggestions,
  currentTerm,
  replaceTerm,
  type Suggestion,
} from '@/lib/searchSuggestions'

interface Props {
  value: string
  onChange: (next: string) => void
  /** Players and event types present in what the current view has loaded, so
   *  every suggestion the reader picks is one that actually has matches. */
  candidates: readonly Suggestion[]
  playerSelected?: boolean
}

/** The search box with a partial-match list under it. Completion applies to
 *  the segment being typed, so an existing "BS U15 & " prefix survives. */
const PlayerSearchBox = forwardRef<HTMLInputElement, Props>(function PlayerSearchBox(
  { value, onChange, candidates, playerSelected = false },
  ref,
) {
  const { t } = useLanguage()
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const wrapRef = useRef<HTMLDivElement>(null)
  const listId = useId()

  const term = currentTerm(value).text
  const { players, countries, events, hits } = useMemo(() => {
    const suggestions = buildSuggestions(candidates, term)
    const players = suggestions.filter(hit => hit.kind === 'player')
    const countries = suggestions.filter(hit => hit.kind === 'country')
    const events = suggestions.filter(hit => hit.kind === 'event')
    return { players, countries, events, hits: [...players, ...countries, ...events] }
  }, [candidates, term])
  const visible = open && hits.length > 0

  // A fresh term starts with nothing highlighted, so a plain Enter keeps
  // behaving as it did before the list existed.
  useEffect(() => { setActive(-1) }, [term])

  useEffect(() => {
    if (!visible) return
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('touchstart', onDown)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('touchstart', onDown)
    }
  }, [visible])

  const accept = (hit: Suggestion) => {
    onChange(replaceTerm(value, hit.value))
    setOpen(false)
    setActive(-1)
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      if (visible) { e.stopPropagation(); setOpen(false) }
      return
    }
    if (!visible) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((i) => (i + 1) % hits.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((i) => (i <= 0 ? hits.length - 1 : i - 1))
    } else if (e.key === 'Enter' && active >= 0 && hits[active]) {
      e.preventDefault()
      accept(hits[active])
    }
  }

  const renderGroup = (items: Suggestion[], label: string, start: number) => items.length > 0 && (
    <li role="group" aria-label={label}>
      <div aria-hidden="true" className="px-2.5 pb-0.5 pt-1 text-xs font-semibold text-[var(--muted)]">{label}</div>
      <ul role="presentation">
        {items.map((hit, offset) => {
          const i = start + offset
          return (
            <li
              key={hit.value}
              id={listId + '-option-' + i}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => { e.preventDefault(); accept(hit) }}
              onClick={() => accept(hit)}
              onMouseEnter={() => setActive(i)}
              className={'flex min-h-11 cursor-pointer items-center px-2.5 text-xs text-[var(--fg)] sm:min-h-0 sm:py-1.5 ' +
                (i === active ? 'bg-[var(--border)]' : '')}
            >
              <span className="break-words">{hit.value}</span>
              {hit.kind === 'country' && hit.code && hit.code.toLowerCase() !== hit.value.toLowerCase() && (
                <span className="ml-auto pl-2 font-mono text-[10px] text-[var(--muted)]">{hit.code}</span>
              )}
              {hit.kind === 'event' && <span className="sr-only"> ({t('eventType')})</span>}
            </li>
          )
        })}
      </ul>
    </li>
  )

  return (
    <div ref={wrapRef} className="relative flex-1 min-w-[140px] sm:flex-none sm:shrink-0">
      {playerSelected && (
        <span aria-hidden="true" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-[var(--brand-fg)]">✓</span>
      )}
      <input
        ref={ref}
        type="text"
        placeholder={t('searchPlaceholder')}
        value={value}
        onChange={(e) => { onChange(e.target.value); setOpen(true) }}
        onClick={() => setOpen(true)}
        onKeyDown={onKeyDown}
        role="combobox"
        aria-expanded={visible}
        aria-controls={visible ? listId : undefined}
        aria-autocomplete="list"
        aria-activedescendant={visible && hits[active] ? listId + '-option-' + active : undefined}
        className={'w-full border pr-8 py-1.5 text-base text-[var(--fg)] sm:text-xs focus:outline-none focus:border-[var(--brand)] ' +
          (playerSelected ? 'rounded-full border-[var(--brand)] bg-[var(--bg)] pl-7 font-semibold' :
            'rounded-md border-[var(--border)] bg-[var(--surface)] pl-2.5')}
      />
      {value && (
        <button
          type="button"
          onClick={() => { onChange(''); setOpen(false) }}
          aria-label={t(playerSelected ? 'removeSelectedPlayer' : 'clearSearch')}
          className="absolute right-0 top-0 h-full w-8 flex items-center justify-center rounded-full text-[var(--muted)] hover:text-[var(--fg)] hover:bg-[var(--border)] text-[length:calc(11px*var(--text-scale))] leading-none"
        >✕</button>
      )}
      {visible && (
        <ul
          id={listId}
          role="listbox"
          aria-label={t('searchSuggestions')}
          className="absolute left-0 top-full mt-1 z-[60] w-[min(320px,calc(100vw-24px))] max-h-[min(320px,60vh)] overflow-y-auto py-1 rounded-md border border-[var(--border)] bg-[var(--surface)] shadow-lg"
        >
          {renderGroup(players, t('searchPlayerGroup'), 0)}
          {renderGroup(countries, t('searchCountryGroup'), players.length)}
          {renderGroup(events, t('searchEventGroup'), players.length + countries.length)}
        </ul>
      )}
    </div>
  )
})

export default PlayerSearchBox
