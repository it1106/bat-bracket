/** @jest-environment jsdom */
import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import BracketCanvas from '@/components/BracketCanvas'
import { LanguageProvider } from '@/lib/LanguageContext'

const SAMPLE_HTML = `
  <div class="bk-bracket">
    <div class="bk-round">
      <div class="bk-round-label" data-round-index="0">R16</div>
      <div class="bk-match-box">
        <div class="bk-row"><span class="bk-player">Somchai</span></div>
        <div class="bk-row"><span class="bk-player">Opponent 1</span></div>
      </div>
      <div class="bk-match-box">
        <div class="bk-row"><span class="bk-player">Somchai</span></div>
        <div class="bk-row"><span class="bk-player">Opponent 2</span></div>
      </div>
    </div>
  </div>
`

describe('BracketCanvas controls', () => {
  beforeEach(() => {
    Element.prototype.scrollTo = jest.fn()
  })

  it('renders Fit button and Prev/Next stepper when multiple matches match search', () => {
    const ref = React.createRef<HTMLDivElement>()
    render(
      <LanguageProvider>
        <BracketCanvas bracketHtml={SAMPLE_HTML} playerQuery="Somchai" bracketRef={ref} />
      </LanguageProvider>,
    )

    expect(screen.getByRole('button', { name: 'Fit' })).toBeInTheDocument()
    expect(screen.getByText('1 / 2')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Next match' }))
    expect(screen.getByText('2 / 2')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Previous match' }))
    expect(screen.getByText('1 / 2')).toBeInTheDocument()
  })
})
