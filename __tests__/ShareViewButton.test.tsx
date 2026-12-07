/** @jest-environment jsdom */
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import ShareViewButton from '@/components/ShareViewButton'
import { LanguageProvider } from '@/lib/LanguageContext'

describe('ShareViewButton', () => {
  it('copies the current URL to clipboard and shows Copied! feedback', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    Object.defineProperty(navigator, 'maxTouchPoints', {
      configurable: true,
      value: 0,
    })

    render(
      <LanguageProvider>
        <ShareViewButton title="BAT Test" />
      </LanguageProvider>,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Share' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(window.location.href))
    expect(await screen.findByText('Copied!')).toBeInTheDocument()
  })
})
