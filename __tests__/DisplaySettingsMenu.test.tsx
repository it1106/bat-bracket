/** @jest-environment jsdom */
import { render, screen, fireEvent } from '@testing-library/react'
import DisplaySettingsMenu from '@/components/DisplaySettingsMenu'
import { LanguageProvider } from '@/lib/LanguageContext'
import { ThemeProvider } from '@/lib/ThemeContext'

function renderMenu() {
  return render(
    <LanguageProvider>
      <ThemeProvider>
        <DisplaySettingsMenu />
      </ThemeProvider>
    </LanguageProvider>,
  )
}

describe('DisplaySettingsMenu', () => {
  beforeEach(() => {
    localStorage.clear()
    document.documentElement.classList.remove('dark')
    document.documentElement.removeAttribute('data-text-size')
  })

  it('opens popover on click and switches theme, text size, and language', () => {
    renderMenu()
    const trigger = screen.getByRole('button', { name: 'Display' })
    fireEvent.click(trigger)
    expect(screen.getByRole('dialog', { name: 'Display' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /dark mode/i }))
    expect(document.documentElement.classList.contains('dark')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'Large' }))
    expect(document.documentElement.getAttribute('data-text-size')).toBe('large')

    fireEvent.click(screen.getByRole('button', { name: /ไทย/i }))
    expect(localStorage.getItem('batbracket.lang')).toBe('th')

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
