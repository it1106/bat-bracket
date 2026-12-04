// Reads the app's own rendered bracket markup (bk-round / bk-match-box, as
// lib/providers/bwf/bracket-html.ts draws it) back into rounds of slot
// matches, the same shape lib/scraper.ts's parseBracketRounds gives for a raw
// BAT bracket. BWF brackets are only held in this rendered form.
//
// Position carries the bracket's structure: match `i` of round `r` is fed by
// matches `2i` (its first row) and `2i + 1` (its second row) of round `r - 1`.
import * as cheerio from 'cheerio'
import type { BracketRound, BracketSlotMatch, MatchPlayer } from '../types'

export function parseBkRounds(html: string): BracketRound[] {
  if (!html || !html.includes('bk-round')) return []
  const $ = cheerio.load(html)
  const rounds: BracketRound[] = []
  $('.bk-round').each((_, roundEl) => {
    const name = $(roundEl).find('.bk-round-label').first().text().trim()
    const matches: BracketSlotMatch[] = []
    $(roundEl).find('.bk-match-box').each((__, box) => {
      const rows = $(box).children('.bk-row').toArray().slice(0, 2)
      const teams: [MatchPlayer[], MatchPlayer[]] = [[], []]
      const seeds: [string | undefined, string | undefined] = [undefined, undefined]
      let winner: 1 | 2 | null = null
      rows.forEach((row, i) => {
        $(row).find('.bk-player[data-player-id]').each((___, p) => {
          const seed = $(p).find('.bk-seed').text().trim()
          if (seed && !seeds[i]) seeds[i] = seed
          const name = $(p).clone().children().remove().end().text().replace(/\s+/g, ' ').trim()
          const playerId = String($(p).attr('data-player-id') || '')
          if (name && playerId) teams[i].push({ name, playerId })
        })
        if ($(row).hasClass('winner')) winner = (i + 1) as 1 | 2
      })
      matches.push({ teams, seeds, winner, scores: [], walkover: false, retired: false })
    })
    if (name || matches.length) rounds.push({ name, matches })
  })
  return rounds
}
