export type Lang = 'en' | 'th'

const ROUND_TRANSLATIONS: Record<string, string> = {
  'finale': 'Final',
  'halve finale': 'Semi Final',
  'kwartfinale': 'Quarter Final',
  'eerste ronde': 'R1',
  'tweede ronde': 'R2',
  'derde ronde': 'R3',
  'vierde ronde': 'R4',
  'groepsfase': 'Groups',
}

function normalizeRound(name: string): { kind: 'final' | 'semi' | 'quarter' | 'roundOf' | 'round' | 'raw'; n?: number; raw: string } {
  const n = name.trim()
  const translated = ROUND_TRANSLATIONS[n.toLowerCase()] ?? n
  const t = translated.trim()
  // Long forms plus the abbreviated codes ("F"/"SF"/"QF") the BWF live day
  // feed emits for the knockout stage (earlier rounds arrive as "R{n}", which
  // the round/round-of rules below already cover).
  if (/^final$/i.test(t) || /^f$/i.test(t)) return { kind: 'final', raw: t }
  if (/semi.?final/i.test(t) || /^sf$/i.test(t)) return { kind: 'semi', raw: t }
  if (/quarter.?final/i.test(t) || /^qf$/i.test(t)) return { kind: 'quarter', raw: t }
  const rofMatch = t.match(/round\s+of\s+(\d+)/i)
  if (rofMatch) return { kind: 'roundOf', n: parseInt(rofMatch[1], 10), raw: t }
  const rondVanMatch = t.match(/^ronde\s+van\s+(\d+)$/i)
  if (rondVanMatch) return { kind: 'roundOf', n: parseInt(rondVanMatch[1], 10), raw: t }
  const rMatch = t.match(/^(?:round|rd\.?|r)\s*(\d+)/i)
  if (rMatch) return { kind: 'round', n: parseInt(rMatch[1], 10), raw: t }
  const ordMatch = t.match(/^(\d+)(?:st|nd|rd|th)\s+round/i)
  if (ordMatch) return { kind: 'round', n: parseInt(ordMatch[1], 10), raw: t }
  return { kind: 'raw', raw: t }
}

/**
 * Where a round sits in a draw, earliest first: sort ascending to list a
 * player's matches from their first round to the final. Group/unknown rounds
 * come before any knockout round. "R64"-style codes (a power of two, 8 or
 * more) mean round-of-n, not the 64th round.
 */
export function roundStageRank(name: string): number {
  const r = normalizeRound(name)
  if (r.kind === 'final') return 100
  if (r.kind === 'semi') return 99
  if (r.kind === 'quarter') return 98
  const n = r.n ?? 0
  const isRoundOf = r.kind === 'roundOf' || (r.kind === 'round' && n >= 8 && (n & (n - 1)) === 0)
  if (isRoundOf && n > 0) return 100 - Math.log2(n)
  if (r.kind === 'round') return n
  return 0
}

export function longRoundL(name: string, lang: Lang = 'en'): string {
  const r = normalizeRound(name)
  if (lang === 'th') {
    if (r.kind === 'final') return 'รอบชิงชนะเลิศ'
    if (r.kind === 'semi') return 'รอบรองชนะเลิศ'
    if (r.kind === 'quarter') return 'รอบก่อนรองชนะเลิศ'
    if (r.kind === 'roundOf') return `รอบ ${r.n}`
    if (r.kind === 'round') return `รอบ ${r.n}`
    return r.raw
  }
  if (r.kind === 'final') return 'Final'
  if (r.kind === 'semi') return 'Semi Final'
  if (r.kind === 'quarter') return 'Quarter Final'
  if (r.kind === 'roundOf') return `Round of ${r.n}`
  if (r.kind === 'round') return `Round ${r.n}`
  return r.raw
}

export function abbrevRoundL(name: string, lang: Lang = 'en'): string {
  const r = normalizeRound(name)
  if (lang === 'th') {
    if (r.kind === 'final') return 'รอบชิง'
    if (r.kind === 'semi') return 'รอบรองฯ'
    if (r.kind === 'quarter') return 'รอบก่อนรองฯ'
    if (r.kind === 'roundOf') return `รอบ ${r.n}`
    if (r.kind === 'round') return `รอบ ${r.n}`
    return r.raw
  }
  if (r.kind === 'final') return 'F'
  if (r.kind === 'semi') return 'SF'
  if (r.kind === 'quarter') return 'QF'
  if (r.kind === 'roundOf') return `R${r.n}`
  if (r.kind === 'round') return `R${r.n}`
  return r.raw.split(/\s+/).map((w) => w[0]?.toUpperCase() ?? '').join('').slice(0, 4)
}

export type TKey =
  | 'appSubtitle'
  | 'appLogoAlt'
  | 'appLogoRefresh'
  | 'teamScheduleSave'
  | 'teamScheduleShare'
  | 'teamScheduleDownload'
  | 'teamSchedulePlaysAgain'
  | 'tournament'
  | 'officialPage'
  | 'draw'
  | 'trackLabel'
  | 'searchPlaceholder'
  | 'selectTournament'
  | 'pastEvents'
  | 'online'
  | 'textSize'
  | 'textSizeNormal'
  | 'textSizeLarge'
  | 'textSizeLarger'
  | 'onlineTooltip'
  | 'onlinePeak'
  | 'onlinePeakTooltip'
  | 'onlineUsers'
  | 'onlineUsersTooltip'
  | 'showOlderEvents'
  | 'filteredBySearch'
  | 'showPast'
  | 'hidePast'
  | 'selectDraw'
  | 'noDraws'
  | 'loading'
  | 'loadingBracket'
  | 'loadingMatches'
  | 'loadingPlayer'
  | 'loadingH2H'
  | 'exportJpg'
  | 'overview'
  | 'regulations'
  | 'tournamentInformation'
  | 'seededEntries'
  | 'staleCacheBanner'
  | 'staleCacheBannerSince'
  | 'diskCacheBadge'
  | 'diskCacheBadgeTooltip'
  | 'bracket'
  | 'matchSchedule'
  | 'winner'
  | 'notPlayed'
  | 'trackedPlayer'
  | 'viewingFrom'
  | 'showAllRounds'
  | 'startPrompt'
  | 'selectDrawPrompt'
  | 'noBracketPublished'
  | 'noMatchesScheduled'
  | 'chooseTournamentToSeeMatches'
  | 'noSearchMatchesOnDate'
  | 'noUnfinishedMatchesOnDate'
  | 'noUnfinishedSearchMatchesOnDate'
  | 'nextScheduledMatch'
  | 'conditionalWinnerRound'
  | 'scheduleNotPublishedYet'
  | 'latestResult'
  | 'goToScheduleMatch'
  | 'checkingTournamentDates'
  | 'partialTournamentSchedule'
  | 'noNextMatchPublished'
  | 'timeToBeConfirmed'
  | 'opponentToBeConfirmed'
  | 'eventsEntered'
  | 'matchResults'
  | 'matchHistory'
  | 'yob'
  | 'bye'
  | 'walkover'
  | 'resultPublishedAt'
  | 'onCourtSince'
  | 'retired'
  | 'matchResultRetired'
  | 'live'
  | 'nowPlaying'
  | 'noPlayerMatches'
  | 'noH2HData'
  | 'noH2HDiscipline'
  | 'filterAll'
  | 'filterSingles'
  | 'filterDoubles'
  | 'filterMixed'
  | 'vs'
  | 'vsMatch'
  | 'tbdOr'
  | 'clearSearch'
  | 'searchSuggestions'
  | 'searchPlayerGroup'
  | 'searchCountryGroup'
  | 'searchEventGroup'
  | 'removeSelectedPlayer'
  | 'matchDayToday'
  | 'matchDayTomorrow'
  | 'matchDayHasPlayer'
  | 'eventType'
  | 'highlight'
  | 'excludeCompleted'
  | 'sortByCourt'
  | 'sortByMatchNum'
  | 'venue'
  | 'allVenues'
  | 'darkMode'
  | 'lightMode'
  | 'close'
  | 'pathToFinal'
  | 'pathLikely'
  | 'pathOthers'
  | 'pathOthersOne'
  | 'pathPossible'
  | 'pathFirstMeeting'
  | 'pathRecord'
  | 'pathRank'
  | 'pathSeed'
  | 'pathBye'
  | 'pathWon'
  | 'pathLost'
  | 'pathOut'
  | 'pathRunnerUp'
  | 'pathChampion'
  | 'pathRecordNote'
  | 'pathLoadFailed'
  | 'backToMatch'
  | 'h2hButton'
  | 'langToggle'
  | 'statsCareer'
  | 'statsSingles'
  | 'statsDoubles'
  | 'statsMixed'
  | 'statsYearSuffix'
  | 'liveMatches'
  | 'jumpToNext'
  | 'courtBadge'
  | 'courtsideNextMatch'
  | 'selectedPlayerShortcut'
  | 'scrollToTop'
  | 'playingOrderNext'
  | 'playingOrderAway'
  | 'winRate'
  | 'bracketRoundHint'
  | 'searchNotFound'
  | 'filterMatchCount'
  | 'filterWonCount'
  | 'filterLossCount'
  | 'filterUndecidedCount'
  | 'searchHelp'
  | 'pleaseSelectTournament'
  | 'customTab'
  | 'customTabCreate'
  | 'customTabEdit'
  | 'customTabName'
  | 'customTabKeyword'
  | 'customTabKeywordPlaceholder'
  | 'customTabAddTooltip'
  | 'customTabSave'
  | 'customTabCancel'
  | 'customTabDelete'
  | 'customTabDeleteConfirm'
  | 'customTabEditTabs'
  | 'customTabEditDone'
  | 'tournamentStats'
  | 'statsKpiEvents'
  | 'statsKpiMatches'
  | 'statsKpiPlayers'
  | 'statsKpiMultiEvent'
  | 'statsKpiCourtTime'
  | 'statsKpiAvgMatch'
  | 'statsKpiThreeSetters'
  | 'statsKpiComebacks'
  | 'statsSectionByNumbers'
  | 'statsSectionMatchesPerDay'
  | 'statsSectionEvents'
  | 'statsSectionDrama'
  | 'statsSectionTopPlayers'
  | 'statsSectionCourtUtilization'
  | 'statsSectionClubMedals'
  | 'statsSectionCountryMedals'
  | 'statsSectionClubRosters'
  | 'statsSectionCountryRosters'
  | 'statsSectionCountryMatrix'
  | 'statsCountryMatrixHint'
  | 'statsCountryMatrixTotal'
  | 'statsCountryMatrixOpenFull'
  | 'statsCountryMatrixEmpty'
  | 'statsCountryMatrixAgeLabel'
  | 'statsCountryMatrixAllAges'
  | 'statsCountryMatrixGenderLabel'
  | 'statsCountryMatrixAllGenders'
  | 'statsCountryMatrixMale'
  | 'statsCountryMatrixFemale'
  | 'statsCountryMatrixMixed'
  | 'statsCountryMatrixEventLabel'
  | 'statsCountryMatrixAllEvents'
  | 'statsCountryMatrixSingles'
  | 'statsCountryMatrixDoubles'
  | 'statsShowAll'
  | 'statsShowLess'
  | 'statsMedalsPerEvent'
  | 'statsSectionEventBreakdown'
  | 'statsEventBreakdownAll'
  | 'statsEventBreakdownFilter'
  | 'statsEventBreakdownTotal'
  | 'statsEventBreakdownChampion'
  | 'statsColCountry'
  | 'statsColPlayers'
  | 'statsColActive'
  | 'statsColMedaled'
  | 'statsSectionMultiGold'
  | 'statsSectionIntegrity'
  | 'statsMarathonBadge'
  | 'statsHighestSetBadge'
  | 'statsHighestScoringBadge'
  | 'statsComebacksBadge'
  | 'statsMostCourtTimeBadge'
  | 'statsCol3Set'
  | 'statsColAvg'
  | 'statsColMatches'
  | 'statsColWinner'
  | 'statsColPlayer'
  | 'statsColClub'
  | 'statsColEvents'
  | 'statsCountryNoEvents'
  | 'rosterFilterPlaceholder'
  | 'rosterNoMatches'
  | 'rosterFilterActive'
  | 'rosterFilterEnded'
  | 'rosterFilterMedaled'
  | 'ppBack'
  | 'ppAgeYears'
  | 'ppStatTournaments'
  | 'ppMatchesWord'
  | 'ppRankMostTitles'
  | 'ppRankMostWins'
  | 'ppRankHighestWinPct'
  | 'ppRankMostCourtTime'
  | 'ppRankComebackWins'
  | 'ppRankThreeSetterWins'
  | 'ppBatRecord'
  | 'ppCareerThisYear'
  | 'ppTotal'
  | 'ppSingles'
  | 'ppDoubles'
  | 'ppMixed'
  | 'ppRankingBwf'
  | 'ppRankingCurrent'
  | 'ppAsOf'
  | 'ppTnAbbr'
  | 'ppPts'
  | 'ppKpiWins'
  | 'ppKpiLosses'
  | 'ppKpiWinRate'
  | 'ppKpiTitles'
  | 'ppByEventType'
  | 'ppWinRateSuffix'
  | 'ppTitleWord'
  | 'ppTitlesWord'
  | 'ppTournamentHistory'
  | 'ppTipSuperseded'
  | 'ppTipGuaranteed'
  | 'ppTipProjected'
  | 'ppDef'
  | 'ppLostTo'
  | 'ppWith'
  | 'ppRecentForm'
  | 'ppMatchCharacter'
  | 'ppCourtTime'
  | 'ppAvg'
  | 'ppLongest'
  | 'ppThreeSetterRate'
  | 'ppOf'
  | 'ppComebackWinsLabel'
  | 'ppComebackSub'
  | 'ppThreeSetterWinsLabel'
  | 'ppThreeSetterSub'
  | 'ppMeetings'
  | 'ppLast'
  | 'ppFrequentPartners'
  | 'statsColWL'
  | 'statsEmptyState'
  | 'statsLoadFailed'
  | 'statsSectionDefendingChampions'
  | 'statsSectionSchedulePreview'
  | 'statsKpiDraws'
  | 'statsColTopSeed'
  | 'statsScheduleOpensAt'
  | 'statsScheduleMatchesAcrossCourts'
  | 'statsPreMatchFooter'
  | 'alertsTitle'
  | 'alertsNewTournaments'
  | 'alertsNewSchedule'
  | 'alertsNewRanking'
  | 'alertsRankingTitle'
  | 'alertsBellAria'
  | 'followPlayer'
  | 'followingPlayer'
  | 'followingViaClub'
  | 'followViaClubNote'
  | 'followBlocked'
  | 'followNeedsInstall'
  | 'followInAppBrowser'
  | 'followCopyLink'
  | 'followLinkCopied'
  | 'followTierFull'
  | 'followTierResult'
  | 'followLimit'
  | 'followLocalNote'
  | 'followError'
  | 'followClub'
  | 'followingClub'
  | 'followClubWarning'
  | 'siteNewsTitle'
  | 'siteNewsNote'
  | 'followingTitle'
  | 'followingEmpty'
  | 'unfollow'
  | 'rankingDetailTitle'
  | 'rankingDetailTabSingles'
  | 'rankingDetailTabDoubles'
  | 'rankingDetailTabMixed'
  | 'rankingDetailTopTen'
  | 'rankingDetailOthersTournaments'
  | 'rankingDetailUncounted'
  | 'rankingDetailExpiringNext'
  | 'rankingDetailExpiringWithin4Weeks'
  | 'rankingDetailExpiresOn'
  | 'rankingDetailLoadFailed'
  | 'rankingDetailRetry'
  | 'rankingDetailEmpty'
  | 'viewFullProfile'
  | 'playerProfile'
  | 'byDiscipline'
  | 'singles' | 'doubles' | 'mixed'
  | 'tournamentHistory'
  | 'recentForm'
  | 'matchCharacter'
  | 'frequentOpponents'
  | 'frequentPartners'
  | 'opponentsWin30d' | 'opponentsWin90d' | 'opponentsWin180d'
  | 'opponentsWin1y' | 'opponentsWinAll' | 'opponentsEmptyWindow'
  | 'courtTime'
  | 'avgMatch'
  | 'longestMatch'
  | 'threeSetterRate'
  | 'comebackWins'
  | 'walkoversReceived'
  | 'walkoversGiven'
  | 'champion'
  | 'leaderboards'
  | 'leaderboardsSub'
  | 'lbHeadline' | 'lbDiscipline' | 'lbCharacter' | 'lbActivity' | 'lbRanking'
  | 'lbPoints' | 'lbWinners' | 'lbWinnersHelp' | 'lbWinnersYear'
  | 'lbRankingAsOf'
  | 'lbRankingSource'
  | 'leaderboardsShowMore' | 'leaderboardsShowLess'
  | 'lbSearchPlaceholder' | 'lbSearchEmpty'
  | 'currentRanking'
  | 'lbMostTitles' | 'lbMostWins' | 'lbHighestWinPct' | 'lbMostCourtTime'
  | 'lbHighestAvgCourtTime'
  | 'lbBestSingles' | 'lbBestDoubles' | 'lbBestMixed'
  | 'lbThreeSetterWins' | 'lbComebackWins' | 'lbDeciderRecord' | 'lb3Gamers'
  | 'lbMatchesLast90' | 'lbTournamentsEntered'
  | 'min20' | 'min10' | 'min5' | 'min20Timed'
  | 'lbMostTitlesHelp' | 'lbMostWinsHelp' | 'lbHighestWinPctHelp' | 'lbMostCourtTimeHelp'
  | 'myMatches' | 'myMatchesEmpty' | 'myMatchesIncomplete' | 'myMatchVersus' | 'myMatchWithPartner' | 'myMatchCourtTba' | 'myMatchTimeTba' | 'myMatchNotBefore'
  | 'landingHeroTitle' | 'landingHeroSub' | 'landingActiveSection' | 'landingRecentSection'
  | 'landingNoActive' | 'landingBrowseOlder' | 'landingOpenLeaderboards'
  | 'displaySettings' | 'themeLabel' | 'textSizeLabel' | 'languageLabel'
  | 'searchHelpLabel' | 'searchHelpTryExamples'
  | 'newsTitle' | 'newsOpen' | 'newsOk' | 'newsMore' | 'homeBack'
  | 'shareView' | 'shareViewCopied'
  | 'categoryAll'
  | 'disciplineFilter'
  | 'bracketFitWidth' | 'bracketPrevMatch' | 'bracketNextMatch'
  | 'filterByClub' | 'filtersLabel'
  | 'schTitle' | 'schSource' | 'schEmpty' | 'schEvent' | 'schDate' | 'schLocation' | 'schLevel' | 'schDeadline'
  | 'schProspectus' | 'schNoProspectus' | 'schNoDeadline' | 'schPassed' | 'schOpen' | 'schDayLeft' | 'schLastDay' | 'schDaysLeft'
  | 'schSearch' | 'schClear' | 'schAllLevels' | 'schNoLevel' | 'schNoMatch'
  | 'schView' | 'schListView' | 'schCalendarView' | 'schToday' | 'schPreviousMonth' | 'schNextMonth'
  | 'schEmptyMonth' | 'schMonthEvents'
  | 'lbHighestAvgCourtTimeHelp'
  | 'lbBestSinglesHelp' | 'lbBestDoublesHelp' | 'lbBestMixedHelp'
  | 'lbThreeSetterWinsHelp' | 'lbComebackWinsHelp' | 'lbDeciderRecordHelp' | 'lb3GamersHelp'
  | 'lbMatchesLast90Help' | 'lbTournamentsEnteredHelp'

const dict: Record<Lang, Record<TKey, string>> = {
  en: {
    appSubtitle: 'Check BAT/BWF official website for accuracy',
    appLogoAlt: 'BatMatch — Unofficial Scoreboard',
    appLogoRefresh: 'Refresh the page',
    teamScheduleSave: 'Save this schedule as a picture',
    teamScheduleShare: 'Share',
    teamScheduleDownload: 'Download',
    teamSchedulePlaysAgain: 'If wins, plays again',
    tournament: 'Tournament',
    officialPage: 'Official page',
    draw: 'Draw',
    trackLabel: 'Search',
    searchPlaceholder: 'Player, club, or event',
    selectTournament: '— Select tournament —',
    pastEvents: 'Past Month Events',
    online: 'online',
    textSize: 'Text size: {size}',
    textSizeNormal: 'Normal',
    textSizeLarge: 'Large',
    textSizeLarger: 'Larger',
    onlineTooltip: 'People viewing BATMatch right now',
    onlinePeak: '{n} peak',
    onlinePeakTooltip: 'Most people viewing BATMatch at the same time today',
    onlineUsers: '{n} today',
    onlineUsersTooltip: 'Browsers that opened BATMatch today (since midnight, Bangkok time)',
    showOlderEvents: 'Show older events…',
    filteredBySearch: 'filtered by search',
    showPast: 'Show past',
    hidePast: 'Hide past',
    selectDraw: '— Select draw —',
    noDraws: 'No draws',
    loading: 'Loading…',
    loadingBracket: 'Loading bracket…',
    loadingMatches: 'Loading matches…',
    loadingPlayer: 'Loading player profile…',
    loadingH2H: 'Loading H2H data…',
    exportJpg: '↓ Export JPG',
    overview: 'Info',
    regulations: 'Regulations',
    tournamentInformation: 'Tournament Information',
    seededEntries: 'Seeded Entries',
    staleCacheBanner: 'BAT server is down — serving from cache. Data may be behind.',
    staleCacheBannerSince: 'BAT server is down since {time} — serving from cache. Data may be behind.',
    diskCacheBadge: 'Cached',
    diskCacheBadgeTooltip: 'Served from disk cache (immutable past data). No live BAT call was made for this page.',
    bracket: 'Bracket',
    matchSchedule: 'Schedule',
    backToMatch: 'Back to match',
    winner: 'Winner',
    notPlayed: 'Not played',
    trackedPlayer: 'Tracked player',
    viewingFrom: 'Viewing from',
    showAllRounds: '↩ Show all rounds',
    startPrompt: 'Select a tournament above to get started.',
    selectDrawPrompt: 'Select a draw to view the bracket.',
    noBracketPublished: 'No bracket has been published.',
    noMatchesScheduled: 'No matches scheduled for this day.',
    chooseTournamentToSeeMatches: 'Choose a tournament to see matches.',
    noSearchMatchesOnDate: 'No matches for this search on {date}.',
    noUnfinishedMatchesOnDate: 'No unfinished matches on {date}.',
    noUnfinishedSearchMatchesOnDate: 'No unfinished matches for this search on {date}.',
    nextScheduledMatch: 'Next scheduled match',
    conditionalWinnerRound: 'If they win: {round}',
    scheduleNotPublishedYet: 'Schedule not published yet.',
    latestResult: 'Latest result',
    goToScheduleMatch: 'Go to match',
    checkingTournamentDates: 'Checking other dates…',
    partialTournamentSchedule: 'Some dates could not be verified.',
    noNextMatchPublished: 'No upcoming match is listed.',
    timeToBeConfirmed: 'Time TBA',
    opponentToBeConfirmed: 'Opponent TBA',
    eventsEntered: 'Events Entered',
    matchResults: 'Match Results',
    matchHistory: 'Match History',
    yob: 'YOB',
    bye: 'Bye',
    walkover: 'Walkover',
    resultPublishedAt: 'Score published at',
    onCourtSince: 'On court since',
    retired: 'Ret.',
    matchResultRetired: 'Retired',
    live: 'LIVE',
    nowPlaying: 'Now Playing',
    noPlayerMatches: 'No match data available yet.',
    noH2HData: 'No H2H data available.',
    noH2HDiscipline: 'No matches for this discipline.',
    filterAll: 'All',
    filterSingles: 'Singles',
    filterDoubles: 'Doubles',
    filterMixed: 'Mixed',
    vs: 'vs',
    vsMatch: 'vs.',
    tbdOr: 'or',
    clearSearch: 'Clear search',
    searchSuggestions: 'Matching players and events',
    searchPlayerGroup: 'Players',
    searchCountryGroup: 'Countries',
    searchEventGroup: 'Events',
    removeSelectedPlayer: 'Clear selected player',
    matchDayToday: 'Today',
    matchDayTomorrow: 'Tomorrow',
    matchDayHasPlayer: 'Selected player has matches',
    eventType: 'Event',
    highlight: 'Highlight',
    excludeCompleted: 'Hide finished',
    sortByCourt: 'By court',
    sortByMatchNum: 'By match #',
    venue: 'Venue',
    allVenues: 'All venues',
    darkMode: 'Dark mode',
    lightMode: 'Light mode',
    close: 'Close',
    pathToFinal: 'Road to Final',
    pathLikely: 'Likely',
    pathOthers: '+{n} others',
    pathOthersOne: '+1 other',
    pathPossible: '{n} possible opponents',
    pathFirstMeeting: 'First meeting',
    pathRecord: 'Record {w}–{l}',
    pathRank: 'Rank {n}',
    pathSeed: 'Seed {n}',
    pathBye: 'Bye',
    pathWon: 'Won',
    pathLost: 'Lost',
    pathOut: 'Out in {round}',
    pathRunnerUp: 'Runner-up',
    pathChampion: 'Champion',
    pathRecordNote: 'Records count matches in tournaments tracked on BATMatch.',
    pathLoadFailed: 'Could not load the path for this draw.',
    h2hButton: 'H2H',
    langToggle: 'ภาษาไทย',
    statsCareer: 'Career · this year in parens',
    statsSingles: 'Singles',
    statsDoubles: 'Doubles',
    statsMixed: 'Mixed',
    statsYearSuffix: 'YTD',
    liveMatches: 'Live Matches',
    jumpToNext: 'Next match ↓',
    courtBadge: 'Court {id}',
    courtsideNextMatch: 'Next match',
    selectedPlayerShortcut: 'Selected player shortcut',
    scrollToTop: 'Top ↑',
    playingOrderNext: 'Up next',
    playingOrderAway: '{n} away',
    winRate: 'Win rate',
    bracketRoundHint: 'Tip: click a round header to collapse the bracket to that round.',
    searchNotFound: 'Search not found.  Searched player or team does not compete today',
    filterMatchCount: '{n} match{s}',
    filterWonCount: 'won {n}',
    filterLossCount: 'loss {n}',
    filterUndecidedCount: 'undecided {n}',
    searchHelp: 'Player name, club, event, or round (QF, SF, R16, F). You can use & (and) or | (or) to search — e.g. kba & QF will show only Kasemsak players in the quarter finals.',
    pleaseSelectTournament: 'Please select a tournament',
    customTab: 'Custom',
    customTabCreate: 'New Custom Search',
    customTabEdit: 'Edit Custom Tab',
    customTabName: 'Tab name',
    customTabKeyword: 'Search keywords',
    customTabKeywordPlaceholder: 'Name, club, or event e.g. BD U15',
    customTabAddTooltip: 'Add custom tab',
    customTabSave: 'Save',
    customTabCancel: 'Cancel',
    customTabDelete: 'Delete',
    customTabDeleteConfirm: 'Confirm delete',
    customTabEditTabs: 'Edit tabs',
    customTabEditDone: 'Done',
    tournamentStats: 'Tournament stats',
    statsKpiEvents: 'Events',
    statsKpiMatches: 'Completed Matches',
    statsKpiPlayers: 'Players',
    statsKpiMultiEvent: 'Multi-event players',
    statsKpiCourtTime: 'Court time',
    statsKpiAvgMatch: 'Avg match',
    statsKpiThreeSetters: '3-setters',
    statsKpiComebacks: 'Comeback wins',
    statsSectionByNumbers: 'Tournament by Numbers',
    statsSectionMatchesPerDay: 'Matches per day / court time',
    statsSectionEvents: 'Events',
    statsSectionDrama: 'Match drama',
    statsSectionTopPlayers: 'Top players (by tournament wins)',
    statsSectionCourtUtilization: 'Court utilization',
    statsSectionClubMedals: 'Top clubs by medals',
    statsSectionCountryMedals: 'Top countries by medals',
    statsSectionClubRosters: 'Club / Team',
    statsSectionCountryRosters: 'Country',
    statsSectionCountryMatrix: 'Country head-to-head',
    statsCountryMatrixHint: 'Each cell: the row country’s wins–losses and win% vs the column country.',
    statsCountryMatrixTotal: 'Overall',
    statsCountryMatrixOpenFull: 'Open full page',
    statsCountryMatrixEmpty: 'No country head-to-head data for this tournament.',
    statsCountryMatrixAgeLabel: 'Age group:',
    statsCountryMatrixAllAges: 'All ages',
    statsCountryMatrixGenderLabel: 'Gender:',
    statsCountryMatrixAllGenders: 'All',
    statsCountryMatrixMale: 'Male',
    statsCountryMatrixFemale: 'Female',
    statsCountryMatrixMixed: 'Mixed',
    statsCountryMatrixEventLabel: 'Event:',
    statsCountryMatrixAllEvents: 'All',
    statsCountryMatrixSingles: 'Singles',
    statsCountryMatrixDoubles: 'Doubles',
    statsShowAll: 'Show all',
    statsMedalsPerEvent: 'Count medals (doubles = 1)',
    statsSectionEventBreakdown: 'Event Breakdown',
    statsEventBreakdownAll: 'All events',
    statsEventBreakdownFilter: 'Event',
    statsEventBreakdownTotal: 'Total',
    statsEventBreakdownChampion: 'Champion',
    statsShowLess: 'Show less',
    statsColCountry: 'Country',
    statsColPlayers: 'Players',
    statsColActive: 'Active',
    statsColMedaled: 'Medaled',
    statsCountryNoEvents: 'No events listed',
    rosterFilterPlaceholder: 'Filter by name or event',
    rosterNoMatches: 'No matches',
    rosterFilterActive: 'Active',
    rosterFilterEnded: 'Ended',
    rosterFilterMedaled: 'Medaled',
    ppBack: 'Back',
    ppAgeYears: '{n} yrs',
    ppStatTournaments: 'tournaments',
    ppMatchesWord: 'matches',
    ppRankMostTitles: 'Most Titles',
    ppRankMostWins: 'Most Wins',
    ppRankHighestWinPct: 'Highest Win %',
    ppRankMostCourtTime: 'Most Court Time',
    ppRankComebackWins: 'Comeback Wins',
    ppRankThreeSetterWins: 'Three-setter Wins',
    ppBatRecord: 'BAT record',
    ppCareerThisYear: 'career (this year)',
    ppTotal: 'Total',
    ppSingles: 'singles',
    ppDoubles: 'doubles',
    ppMixed: 'mixed',
    ppRankingBwf: 'BWF Badminton Asia Ranking',
    ppRankingCurrent: 'Current Ranking',
    ppAsOf: 'as of',
    ppTnAbbr: 'tn',
    ppPts: 'pts',
    ppKpiWins: 'Wins',
    ppKpiLosses: 'Losses',
    ppKpiWinRate: 'Win Rate',
    ppKpiTitles: 'Titles',
    ppByEventType: 'By Event Type',
    ppWinRateSuffix: 'win rate',
    ppTitleWord: 'title',
    ppTitlesWord: 'titles',
    ppTournamentHistory: 'Tournament history',
    ppTipSuperseded: 'Superseded — a higher-scoring result in this discipline counts toward ranking',
    ppTipGuaranteed: 'Guaranteed minimum — still active in this event',
    ppTipProjected: 'Projected ranking points (from tournament level)',
    ppDef: 'def.',
    ppLostTo: 'lost to',
    ppWith: 'w/',
    ppRecentForm: 'Recent form',
    ppMatchCharacter: 'Match character',
    ppCourtTime: 'Court time',
    ppAvg: 'avg',
    ppLongest: 'longest',
    ppThreeSetterRate: 'Three-setter rate',
    ppOf: 'of',
    ppComebackWinsLabel: 'Comeback wins',
    ppComebackSub: 'won {n} of {m} after dropping game 1',
    ppThreeSetterWinsLabel: 'Three-setter wins',
    ppThreeSetterSub: 'of {n} three-setters played',
    ppMeetings: 'meetings',
    ppLast: 'last:',
    ppFrequentPartners: 'Frequent partners (doubles)',
    statsSectionMultiGold: 'Players with multiple gold medals',
    statsSectionIntegrity: 'Other stats',
    statsMarathonBadge: 'Marathon',
    statsHighestSetBadge: 'Highest-scoring set',
    statsHighestScoringBadge: 'Highest-scoring match',
    statsComebacksBadge: 'comeback wins',
    statsMostCourtTimeBadge: 'Most court time',
    statsCol3Set: '3-Game',
    statsColAvg: 'Avg Time',
    statsColMatches: 'Matches',
    statsColWinner: 'Winner(s)',
    statsColPlayer: 'Player',
    statsColClub: 'Club',
    statsColEvents: 'Events',
    statsColWL: 'W–L',
    statsEmptyState: "Competition hasn't started.  Check back when more matches are decided",
    statsLoadFailed: 'Could not load stats. Try again.',
    statsSectionDefendingChampions: 'Defending champions',
    statsSectionSchedulePreview: 'Opening day',
    statsKpiDraws: 'Draws',
    statsColTopSeed: 'Top seed',
    statsScheduleOpensAt: 'Opens at',
    statsScheduleMatchesAcrossCourts: 'matches across courts',
    statsPreMatchFooter: 'No matches completed yet — top players, drama, and integrity stats will appear after the first match.',
    alertsTitle: 'Notifications',
    alertsNewTournaments: 'New tournaments',
    alertsNewSchedule: 'New Schedule Published',
    alertsNewRanking: 'New Ranking',
    alertsRankingTitle: 'New ranking published',
    alertsBellAria: 'Notifications',
    followPlayer: 'Follow',
    followLocalNote: 'Local test mode.  Follows are saved in this browser and alerts are off.',
    followingPlayer: 'Following',
    followingViaClub: 'Following (club)',
    followViaClubNote: 'You follow this player through their club. To stop, unfollow the club from the bell at the top.',
    followBlocked: 'Notifications are blocked for this site. Allow them in your browser\'s site settings, then tap Follow again.',
    followNeedsInstall: 'On iPhone, alerts need BATMatch on your home screen: tap Share, then "Add to Home Screen", and open it from there.',
    followInAppBrowser: 'Alerts do not work inside this app\'s browser. Open BATMatch in Chrome or Safari.',
    followCopyLink: 'Copy link',
    followLinkCopied: 'Link copied',
    followTierFull: 'All alerts',
    followTierResult: 'Results only',
    followLimit: 'You are following as many as this device allows. Unfollow some first.',
    followError: 'Could not follow just now. Please try again.',
    followClub: 'Follow club',
    followingClub: 'Following club',
    followClubWarning: 'Every match by this club\'s players sends alerts. That can be many in a day.',
    siteNewsTitle: 'New tournaments, draws & schedules',
    siteNewsNote: 'Be told when a tournament is listed, when its draws are out, and when its schedule is published.',
    followingTitle: 'Following',
    followingEmpty: 'Follow a player to be told when their match is close, and how it ended. Follow a club to get its members\' results.',
    unfollow: 'Unfollow',
    rankingDetailTitle: 'Ranking detail',
    rankingDetailTabSingles: 'Singles',
    rankingDetailTabDoubles: 'Doubles',
    rankingDetailTabMixed: 'Mixed',
    rankingDetailTopTen: 'Top 10 Tournaments',
    rankingDetailOthersTournaments: 'Others Tournaments',
    rankingDetailUncounted: 'Not counting toward any ranking',
    rankingDetailExpiringNext: 'Will expire next ranking week',
    rankingDetailExpiringWithin4Weeks: 'Will expire within the next 4 ranking weeks',
    rankingDetailExpiresOn: 'Points drop out on',
    rankingDetailLoadFailed: "Couldn't load ranking detail.",
    rankingDetailRetry: 'Retry',
    rankingDetailEmpty: 'No ranking-eligible tournaments in the last 52 weeks.',
    viewFullProfile: 'View full profile',
    playerProfile: 'Player Profile',
    byDiscipline: 'By discipline',
    singles: 'Singles',
    doubles: 'Doubles',
    mixed: 'Mixed',
    tournamentHistory: 'Tournament history',
    recentForm: 'Recent form',
    matchCharacter: 'Match character',
    frequentOpponents: 'Frequent opponents',
    frequentPartners: 'Frequent partners',
    opponentsWin30d: '30 Days',
    opponentsWin90d: '90 Days',
    opponentsWin180d: '180 Days',
    opponentsWin1y: '1 Year',
    opponentsWinAll: 'All Time',
    opponentsEmptyWindow: 'No opponents in this period',
    courtTime: 'Court time',
    avgMatch: 'Avg match',
    longestMatch: 'Longest match',
    threeSetterRate: 'Three-setter rate',
    comebackWins: 'Comeback wins',
    walkoversReceived: 'Walkovers received',
    walkoversGiven: 'Walkovers given',
    champion: 'Champion',
    leaderboards: 'Leaderboards',
    leaderboardsSub: 'Career titles · wins · win % · court time',
    lbHeadline: 'Headline',
    lbDiscipline: 'Event',
    lbCharacter: '3 Gamers',
    lbActivity: 'Activity',
    lbRanking: 'Ranking',
    lbPoints: 'Points',
    lbWinners: 'Winners',
    lbWinnersHelp: 'Event champions of each tournament in the selected year, by event. A doubles or mixed title names both champions.',
    lbWinnersYear: 'Year',
    lbRankingAsOf: 'Published',
    lbRankingSource: 'View on tournamentsoftware.com',
    leaderboardsShowMore: 'Show more',
    leaderboardsShowLess: 'Show less',
    lbSearchPlaceholder: 'Search players…',
    lbSearchEmpty: 'No players found',
    currentRanking: 'Current Ranking',
    lbMostTitles: 'Most Titles',
    lbMostWins: 'Most Wins',
    lbHighestWinPct: 'Highest Win Rate',
    lbMostCourtTime: 'Most Court Time',
    lbHighestAvgCourtTime: 'Highest Avg Match Time',
    lbBestSingles: 'Most Singles Wins',
    lbBestDoubles: 'Most Doubles Wins',
    lbBestMixed: 'Most Mixed Wins',
    lbThreeSetterWins: '3rd Game Wins',
    lbComebackWins: 'Comeback Wins',
    lbDeciderRecord: '3rd Game Win Rate',
    lb3Gamers: '3 Gamers',
    lbMatchesLast90: 'Matches (last 90 days)',
    lbTournamentsEntered: 'Tournaments Entered',
    min20: 'min 20 matches',
    min20Timed: 'min 20 timed matches',
    min10: 'min 10 matches',
    min5: 'min 5 deciders',
    lbMostTitlesHelp: 'Number of events won (champion) across all included tournaments.',
    lbMostWinsHelp: 'Total matches won across all included tournaments.',
    lbHighestWinPctHelp: 'Share of matches won, among players with at least 20 matches played.',
    lbMostCourtTimeHelp: 'Total time spent on court, summed across all matches with a recorded duration.',
    lbHighestAvgCourtTimeHelp: 'Average match length on court, among players with at least 20 matches that have a recorded duration.',
    lbBestSinglesHelp: 'Matches won in singles events. Requires at least 10 singles matches.',
    lbBestDoublesHelp: 'Matches won in doubles events. Requires at least 10 doubles matches.',
    lbBestMixedHelp: 'Matches won in mixed-doubles events. Requires at least 10 mixed matches.',
    lbThreeSetterWinsHelp: 'Matches won that went the full three games.',
    lbComebackWinsHelp: 'Matches won after losing the first game.',
    lbDeciderRecordHelp: 'Win rate in matches that reached a deciding third game. Requires at least 5 deciders.',
    lb3GamersHelp: 'Share of matches that went the full three games, out of all matches played.',
    lbMatchesLast90Help: 'Matches played in the last 90 days.',
    lbTournamentsEnteredHelp: 'Number of distinct tournaments entered.',
    landingHeroTitle: 'Live Badminton Scoreboard & Brackets',
    landingHeroSub: 'Follow live scores, schedules, draws, and player stats for BAT and BWF Asia Jr. tournaments.',
    myMatches: 'My Matches',
    myMatchesEmpty: 'No upcoming matches are scheduled for the players you follow.',
    myMatchesIncomplete: 'Some schedules couldn’t be loaded. Check back shortly.',
    myMatchVersus: 'vs {opponent}',
    myMatchWithPartner: 'with {partner}',
    myMatchCourtTba: 'Court TBA',
    myMatchTimeTba: 'Time TBA',
    myMatchNotBefore: 'Not before {time}',
    landingActiveSection: 'Active & Upcoming Tournaments',
    landingRecentSection: 'Recent Tournaments',
    landingNoActive: 'No active tournaments right now. Browse recent events below or pick any tournament from the selector above.',
    landingBrowseOlder: 'Browse older tournaments',
    landingOpenLeaderboards: 'View Leaderboards',
    displaySettings: 'Display',
    themeLabel: 'Theme',
    textSizeLabel: 'Text size',
    languageLabel: 'Language',
    searchHelpLabel: 'Search syntax help',
    searchHelpTryExamples: 'Try an example:',
    newsTitle: 'Tournament News',
    newsOpen: 'Open',
    newsOk: 'Dismiss',
    newsMore: '+{n} more',
    homeBack: 'Home',
    shareView: 'Share',
    shareViewCopied: 'Copied!',
    categoryAll: 'All',
    disciplineFilter: 'Event type',
    bracketFitWidth: 'Fit',
    bracketPrevMatch: 'Previous match',
    bracketNextMatch: 'Next match',
    filterByClub: 'Filter schedule by club',
    filtersLabel: 'Filters',
    schTitle: 'Tournament schedule',
    schSource: 'From',
    schEmpty: 'The schedule isn’t available right now. Check back shortly.',
    schEvent: 'Event',
    schDate: 'Date',
    schLocation: 'Location',
    schLevel: 'Level',
    schDeadline: 'Apply by',
    schProspectus: 'Prospectus',
    schNoProspectus: 'No prospectus yet',
    schNoDeadline: 'No deadline shown',
    schPassed: 'Deadline Passed',
    schOpen: 'Open',
    schDayLeft: '1 day left',
    schLastDay: 'Last day',
    schDaysLeft: '{n} days left',
    schSearch: 'Search events by name',
    schClear: 'Clear search',
    schAllLevels: 'All levels',
    schNoLevel: 'No level yet',
    schNoMatch: 'No events match your search.',
    schView: 'Schedule view',
    schListView: 'List',
    schCalendarView: 'Calendar',
    schToday: 'Today',
    schPreviousMonth: 'Previous month',
    schNextMonth: 'Next month',
    schEmptyMonth: 'No events to show this month.',
    schMonthEvents: 'Events this month',
  },
  th: {
    appSubtitle: 'กรุณาตรวจสอบความถูกต้องจากเว็บไซต์ BAT/BWF อีกครั้ง',
    appLogoAlt: 'BatMatch — Unofficial Scoreboard',
    appLogoRefresh: 'รีเฟรชหน้านี้',
    teamScheduleSave: 'บันทึกตารางแข่งนี้เป็นรูปภาพ',
    teamScheduleShare: 'แชร์',
    teamScheduleDownload: 'ดาวน์โหลด',
    teamSchedulePlaysAgain: 'ถ้าผ่านมีแข่งต่อ',
    tournament: 'รายการแข่งขัน',
    officialPage: 'หน้าเว็บอย่างเป็นทางการ',
    draw: 'ตารางแข่ง',
    trackLabel: 'ค้นหา',
    searchPlaceholder: 'ชื่อนักกีฬา ทีม หรือประเภท',
    selectTournament: '— เลือกรายการแข่งขัน —',
    pastEvents: 'รายการเดือนที่ผ่านมา',
    online: 'ออนไลน์',
    textSize: 'ขนาดตัวอักษร: {size}',
    textSizeNormal: 'ปกติ',
    textSizeLarge: 'ใหญ่',
    textSizeLarger: 'ใหญ่มาก',
    onlineTooltip: 'จำนวนผู้ที่กำลังเปิดดู BATMatch อยู่ในขณะนี้',
    onlinePeak: 'สูงสุด {n}',
    onlinePeakTooltip: 'จำนวนผู้ที่เปิดดู BATMatch พร้อมกันสูงสุดของวันนี้',
    onlineUsers: 'วันนี้ {n}',
    onlineUsersTooltip: 'จำนวนเบราว์เซอร์ที่เปิดดู BATMatch ในวันนี้ (นับตั้งแต่เที่ยงคืน เวลาไทย)',
    showOlderEvents: 'แสดงรายการก่อนหน้า…',
    filteredBySearch: 'กรองตามคำค้นหา',
    showPast: 'แสดงรายการเก่า',
    hidePast: 'ซ่อนรายการเก่า',
    selectDraw: '— เลือกตารางแข่ง —',
    noDraws: 'ไม่มีตารางแข่ง',
    loading: 'กำลังโหลด…',
    loadingBracket: 'กำลังโหลดตารางแข่ง…',
    loadingMatches: 'กำลังโหลดตารางแข่ง…',
    loadingPlayer: 'กำลังโหลดข้อมูลนักกีฬา…',
    loadingH2H: 'กำลังโหลดข้อมูล Head-to-Head…',
    exportJpg: '↓ บันทึกรูปภาพ',
    overview: 'ภาพรวม',
    regulations: 'ระเบียบการแข่งขัน',
    tournamentInformation: 'ข้อมูลการแข่งขัน',
    seededEntries: 'การวางมือ',
    staleCacheBanner: 'เซิร์ฟเวอร์ BAT ล่ม — กำลังแสดงข้อมูลจากแคช ข้อมูลอาจไม่เป็นปัจจุบัน',
    staleCacheBannerSince: 'เซิร์ฟเวอร์ BAT ล่มตั้งแต่ {time} — กำลังแสดงข้อมูลจากแคช ข้อมูลอาจไม่เป็นปัจจุบัน',
    diskCacheBadge: 'จากแคช',
    diskCacheBadgeTooltip: 'ข้อมูลจากแคชดิสก์ (ข้อมูลในอดีตที่ไม่เปลี่ยนแปลง) หน้านี้ไม่ได้ดึงข้อมูลสดจาก BAT',
    bracket: 'สายแข่ง',
    matchSchedule: 'ตารางเวลา',
    backToMatch: 'กลับไปที่แมตช์',
    winner: 'ผู้ชนะ',
    notPlayed: 'ยังไม่แข่ง',
    trackedPlayer: 'นักกีฬาที่ติดตาม',
    viewingFrom: 'กำลังดูจาก',
    showAllRounds: '↩ แสดงทุกรอบ',
    startPrompt: 'เลือกรายการแข่งขันด้านบนเพื่อเริ่มต้น',
    selectDrawPrompt: 'เลือกตารางแข่งเพื่อดูสาย',
    noBracketPublished: 'ยังไม่มีการประกาศสายการแข่งขัน',
    noMatchesScheduled: 'ไม่มีการแข่งขันในวันนี้',
    chooseTournamentToSeeMatches: 'เลือกทัวร์นาเมนต์เพื่อดูการแข่งขัน',
    noSearchMatchesOnDate: 'ไม่พบการแข่งขันที่ตรงกับการค้นหาในวันที่ {date}',
    noUnfinishedMatchesOnDate: 'ไม่มีการแข่งขันที่ยังไม่จบในวันที่ {date}',
    noUnfinishedSearchMatchesOnDate: 'ไม่พบการแข่งขันที่ยังไม่จบและตรงกับการค้นหาในวันที่ {date}',
    nextScheduledMatch: 'แมตช์ถัดไปตามกำหนดการ',
    conditionalWinnerRound: 'หากชนะ จะเข้ารอบ: {round}',
    scheduleNotPublishedYet: 'ยังไม่ประกาศตารางการแข่งขัน',
    latestResult: 'ผลการแข่งขันล่าสุด',
    goToScheduleMatch: 'ไปที่แมตช์',
    checkingTournamentDates: 'กำลังตรวจสอบวันอื่น ๆ…',
    partialTournamentSchedule: 'ตรวจสอบกำหนดการบางวันไม่ได้',
    noNextMatchPublished: 'ยังไม่มีแมตช์ถัดไปในกำหนดการ',
    timeToBeConfirmed: 'รอยืนยันเวลา',
    opponentToBeConfirmed: 'รอยืนยันคู่แข่ง',
    eventsEntered: 'รายการที่ลงแข่ง',
    matchResults: 'ผลการแข่งขัน',
    matchHistory: 'ประวัติการพบกัน',
    yob: 'ปีเกิด',
    bye: 'บาย',
    walkover: 'ถอนตัว',
    resultPublishedAt: 'ผลการแข่งขันประกาศเมื่อ',
    onCourtSince: 'ลงสนามเมื่อ',
    retired: 'รีไทร์',
    matchResultRetired: 'รีไทร์',
    live: 'สด',
    nowPlaying: 'กำลังแข่ง',
    noPlayerMatches: 'ยังไม่มีข้อมูลการแข่งขัน',
    noH2HData: 'ไม่มีข้อมูลการเจอกัน',
    noH2HDiscipline: 'ไม่มีข้อมูลในประเภทนี้',
    filterAll: 'ทั้งหมด',
    filterSingles: 'เดี่ยว',
    filterDoubles: 'คู่',
    filterMixed: 'คู่ผสม',
    vs: 'พบ',
    vsMatch: 'พบ',
    tbdOr: 'หรือ',
    clearSearch: 'ล้างคำค้น',
    searchSuggestions: 'นักกีฬาและประเภทที่ตรงกับคำค้น',
    searchPlayerGroup: 'นักกีฬา',
    searchCountryGroup: 'ประเทศ',
    searchEventGroup: 'ประเภทการแข่งขัน',
    removeSelectedPlayer: 'ล้างนักกีฬาที่เลือก',
    matchDayToday: 'วันนี้',
    matchDayTomorrow: 'พรุ่งนี้',
    matchDayHasPlayer: 'นักกีฬาที่เลือกมีแมตช์',
    eventType: 'ประเภท',
    highlight: 'ไฮไลท์',
    excludeCompleted: 'ซ่อนคู่ที่จบแล้ว',
    sortByCourt: 'ตามคอร์ท',
    sortByMatchNum: 'ตามลำดับแมตช์',
    venue: 'สนามแข่ง',
    allVenues: 'ทุกสนามแข่ง',
    darkMode: 'โหมดมืด',
    lightMode: 'โหมดสว่าง',
    close: 'ปิด',
    pathToFinal: 'เส้นทางสู่รอบชิง',
    pathLikely: 'คาดว่าเจอ',
    pathOthers: '+อีก {n} ราย',
    pathOthersOne: '+อีก 1 ราย',
    pathPossible: 'คู่แข่งที่เป็นไปได้ {n} ราย',
    pathFirstMeeting: 'ยังไม่เคยเจอกัน',
    pathRecord: 'สถิติ {w}–{l}',
    pathRank: 'อันดับ {n}',
    pathSeed: 'มือวาง {n}',
    pathBye: 'บาย',
    pathWon: 'ชนะ',
    pathLost: 'แพ้',
    pathOut: 'แพ้ใน{round}',
    pathRunnerUp: 'รองแชมป์',
    pathChampion: 'แชมป์',
    pathRecordNote: 'สถิติการพบกันนับเฉพาะรายการที่ BATMatch เก็บข้อมูล',
    pathLoadFailed: 'ไม่สามารถโหลดเส้นทางของสายนี้ได้',
    h2hButton: 'H2H',
    langToggle: 'English',
    statsCareer: 'สถิติรวม · ในวงเล็บคือปีนี้',
    statsSingles: 'เดี่ยว',
    statsDoubles: 'คู่',
    statsMixed: 'คู่ผสม',
    statsYearSuffix: 'ปีนี้',
    liveMatches: 'แมตช์สด',
    jumpToNext: 'แมตช์ถัดไป ↓',
    courtBadge: 'สนาม {id}',
    courtsideNextMatch: 'แมตช์ถัดไป',
    selectedPlayerShortcut: 'ทางลัดของนักกีฬาที่เลือก',
    scrollToTop: 'ขึ้นบน ↑',
    playingOrderNext: 'ถัดไป',
    playingOrderAway: 'อีก {n} คู่',
    winRate: 'อัตราการชนะ',
    bracketRoundHint: 'กดที่รอบแข่งเพื่อกระชับตารางแข่ง',
    searchNotFound: 'ไม่พบข้อมูลที่ค้นหา นักกีฬาหรือทีมที่ค้นหาไม่มีการแข่งขันในวันนี้',
    filterMatchCount: '{n} แมตช์',
    filterWonCount: 'ชนะ {n}',
    filterLossCount: 'แพ้ {n}',
    filterUndecidedCount: 'ยังไม่แข่ง {n}',
    searchHelp: 'ชื่อนักกีฬา ทีม ประเภทแข่งขัน หรือรอบ (QF, SF, R16, F) สามารถใช้ & (and) หรือ | (or) ในการค้นหาเช่น kba & QF จะแสดงผลทีมเกษมศักดิ์ฯ ในรอบก่อนรองชนะเลิศเท่านั้น',
    pleaseSelectTournament: 'เลือกรายการแข่งขัน',
    customTab: 'กำหนดเอง',
    customTabCreate: 'สร้างชุดค้นหาส่วนตัว',
    customTabEdit: 'แก้ไขการค้นหา',
    customTabName: 'ชื่อหัวข้อ',
    customTabKeyword: 'คำค้นหา',
    customTabKeywordPlaceholder: 'ชื่อนักกีฬา ทีม หรือรายการแข่งขัน เช่น BD U15',
    customTabAddTooltip: 'เพิ่มแท็บกำหนดเอง',
    customTabSave: 'บันทึก',
    customTabCancel: 'ยกเลิก',
    customTabDelete: 'ลบ',
    customTabDeleteConfirm: 'ยืนยันการลบ',
    customTabEditTabs: 'แก้ไขแท็บ',
    customTabEditDone: 'เสร็จ',
    tournamentStats: 'สถิติการแข่งขัน',
    statsKpiEvents: 'ประเภท',
    statsKpiMatches: 'แมตช์ที่จบแล้ว',
    statsKpiPlayers: 'นักกีฬา',
    statsKpiMultiEvent: 'นักกีฬาที่ลงมากกว่า 1 ประเภท',
    statsKpiCourtTime: 'เวลาสนามรวม',
    statsKpiAvgMatch: 'เวลาแข่งเฉลี่ยต่อแมตช์',
    statsKpiThreeSetters: '3 เกม',
    statsKpiComebacks: 'พลิกกลับมาชนะเกม 3 / โอกาสชนะหลังเสียเกมแรก',
    statsSectionByNumbers: 'เจาะลึกสถิติการแข่งขัน',
    statsSectionMatchesPerDay: 'แมตช์ต่อวัน / เวลาสนาม',
    statsSectionEvents: 'ประเภท',
    statsSectionDrama: 'แมตช์น่าจดจำ',
    statsSectionTopPlayers: 'นักกีฬายอดเยี่ยม',
    statsSectionCourtUtilization: 'การใช้งานสนาม',
    statsSectionClubMedals: 'สโมสรยอดเยี่ยม (เรียงตามเหรียญรางวัล)',
    statsSectionCountryMedals: 'ประเทศยอดเยี่ยม (เรียงตามเหรียญรางวัล)',
    statsSectionClubRosters: 'สโมสร / ทีม',
    statsSectionCountryRosters: 'ประเทศ',
    statsSectionCountryMatrix: 'สถิติเจอกันระหว่างประเทศ',
    statsCountryMatrixHint: 'แต่ละช่อง: สถิติชนะ–แพ้ และ % ชนะ ของประเทศแถวเมื่อเจอกับประเทศคอลัมน์',
    statsCountryMatrixTotal: 'รวม',
    statsCountryMatrixOpenFull: 'เปิดแบบเต็มหน้า',
    statsCountryMatrixEmpty: 'ไม่มีข้อมูลการเจอกันระหว่างประเทศสำหรับทัวร์นาเมนต์นี้',
    statsCountryMatrixAgeLabel: 'รุ่นอายุ:',
    statsCountryMatrixAllAges: 'ทุกรุ่นอายุ',
    statsCountryMatrixGenderLabel: 'เพศ:',
    statsCountryMatrixAllGenders: 'ทั้งหมด',
    statsCountryMatrixMale: 'ชาย',
    statsCountryMatrixFemale: 'หญิง',
    statsCountryMatrixMixed: 'คู่ผสม',
    statsCountryMatrixEventLabel: 'ประเภท:',
    statsCountryMatrixAllEvents: 'ทั้งหมด',
    statsCountryMatrixSingles: 'เดี่ยว',
    statsCountryMatrixDoubles: 'คู่',
    statsShowAll: 'แสดงทั้งหมด',
    statsMedalsPerEvent: 'นับเหรียญ (คู่ = 1)',
    statsSectionEventBreakdown: 'สรุปผลแต่ละรอบ',
    statsEventBreakdownAll: 'ทุกประเภท',
    statsEventBreakdownFilter: 'ประเภท',
    statsEventBreakdownTotal: 'รวม',
    statsEventBreakdownChampion: 'แชมป์',
    statsShowLess: 'แสดงน้อยลง',
    statsColCountry: 'ประเทศ',
    statsColPlayers: 'จำนวนนักกีฬา',
    statsColActive: 'ยังแข่งอยู่',
    statsColMedaled: 'ติดรางวัล',
    statsCountryNoEvents: 'ไม่มีข้อมูลประเภท',
    rosterFilterPlaceholder: 'ค้นหาชื่อหรือประเภท',
    rosterNoMatches: 'ไม่พบรายชื่อ',
    rosterFilterActive: 'ยังแข่งอยู่',
    rosterFilterEnded: 'จบแล้ว',
    rosterFilterMedaled: 'ติดรางวัล',
    ppBack: 'ย้อนกลับ',
    ppAgeYears: 'อายุ {n} ปี',
    ppStatTournaments: 'รายการ',
    ppMatchesWord: 'แมตช์',
    ppRankMostTitles: 'แชมป์มากสุด',
    ppRankMostWins: 'ชนะมากสุด',
    ppRankHighestWinPct: 'อัตราชนะสูงสุด',
    ppRankMostCourtTime: 'เวลาในสนามมากสุด',
    ppRankComebackWins: 'ชนะพลิกกลับมากสุด',
    ppRankThreeSetterWins: 'ชนะ 3 เกมมากสุด',
    ppBatRecord: 'สถิติ BAT',
    ppCareerThisYear: 'ตลอดอาชีพ (ปีนี้)',
    ppTotal: 'รวม',
    ppSingles: 'เดี่ยว',
    ppDoubles: 'คู่',
    ppMixed: 'คู่ผสม',
    ppRankingBwf: 'อันดับ BWF Badminton Asia',
    ppRankingCurrent: 'อันดับปัจจุบัน',
    ppAsOf: 'ณ วันที่',
    ppTnAbbr: 'รายการ',
    ppPts: 'คะแนน',
    ppKpiWins: 'ชนะ',
    ppKpiLosses: 'แพ้',
    ppKpiWinRate: 'อัตราชนะ',
    ppKpiTitles: 'แชมป์',
    ppByEventType: 'แยกตามประเภท',
    ppWinRateSuffix: 'อัตราชนะ',
    ppTitleWord: 'แชมป์',
    ppTitlesWord: 'แชมป์',
    ppTournamentHistory: 'ประวัติการแข่ง',
    ppTipSuperseded: 'ถูกแทนที่ — ผลที่คะแนนสูงกว่าในประเภทนี้จะถูกนับสำหรับอันดับ',
    ppTipGuaranteed: 'ขั้นต่ำที่การันตี — ยังแข่งอยู่ในประเภทนี้',
    ppTipProjected: 'คะแนนอันดับโดยประมาณ (จากระดับรายการ)',
    ppDef: 'ชนะ',
    ppLostTo: 'แพ้',
    ppWith: 'คู่กับ',
    ppRecentForm: 'ฟอร์มล่าสุด',
    ppMatchCharacter: 'ลักษณะการเล่น',
    ppCourtTime: 'เวลาในสนาม',
    ppAvg: 'เฉลี่ย',
    ppLongest: 'นานสุด',
    ppThreeSetterRate: 'อัตราแมตช์ 3 เกม',
    ppOf: 'จาก',
    ppComebackWinsLabel: 'ชนะพลิกกลับ',
    ppComebackSub: 'ชนะ {n} จาก {m} หลังเสียเกมแรก',
    ppThreeSetterWinsLabel: 'ชนะแมตช์ 3 เกม',
    ppThreeSetterSub: 'จาก {n} แมตช์ 3 เกมที่เล่น',
    ppMeetings: 'ครั้งที่เจอ',
    ppLast: 'ล่าสุด:',
    ppFrequentPartners: 'คู่ที่เล่นด้วยบ่อย (ประเภทคู่)',
    statsSectionMultiGold: 'นักกีฬาที่ได้เหรียญทองมากกว่า 1 เหรียญ',
    statsSectionIntegrity: 'สถิติอื่น ๆ',
    statsMarathonBadge: 'แมตช์มาราธอน',
    statsHighestSetBadge: 'เกมคะแนนสูงสุด',
    statsHighestScoringBadge: 'แมตช์คะแนนรวมสูงสุด',
    statsComebacksBadge: 'พลิกกลับมาชนะเกม 3',
    statsMostCourtTimeBadge: 'ใช้สนามมากที่สุด',
    statsCol3Set: '3 เกม',
    statsColAvg: 'เฉลี่ย',
    statsColMatches: 'แมตช์',
    statsColWinner: 'ผู้ชนะ',
    statsColPlayer: 'นักกีฬา',
    statsColClub: 'สโมสร',
    statsColEvents: 'ประเภท',
    statsColWL: 'ชนะ–แพ้',
    statsEmptyState: 'ยังไม่เริ่มการแข่งขัน',
    statsLoadFailed: 'ไม่สามารถโหลดสถิติได้ กรุณาลองใหม่',
    statsSectionDefendingChampions: 'แชมป์เก่า',
    statsSectionSchedulePreview: 'วันเปิด',
    statsKpiDraws: 'สายแข่งขัน',
    statsColTopSeed: 'มือวางอันดับ 1',
    statsScheduleOpensAt: 'เริ่ม',
    statsScheduleMatchesAcrossCourts: 'แมตช์ ในหลายสนาม',
    statsPreMatchFooter: 'ยังไม่มีแมตช์จบ — สถิติจะปรากฏหลังแมตช์แรกเริ่ม',
    alertsTitle: 'การแจ้งเตือน',
    alertsNewTournaments: 'ทัวร์นาเมนต์ใหม่',
    alertsNewSchedule: 'ประกาศเวลาแข่งใหม่',
    alertsNewRanking: 'อันดับใหม่',
    alertsRankingTitle: 'ประกาศอันดับฉบับใหม่',
    alertsBellAria: 'การแจ้งเตือน',
    followPlayer: 'ติดตาม',
    followLocalNote: 'โหมดทดสอบ บันทึกการติดตามไว้ในเบราว์เซอร์นี้และปิดการแจ้งเตือน',
    followingPlayer: 'กำลังติดตาม',
    followingViaClub: 'กำลังติดตาม (สโมสร)',
    followViaClubNote: 'คุณติดตามนักกีฬาคนนี้ผ่านสโมสร หากต้องการเลิก ให้เลิกติดตามสโมสรที่ปุ่มกระดิ่งด้านบน',
    followBlocked: 'เว็บไซต์นี้ถูกปิดการแจ้งเตือน กรุณาอนุญาตในการตั้งค่าเว็บไซต์ของเบราว์เซอร์ แล้วแตะติดตามอีกครั้ง',
    followNeedsInstall: 'บน iPhone ต้องเพิ่ม BATMatch ไว้ที่หน้าจอโฮมก่อน: แตะแชร์ แล้วเลือก "เพิ่มไปยังหน้าจอโฮม" จากนั้นเปิดจากไอคอนนั้น',
    followInAppBrowser: 'การแจ้งเตือนใช้ไม่ได้ในเบราว์เซอร์ของแอปนี้ กรุณาเปิด BATMatch ใน Chrome หรือ Safari',
    followCopyLink: 'คัดลอกลิงก์',
    followLinkCopied: 'คัดลอกลิงก์แล้ว',
    followTierFull: 'แจ้งเตือนทั้งหมด',
    followTierResult: 'เฉพาะผลการแข่งขัน',
    followLimit: 'ติดตามครบจำนวนที่อุปกรณ์นี้รองรับแล้ว กรุณาเลิกติดตามบางรายการก่อน',
    followError: 'ติดตามไม่สำเร็จ กรุณาลองใหม่อีกครั้ง',
    followClub: 'ติดตามสโมสร',
    followingClub: 'กำลังติดตามสโมสร',
    followClubWarning: 'ทุกแมตช์ของนักกีฬาสโมสรนี้จะมีการแจ้งเตือน ซึ่งอาจมีจำนวนมากในหนึ่งวัน',
    siteNewsTitle: 'ทัวร์นาเมนต์ สาย และตารางใหม่',
    siteNewsNote: 'รับแจ้งเตือนเมื่อมีทัวร์นาเมนต์ใหม่ เมื่อสายการแข่งขันออก และเมื่อตารางแข่งเผยแพร่',
    followingTitle: 'กำลังติดตาม',
    followingEmpty: 'ติดตามนักกีฬา เพื่อรับแจ้งเตือนเมื่อใกล้ถึงคิวแข่งและผลการแข่งขัน หรือติดตามสโมสร เพื่อรับผลการแข่งขันของนักกีฬาในสโมสร',
    unfollow: 'เลิกติดตาม',
    rankingDetailTitle: 'รายละเอียดอันดับ',
    rankingDetailTabSingles: 'เดี่ยว',
    rankingDetailTabDoubles: 'คู่',
    rankingDetailTabMixed: 'คู่ผสม',
    rankingDetailTopTen: 'ทัวร์นาเมนต์ 10 อันดับแรก',
    rankingDetailOthersTournaments: 'ทัวร์นาเมนต์อื่นๆ',
    rankingDetailUncounted: 'ไม่นับคะแนนในอันดับใด',
    rankingDetailExpiringNext: 'แต้มจะถูกตัดออกในการประกาศอันดับครั้งถัดไป',
    rankingDetailExpiringWithin4Weeks: 'แต้มจะถูกตัดออกภายใน 4 สัปดาห์ข้างหน้า',
    rankingDetailExpiresOn: 'แต้มจะถูกตัดออกวันที่',
    rankingDetailLoadFailed: 'โหลดรายละเอียดอันดับไม่สำเร็จ',
    rankingDetailRetry: 'ลองอีกครั้ง',
    rankingDetailEmpty: 'ไม่มีรายการที่นับสะสมในรอบ 52 สัปดาห์ล่าสุด',
    viewFullProfile: 'ดูโปรไฟล์เต็ม',
    playerProfile: 'โปรไฟล์ผู้เล่น',
    byDiscipline: 'แยกตามประเภท',
    singles: 'เดี่ยว',
    doubles: 'คู่',
    mixed: 'คู่ผสม',
    tournamentHistory: 'ประวัติการแข่ง',
    recentForm: 'ฟอร์มล่าสุด',
    matchCharacter: 'ลักษณะการแข่ง',
    frequentOpponents: 'คู่ต่อสู้ที่พบบ่อย',
    frequentPartners: 'คู่ที่เล่นด้วยกันบ่อย',
    opponentsWin30d: '30 วัน',
    opponentsWin90d: '90 วัน',
    opponentsWin180d: '180 วัน',
    opponentsWin1y: '1 ปี',
    opponentsWinAll: 'ทั้งหมด',
    opponentsEmptyWindow: 'ไม่มีคู่ต่อสู้ในช่วงเวลานี้',
    courtTime: 'เวลาในสนาม',
    avgMatch: 'แมตช์เฉลี่ย',
    longestMatch: 'แมตช์ยาวที่สุด',
    threeSetterRate: 'อัตราเกมสามเซต',
    comebackWins: 'ชนะแบบพลิกกลับมา',
    walkoversReceived: 'คู่แข่งถอนตัว',
    walkoversGiven: 'ถอนตัว',
    champion: 'แชมป์',
    leaderboards: 'ตารางอันดับ',
    leaderboardsSub: 'แชมป์ · ชนะ · เปอร์เซ็นต์ชนะ · เวลาในสนาม',
    lbHeadline: 'หลัก',
    lbDiscipline: 'ประเภท',
    lbCharacter: '3 เกม',
    lbActivity: 'กิจกรรม',
    lbRanking: 'อันดับ',
    lbPoints: 'ตารางคะแนน',
    lbWinners: 'แชมป์',
    lbWinnersHelp: 'แชมป์แต่ละรายการในปีที่เลือก แยกตามประเภท รายการคู่และคู่ผสมจะแสดงชื่อแชมป์ทั้งสองคน',
    lbWinnersYear: 'ปี',
    lbRankingAsOf: 'แรงค์กิ้งของวันที่',
    lbRankingSource: 'ดูบน tournamentsoftware.com',
    leaderboardsShowMore: 'ดูเพิ่มเติม',
    leaderboardsShowLess: 'ย่อ',
    lbSearchPlaceholder: 'ค้นหานักกีฬา…',
    lbSearchEmpty: 'ไม่พบนักกีฬา',
    currentRanking: 'อันดับปัจจุบัน',
    lbMostTitles: 'แชมป์มากที่สุด',
    lbMostWins: 'ชนะมากที่สุด',
    lbHighestWinPct: 'อัตราชนะสูงสุด',
    lbMostCourtTime: 'เวลาในสนามมากที่สุด',
    lbHighestAvgCourtTime: 'เวลาเฉลี่ยต่อแมตช์สูงสุด',
    lbBestSingles: 'ชนะเดี่ยวมากที่สุด',
    lbBestDoubles: 'ชนะคู่มากที่สุด',
    lbBestMixed: 'ชนะคู่ผสมมากที่สุด',
    lbThreeSetterWins: 'ชนะเกมที่ 3',
    lbComebackWins: 'พลิกกลับมาชนะหลังเสียเกมแรก',
    lbDeciderRecord: 'อัตราชนะเกมที่ 3',
    lb3Gamers: 'นักกีฬา 3 เกม',
    lbMatchesLast90: 'แมตช์ (90 วันล่าสุด)',
    lbTournamentsEntered: 'จำนวนทัวร์นาเมนต์',
    min20: 'อย่างน้อย 20 แมตช์',
    min20Timed: 'อย่างน้อย 20 แมตช์ที่บันทึกเวลา',
    min10: 'อย่างน้อย 10 แมตช์',
    min5: 'อย่างน้อย 5 เซตตัดสิน',
    lbMostTitlesHelp: 'จำนวนรายการที่ชนะเลิศ (เป็นแชมป์) รวมจากทุกทัวร์นาเมนต์ที่นับรวม',
    lbMostWinsHelp: 'จำนวนแมตช์ที่ชนะทั้งหมด รวมจากทุกทัวร์นาเมนต์ที่นับรวม',
    lbHighestWinPctHelp: 'เปอร์เซ็นต์การชนะ เฉพาะผู้เล่นที่ลงแข่งอย่างน้อย 20 แมตช์',
    lbMostCourtTimeHelp: 'เวลารวมที่อยู่ในสนาม นับจากทุกแมตช์ที่มีการบันทึกเวลา',
    lbHighestAvgCourtTimeHelp: 'เวลาเฉลี่ยต่อแมตช์ในสนาม เฉพาะผู้เล่นที่มีอย่างน้อย 20 แมตช์ที่บันทึกเวลา',
    lbBestSinglesHelp: 'จำนวนแมตช์ที่ชนะในประเภทเดี่ยว ต้องลงเดี่ยวอย่างน้อย 10 แมตช์',
    lbBestDoublesHelp: 'จำนวนแมตช์ที่ชนะในประเภทคู่ ต้องลงคู่อย่างน้อย 10 แมตช์',
    lbBestMixedHelp: 'จำนวนแมตช์ที่ชนะในประเภทคู่ผสม ต้องลงคู่ผสมอย่างน้อย 10 แมตช์',
    lbThreeSetterWinsHelp: 'จำนวนแมตช์ที่ชนะโดยเล่นครบสามเกม',
    lbComebackWinsHelp: 'จำนวนแมตช์ที่ชนะหลังจากแพ้เกมแรก',
    lbDeciderRecordHelp: 'อัตราการชนะในแมตช์ที่ต้องตัดสินด้วยเกมที่สาม ต้องมีเกมตัดสินอย่างน้อย 5 ครั้ง',
    lb3GamersHelp: 'สัดส่วนแมตช์ที่เล่นครบ 3 เกม เทียบกับแมตช์ทั้งหมดที่ลงแข่ง',
    lbMatchesLast90Help: 'จำนวนแมตช์ที่ลงแข่งใน 90 วันที่ผ่านมา',
    lbTournamentsEnteredHelp: 'จำนวนทัวร์นาเมนต์ที่เข้าร่วม (ไม่ซ้ำ)',
    landingHeroTitle: 'สกอร์บอร์ดและสายการแข่งขันแบดมินตัน',
    landingHeroSub: 'ติดตามผลสด ตารางแข่ง สายการแข่งขัน และสถิตินักกีฬา รายการ BAT และ BWF Asia Jr.',
    myMatches: 'แมตช์ของฉัน',
    myMatchesEmpty: 'ยังไม่มีตารางแข่งนัดถัดไปของนักกีฬาที่คุณติดตาม',
    myMatchesIncomplete: 'โหลดตารางแข่งบางรายการไม่ได้ โปรดลองใหม่อีกครั้ง',
    myMatchVersus: 'พบ {opponent}',
    myMatchWithPartner: 'คู่กับ {partner}',
    myMatchCourtTba: 'ยังไม่ระบุสนาม',
    myMatchTimeTba: 'ยังไม่ระบุเวลา',
    myMatchNotBefore: 'ไม่ก่อน {time}',
    landingActiveSection: 'รายการที่กำลังแข่งและเร็วๆ นี้',
    landingRecentSection: 'รายการล่าสุดที่ผ่านมา',
    landingNoActive: 'ยังไม่มีรายการแข่งขันในขณะนี้ เลือกดูรายการล่าสุดด้านล่างหรือจากเมนูด้านบน',
    landingBrowseOlder: 'ดูรายการเก่ากว่านี้',
    landingOpenLeaderboards: 'ดูตารางอันดับ',
    displaySettings: 'การแสดงผล',
    themeLabel: 'ธีม',
    textSizeLabel: 'ขนาดตัวอักษร',
    languageLabel: 'ภาษา',
    searchHelpLabel: 'วิธีค้นหา',
    searchHelpTryExamples: 'ลองตัวอย่าง:',
    newsTitle: 'ข่าวการแข่งขัน',
    newsOpen: 'เปิดดู',
    newsOk: 'ตกลง',
    newsMore: '+อีก {n}',
    homeBack: 'หน้าแรก',
    shareView: 'แชร์ลิงก์',
    shareViewCopied: 'คัดลอกแล้ว!',
    categoryAll: 'ทั้งหมด',
    disciplineFilter: 'ประเภทการแข่งขัน',
    bracketFitWidth: 'พอดีจอ',
    bracketPrevMatch: 'คู่ก่อนหน้า',
    bracketNextMatch: 'คู่ถัดไป',
    filterByClub: 'กรองตารางตามสโมสร',
    filtersLabel: 'ตัวกรอง',
    schTitle: 'ปฏิทินการแข่งขัน',
    schSource: 'ข้อมูลจาก',
    schEmpty: 'ยังไม่มีข้อมูลปฏิทินในขณะนี้ กรุณาลองใหม่ภายหลัง',
    schEvent: 'รายการ',
    schDate: 'วันแข่งขัน',
    schLocation: 'สถานที่',
    schLevel: 'ระดับ',
    schDeadline: 'รับสมัครถึง',
    schProspectus: 'ระเบียบการแข่งขัน',
    schNoProspectus: 'ยังไม่มีระเบียบการแข่งขัน',
    schNoDeadline: 'ไม่ระบุวันปิดรับสมัคร',
    schPassed: 'ปิดรับสมัครแล้ว',
    schOpen: 'เปิดรับสมัคร',
    schDayLeft: 'เหลือ 1 วัน',
    schLastDay: 'วันสุดท้าย',
    schDaysLeft: 'เหลือ {n} วัน',
    schSearch: 'ค้นหาชื่อรายการ',
    schClear: 'ล้างคำค้นหา',
    schAllLevels: 'ทุกระดับ',
    schNoLevel: 'ยังไม่ระบุระดับ',
    schNoMatch: 'ไม่พบรายการที่ตรงกับการค้นหา',
    schView: 'รูปแบบการแสดงตารางแข่งขัน',
    schListView: 'รายการ',
    schCalendarView: 'ปฏิทิน',
    schToday: 'วันนี้',
    schPreviousMonth: 'เดือนก่อนหน้า',
    schNextMonth: 'เดือนถัดไป',
    schEmptyMonth: 'ไม่มีรายการแข่งขันที่จะแสดงในเดือนนี้',
    schMonthEvents: 'รายการแข่งขันเดือนนี้',
  },
}

export function translate(key: TKey, lang: Lang): string {
  return dict[lang][key] ?? dict.en[key] ?? key
}
