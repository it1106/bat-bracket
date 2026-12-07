'use client'

import { useEffect, useRef, useState } from 'react'
import { useLanguage } from '@/lib/LanguageContext'
import { track } from '@/lib/analytics'

interface Props {
  title?: string
  className?: string
  compactOnMobile?: boolean
}

export default function ShareViewButton({ title, className = '', compactOnMobile = false }: Props) {
  const { t } = useLanguage()
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current)
  }, [])

  const handleShare = async () => {
    if (typeof window === 'undefined') return
    const url = window.location.href
    const shareTitle = title || document.title
    const isTouch = typeof navigator !== 'undefined' && navigator.maxTouchPoints > 0

    if (isTouch && typeof navigator.share === 'function') {
      try {
        await navigator.share({ title: shareTitle, url })
        track('view_shared', { method: 'web_share' })
        return
      } catch (err) {
        // User cancelled native share sheet; do not fall back to clipboard.
        if (err instanceof Error && err.name === 'AbortError') return
      }
    }

    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url)
      } else {
        const input = document.createElement('input')
        input.value = url
        document.body.appendChild(input)
        input.select()
        document.execCommand('copy')
        document.body.removeChild(input)
      }
      setCopied(true)
      track('view_shared', { method: 'clipboard' })
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => setCopied(false), 2000)
    } catch {}
  }

  return (
    <button
      type="button"
      onClick={() => void handleShare()}
      aria-label={copied ? t('shareViewCopied') : t('shareView')}
      title={copied ? t('shareViewCopied') : t('shareView')}
      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--bg)] text-[var(--fg)] text-xs font-semibold whitespace-nowrap transition-colors ${className}`}
    >
      <span aria-hidden="true">{copied ? '✓' : '🔗'}</span>
      <span className={compactOnMobile ? 'hidden sm:inline' : ''}>{copied ? t('shareViewCopied') : t('shareView')}</span>
    </button>
  )
}
