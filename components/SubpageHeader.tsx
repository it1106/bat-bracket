'use client'

import Link from 'next/link'
import { useLanguage } from '@/lib/LanguageContext'
import OnlinePill from '@/components/OnlinePill'
import DisplaySettingsMenu from '@/components/DisplaySettingsMenu'

export default function SubpageHeader() {
  const { t } = useLanguage()
  return (
    <div className="flex items-center justify-between gap-2 mb-3">
      <Link href="/" className="pp-back" style={{ marginBottom: 0 }}>
        ← {t('homeBack')}
      </Link>
      <div className="flex items-center gap-2">
        <OnlinePill />
        <DisplaySettingsMenu />
      </div>
    </div>
  )
}
