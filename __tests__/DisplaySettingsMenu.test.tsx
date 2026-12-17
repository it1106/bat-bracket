/** @jest-environment jsdom */
import { act, render, screen, fireEvent } from '@testing-library/react'
import { hydrateRoot } from 'react-dom/client'
import { TextEncoder } from 'util'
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

  it('hydrates in dark mode without differing from the server HTML', async () => {
    // jsdom has no TextEncoder, which the server renderer needs on load.
    global.TextEncoder ??= TextEncoder as typeof global.TextEncoder
    const { renderToString } = await import('react-dom/server')
    const ui = <LanguageProvider><ThemeProvider><DisplaySettingsMenu /></ThemeProvider></LanguageProvider>
    const host = document.createElement('div')
    document.body.appendChild(host)
    host.innerHTML = renderToString(ui) // the server only knows light
    document.documentElement.classList.add('dark')
    const error = jest.spyOn(console, 'error').mockImplementation(() => {})
    const onRecoverableError = jest.fn()
    let root!: ReturnType<typeof hydrateRoot>
    await act(async () => { root = hydrateRoot(host, ui, { onRecoverableError }) })
    expect(onRecoverableError).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
    act(() => root.unmount())
    host.remove()
    error.mockRestore()
  })
})
