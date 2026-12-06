export type ScheduleView = 'matches' | 'custom' | 'live'

export type ScheduleUi = {
  sortMode: 'court' | 'matchNum'
  selectedVenue: string
  collapsedGroups: string[]
}

export type MatchAnchor = {
  key: string
  top: number
  scrollY: number
  ui: ScheduleUi
}

export type ScoreboardOrigin = MatchAnchor & {
  tournament: string
  tournamentName: string
  day: string
  view: ScheduleView
  query: string
  excludeCompleted: boolean
  customTabId: string | null
}

export type MatchDetail =
  | { kind: 'player'; playerId: string }
  | { kind: 'h2h'; path: string }
  | { kind: 'bracket'; drawNum: string; round: string }

export type ScoreboardEntry = { origin: ScoreboardOrigin; detail?: MatchDetail }

const STATE_KEY = 'batmatchScoreboardV1'

export function readScoreboardEntry(state: History['state']): ScoreboardEntry | undefined {
  return state?.[STATE_KEY]
}

export function writeScoreboardEntry(entry: ScoreboardEntry | undefined, push = false) {
  // Keep Next's router state; replacing it breaks Back/Forward on other pages.
  const state = { ...window.history.state }
  if (entry) state[STATE_KEY] = entry
  else delete state[STATE_KEY]
  if (push) window.history.pushState(state, '')
  else window.history.replaceState(state, '')
}

export function restoreMatchAnchor(root: ParentNode, anchor: MatchAnchor) {
  const match = Array.from(root.querySelectorAll<HTMLElement>('[data-schedule-match-key]'))
    .find(card => card.dataset.scheduleMatchKey === anchor.key)
  const y = match ? window.scrollY + match.getBoundingClientRect().top - anchor.top : anchor.scrollY
  match?.focus({ preventScroll: true })
  window.scrollTo({ top: Math.max(0, y), behavior: 'instant' })
}
