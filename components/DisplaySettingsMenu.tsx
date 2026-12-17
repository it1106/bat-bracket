'use client'

import { useEffect, useRef, useState } from 'react'
import { useLanguage } from '@/lib/LanguageContext'
import { useOptionalTheme } from '@/lib/ThemeContext'
import { track } from '@/lib/analytics'
import {
  TEXT_SIZES,
  TEXT_SIZE_KEY,
  applyTextSize,
  isTextSize,
  type TextSize,
} from '@/lib/textSize'

export default function DisplaySettingsMenu() {
  const { lang, setLang, t } = useLanguage()
  const themeCtx = useOptionalTheme()
  const theme = themeCtx?.theme ?? 'light'
  const setTheme = themeCtx?.setTheme ?? (() => {})
  const [open, setOpen] = useState(false)
  const [textSize, setTextSize] = useState<TextSize>('normal')
  const wrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const current = document.documentElement.getAttribute('data-text-size')
    if (isTextSize(current)) setTextSize(current)
  }, [])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('touchstart', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('touchstart', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const chooseTheme = (next: 'light' | 'dark') => {
    if (next === theme) return
    track('theme_changed', { from: theme, to: next })
    setTheme(next)
  }

  const chooseTextSize = (next: TextSize) => {
    if (next === textSize) return
    track('text_size_changed', { from: textSize, to: next })
    applyTextSize(next)
    setTextSize(next)
    try {
      if (next === 'normal') localStorage.removeItem(TEXT_SIZE_KEY)
      else localStorage.setItem(TEXT_SIZE_KEY, next)
    } catch {}
  }

  const chooseLang = (next: 'en' | 'th') => {
    if (next === lang) return
    track('language_changed', { from: lang, to: next })
    setLang(next)
  }

  return (
    <div ref={wrapRef} className="relative inline-block">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="true"
        aria-label={t('displaySettings')}
        title={t('displaySettings')}
        className="inline-flex items-center gap-1.5 h-[28px] px-2 rounded-md border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--bg)] text-[var(--fg)] text-xs font-semibold whitespace-nowrap transition-colors"
      >
        {/* Both icons, picked by CSS: the server can't know the theme, so
            choosing one here makes its HTML differ from a dark-mode browser's. */}
        <span aria-hidden="true" className="dark:hidden">☀</span>
        <span aria-hidden="true" className="hidden dark:inline">🌙</span>
        <span className="hidden sm:inline">{t('displaySettings')}</span>
        <span className="text-[10px] uppercase opacity-75">{lang}</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={t('displaySettings')}
          className="absolute right-0 top-full mt-1.5 z-[70] w-[240px] rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--fg)] shadow-lg p-3 space-y-3"
        >
          {/* Theme */}
          <div className="space-y-1">
            <div className="text-[length:calc(11px*var(--text-scale))] font-semibold text-[var(--muted)] uppercase tracking-wide">
              {t('themeLabel')}
            </div>
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                onClick={() => chooseTheme('light')}
                aria-pressed={theme === 'light'}
                className={`px-2 py-1 rounded text-xs font-semibold border transition-colors ${
                  theme === 'light'
                    ? 'bg-[var(--brand)] text-white border-[var(--brand)]'
                    : 'bg-[var(--bg)] text-[var(--fg)] border-[var(--border)] hover:border-[var(--brand)]'
                }`}
              >
                ☀ {t('lightMode')}
              </button>
              <button
                type="button"
                onClick={() => chooseTheme('dark')}
                aria-pressed={theme === 'dark'}
                className={`px-2 py-1 rounded text-xs font-semibold border transition-colors ${
                  theme === 'dark'
                    ? 'bg-[var(--brand)] text-white border-[var(--brand)]'
                    : 'bg-[var(--bg)] text-[var(--fg)] border-[var(--border)] hover:border-[var(--brand)]'
                }`}
              >
                🌙 {t('darkMode')}
              </button>
            </div>
          </div>

          {/* Text size */}
          <div className="space-y-1">
            <div className="text-[length:calc(11px*var(--text-scale))] font-semibold text-[var(--muted)] uppercase tracking-wide">
              {t('textSizeLabel')}
            </div>
            <div className="grid grid-cols-3 gap-1">
              {TEXT_SIZES.map((s) => {
                const label = t(
                  s === 'normal' ? 'textSizeNormal' : s === 'large' ? 'textSizeLarge' : 'textSizeLarger',
                )
                return (
                  <button
                    key={s}
                    type="button"
                    onClick={() => chooseTextSize(s)}
                    aria-pressed={textSize === s}
                    className={`px-1.5 py-1 rounded text-xs font-semibold border transition-colors ${
                      textSize === s
                        ? 'bg-[var(--brand)] text-white border-[var(--brand)]'
                        : 'bg-[var(--bg)] text-[var(--fg)] border-[var(--border)] hover:border-[var(--brand)]'
                    }`}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
          </div>

          {/* Language */}
          <div className="space-y-1">
            <div className="text-[length:calc(11px*var(--text-scale))] font-semibold text-[var(--muted)] uppercase tracking-wide">
              {t('languageLabel')}
            </div>
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                onClick={() => chooseLang('en')}
                aria-pressed={lang === 'en'}
                className={`px-2 py-1 rounded text-xs font-semibold border transition-colors ${
                  lang === 'en'
                    ? 'bg-[var(--brand)] text-white border-[var(--brand)]'
                    : 'bg-[var(--bg)] text-[var(--fg)] border-[var(--border)] hover:border-[var(--brand)]'
                }`}
              >
                English (EN)
              </button>
              <button
                type="button"
                onClick={() => chooseLang('th')}
                aria-pressed={lang === 'th'}
                className={`px-2 py-1 rounded text-xs font-semibold border transition-colors ${
                  lang === 'th'
                    ? 'bg-[var(--brand)] text-white border-[var(--brand)]'
                    : 'bg-[var(--bg)] text-[var(--fg)] border-[var(--border)] hover:border-[var(--brand)]'
                }`}
              >
                ไทย (TH)
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
