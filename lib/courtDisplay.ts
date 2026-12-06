export interface CourtDisplay {
  number: string
  venue: string
}

// BAT publishes "Venue - 5" or "Venue - A-02"; other feeds use "Court 5"
// or a bare court ID. Do not turn venue names ending in a digit into courts.
export function splitAssignedCourt(raw: string | undefined, allowBareId = false): CourtDisplay | null {
  const label = (raw ?? '').trim()
  if (!label || /^now\s*playing$/i.test(label)) return null
  const id = '(?:[A-Z]{0,2}-?\\d{1,3}[A-Z]?|[A-Z])'
  const standalone = new RegExp('^(?:Court|คอร์ท|สนาม)\\s*(?:-\\s*)?(' + id + ')$', 'i')
  const bare = new RegExp('^' + id + '$', 'i')
  const match = standalone.exec(label)
  if (match) return { number: match[1], venue: '' }
  const sep = label.lastIndexOf(' - ')
  if (sep > 0) {
    const venue = label.slice(0, sep).trim()
    const suffix = label.slice(sep + 3).trim()
    const court = standalone.exec(suffix)?.[1] ?? (bare.test(suffix) ? suffix : undefined)
    if (court) return { number: court, venue }
  }
  return allowBareId && bare.test(label) ? { number: label, venue: '' } : null
}
