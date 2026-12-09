/**
 * @jest-environment jsdom
 */
import { renderHook, act } from '@testing-library/react'
import { useLiveScore, HELD_FINAL_TTL_MS } from '@/lib/useLiveScore'
import type { CourtLive } from '@/lib/live-score'
import { track } from '@/lib/analytics'

jest.mock('../lib/analytics', () => ({ track: jest.fn() }))
const trackMock = track as unknown as jest.Mock

type ClientMock = {
  connect: jest.Mock
  disconnect: jest.Mock
  on: jest.Mock
  emit: (ev: 'scoreboard' | 'state', arg: unknown) => void
}

jest.mock('../lib/live-score', () => {
  const actual = jest.requireActual('../lib/live-score')
  const listeners: Record<string, Array<(a: unknown) => void>> = {}
  const client = {
    connect: jest.fn(),
    disconnect: jest.fn(),
    on: jest.fn((ev: string, cb: (a: unknown) => void) => {
      ;(listeners[ev] ||= []).push(cb)
    }),
    emit: (ev: string, arg: unknown) => (listeners[ev] || []).forEach((cb) => cb(arg)),
    _reset: () => {
      for (const k of Object.keys(listeners)) delete listeners[k]
    },
  }
  return {
    ...actual,
    LiveScoreClient: jest.fn(() => client),
    __client: client,
  }
})

import * as liveMod from '@/lib/live-score'
const mocked = liveMod as unknown as { __client: ClientMock & { _reset: () => void } }

describe('useLiveScore', () => {
  beforeEach(() => {
    mocked.__client.connect.mockClear()
    mocked.__client.disconnect.mockClear()
    mocked.__client.on.mockClear()
    mocked.__client._reset()
    trackMock.mockClear()
    localStorage.clear()
  })

  it('does not connect when tournamentId is null', () => {
    renderHook(({ id, gate }) => useLiveScore(id, gate),
      { initialProps: { id: null as string | null, gate: true } })
    expect(mocked.__client.connect).not.toHaveBeenCalled()
  })

  it('does not connect when gate is closed', () => {
    renderHook(({ id, gate }) => useLiveScore(id, gate),
      { initialProps: { id: 'T1' as string | null, gate: false } })
    expect(mocked.__client.connect).not.toHaveBeenCalled()
  })

  it('connects when both id and gate are truthy', () => {
    renderHook(({ id, gate }) => useLiveScore(id, gate),
      { initialProps: { id: 'T1' as string | null, gate: true } })
    expect(mocked.__client.connect).toHaveBeenCalledWith('T1', 'id')
  })

  it('disconnects when gate flips closed', () => {
    const { rerender } = renderHook(
      ({ id, gate }) => useLiveScore(id, gate),
      { initialProps: { id: 'T1' as string | null, gate: true } },
    )
    rerender({ id: 'T1', gate: false })
    expect(mocked.__client.disconnect).toHaveBeenCalled()
  })

  it('updates map when scoreboard event fires', () => {
    const { result } = renderHook(({ id, gate }) => useLiveScore(id, gate),
      { initialProps: { id: 'T1' as string | null, gate: true } })
    const sample: CourtLive = {
      courtKey: 'court1', courtName: 'Court 1', matchId: 5, event: 'WS', playerIds: ['10'],
      setScores: [], current: null, serving: 0, winner: 0,
      team1Points: 0, team2Points: 0, durationSec: 0,
    }
    act(() => { mocked.__client.emit('scoreboard', [sample]) })
    expect(result.current.courts.get('court1')).toEqual(sample)
  })

  it('replaces the map wholesale on each scoreboard push', () => {
    const { result } = renderHook(({ id, gate }) => useLiveScore(id, gate),
      { initialProps: { id: 'T1' as string | null, gate: true } })
    const a: CourtLive = { courtKey: 'court1', courtName: 'Court 1', matchId: 1, event: 'WS', playerIds: [], setScores: [], current: null, serving: 0, winner: 0, team1Points: 0, team2Points: 0, durationSec: 0 }
    const b: CourtLive = { ...a, courtKey: 'court2', courtName: 'Court 2', matchId: 2 }
    act(() => { mocked.__client.emit('scoreboard', [a]) })
    act(() => { mocked.__client.emit('scoreboard', [b]) })
    expect(result.current.courts.has('court1')).toBe(false)
    expect(result.current.courts.has('court2')).toBe(true)
  })

  it('disconnects after 60s of hidden visibility and reconnects on visible', () => {
    jest.useFakeTimers()
    renderHook(({ id, gate }) => useLiveScore(id, gate),
      { initialProps: { id: 'T1' as string | null, gate: true } })
    expect(mocked.__client.connect).toHaveBeenCalledTimes(1)
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    jest.advanceTimersByTime(61000)
    expect(mocked.__client.disconnect).toHaveBeenCalled()
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(mocked.__client.connect).toHaveBeenCalledTimes(2)
    jest.useRealTimers()
  })

  it('emits signalr_state_changed on every transition with prev/next states', () => {
    renderHook(({ id, gate }) => useLiveScore(id, gate),
      { initialProps: { id: 'T1' as string | null, gate: true } })
    act(() => { mocked.__client.emit('state', 'negotiating') })
    act(() => { mocked.__client.emit('state', 'subscribed') })
    act(() => { mocked.__client.emit('state', 'active') })
    const calls = trackMock.mock.calls.filter((c) => c[0] === 'signalr_state_changed')
    expect(calls).toHaveLength(3)
    expect(calls[0][1]).toEqual({ tournament_id: 'T1', from: 'init', to: 'negotiating' })
    expect(calls[1][1]).toEqual({ tournament_id: 'T1', from: 'negotiating', to: 'subscribed' })
    expect(calls[2][1]).toEqual({ tournament_id: 'T1', from: 'subscribed', to: 'active' })
  })

  it('emits live_view_active when transitioning into active, but only once per active streak', () => {
    renderHook(({ id, gate }) => useLiveScore(id, gate),
      { initialProps: { id: 'T1' as string | null, gate: true } })
    act(() => { mocked.__client.emit('state', 'subscribed') })
    act(() => { mocked.__client.emit('state', 'active') })
    act(() => { mocked.__client.emit('state', 'active') }) // duplicate ignored
    act(() => { mocked.__client.emit('state', 'reconnecting') })
    act(() => { mocked.__client.emit('state', 'active') }) // re-fires after gap
    const liveActiveCalls = trackMock.mock.calls.filter((c) => c[0] === 'live_view_active')
    expect(liveActiveCalls).toHaveLength(2)
    expect(liveActiveCalls[0][1]).toEqual({ tournament_id: 'T1' })
  })

  it('force-reconnects on foreground after a brief hide (under 60s)', () => {
    jest.useFakeTimers()
    renderHook(({ id, gate }) => useLiveScore(id, gate),
      { initialProps: { id: 'T1' as string | null, gate: true } })
    expect(mocked.__client.connect).toHaveBeenCalledTimes(1)
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    jest.advanceTimersByTime(5000) // mobile OS would suspend the WS here
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(mocked.__client.disconnect).toHaveBeenCalled()
    expect(mocked.__client.connect).toHaveBeenCalledTimes(2)
    jest.useRealTimers()
  })

  // A BWF court is recycled to the next match ~30-50 s after the result lands,
  // so without holding it the final score vanishes while the schedule is still
  // up to 5 min stale. Spec §3.
  describe('held finals', () => {
    const court = (over: Partial<CourtLive> = {}): CourtLive => ({
      courtKey: '0gai4', courtName: '0G.AI 4', matchId: 1124, event: 'GD U15',
      playerIds: ['41563', '37023', '10292', '36381'],
      setScores: [{ t1: 4, t2: 21, winner: 2 }, { t1: 5, t2: 10, winner: 0 }],
      current: null, serving: 0, winner: 0,
      team1Points: 0, team2Points: 0, durationSec: 8,
      ...over,
    })
    const finished = () => court({
      winner: 2,
      setScores: [{ t1: 4, t2: 21, winner: 2 }, { t1: 6, t2: 21, winner: 2 }],
    })
    /** The court after reassignment: new match, scores wiped. */
    const recycled = () => court({ matchId: 214, winner: 0, setScores: [] })

    const mountHold = (holdFinals: boolean) => renderHook(
      ({ id, gate }) => useLiveScore(id, gate, { idField: 'memid', holdFinals }),
      { initialProps: { id: 'T1' as string | null, gate: true } },
    )

    it('is off by default, so BAT never holds anything', () => {
      const { result } = renderHook(({ id, gate }) => useLiveScore(id, gate),
        { initialProps: { id: 'T1' as string | null, gate: true } })
      act(() => { mocked.__client.emit('scoreboard', [finished()]) })
      expect(result.current.finals.size).toBe(0)
    })

    it('holds nothing while the match is still in play', () => {
      const { result } = mountHold(true)
      act(() => { mocked.__client.emit('scoreboard', [court()]) })
      expect(result.current.finals.size).toBe(0)
    })

    it('keeps the final scoreline after the court is recycled', () => {
      const { result } = mountHold(true)
      act(() => { mocked.__client.emit('scoreboard', [finished()]) })
      act(() => { mocked.__client.emit('scoreboard', [recycled()]) })

      // The live map has moved on to the next match...
      expect(result.current.courts.get('0gai4')!.matchId).toBe(214)
      // ...but the finished one is still available, flagged as held.
      const held = result.current.finals.get(1124)
      expect(held).toBeDefined()
      expect(held!.winner).toBe(2)
      expect(held!.heldFinal).toBe(true)
      expect(held!.setScores).toEqual([
        { t1: 4, t2: 21, winner: 2 },
        { t1: 6, t2: 21, winner: 2 },
      ])
    })

    it('never marks a live court as held', () => {
      const { result } = mountHold(true)
      act(() => { mocked.__client.emit('scoreboard', [court()]) })
      expect(result.current.courts.get('0gai4')!.heldFinal).toBeUndefined()
    })

    it('expires a held final after the TTL', () => {
      jest.useFakeTimers()
      const { result } = mountHold(true)
      act(() => { mocked.__client.emit('scoreboard', [finished()]) })
      act(() => { mocked.__client.emit('scoreboard', [recycled()]) })
      expect(result.current.finals.has(1124)).toBe(true)

      jest.advanceTimersByTime(HELD_FINAL_TTL_MS + 1000)
      // Eviction happens on the next push, which is also when a real client
      // would next hear from the feed.
      act(() => { mocked.__client.emit('scoreboard', [recycled()]) })
      expect(result.current.finals.has(1124)).toBe(false)
      jest.useRealTimers()
    })

    it('does not restart the TTL clock on repeated pushes of the same final', () => {
      jest.useFakeTimers()
      const { result } = mountHold(true)
      act(() => { mocked.__client.emit('scoreboard', [finished()]) })
      // The feed repeats the finished court for ~30-50 s before reassigning.
      jest.advanceTimersByTime(4 * 60_000)
      act(() => { mocked.__client.emit('scoreboard', [finished()]) })
      jest.advanceTimersByTime(3 * 60_000)
      act(() => { mocked.__client.emit('scoreboard', [recycled()]) })
      // 7 min since first completion: expired, even though a push arrived at 4 min.
      expect(result.current.finals.has(1124)).toBe(false)
      jest.useRealTimers()
    })

    it('drops a held final if the same match turns up live again', () => {
      const { result } = mountHold(true)
      act(() => { mocked.__client.emit('scoreboard', [finished()]) })
      expect(result.current.finals.has(1124)).toBe(true)
      act(() => { mocked.__client.emit('scoreboard', [court()]) }) // matchId 1124, winner 0
      expect(result.current.finals.has(1124)).toBe(false)
    })

    it('clears held finals when the gate closes', () => {
      const { result, rerender } = renderHook(
        ({ id, gate }) => useLiveScore(id, gate, { idField: 'memid', holdFinals: true }),
        { initialProps: { id: 'T1' as string | null, gate: true } },
      )
      act(() => { mocked.__client.emit('scoreboard', [finished()]) })
      expect(result.current.finals.size).toBe(1)
      rerender({ id: 'T1', gate: false })
      expect(result.current.finals.size).toBe(0)
      expect(result.current.courts.size).toBe(0)
    })

    it('passes the memid id space through to the client', () => {
      mountHold(true)
      expect(mocked.__client.connect).toHaveBeenCalledWith('T1', 'memid')
    })
  })

  describe('a tournament with no live scoring', () => {
    const mount = (id: string) => renderHook(({ id, gate }) => useLiveScore(id, gate),
      { initialProps: { id: id as string | null, gate: true } })
    const comeBackToTab = () => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    /** Joined the scoreboard, and no court ever arrived. */
    const comesUpEmpty = () => {
      act(() => { mocked.__client.emit('state', 'negotiating') })
      act(() => { mocked.__client.emit('state', 'subscribed') })
      act(() => { mocked.__client.emit('state', 'disabled') })
    }

    afterEach(() => jest.useRealTimers())

    it('is not tried again when the reader comes back to the tab', () => {
      mount('T1')
      comesUpEmpty()
      comeBackToTab()
      expect(mocked.__client.connect).toHaveBeenCalledTimes(1)
    })

    it('is not tried again on the next page load, in either letter case', () => {
      mount('T1').unmount()
      mount('T1')
      comesUpEmpty()
      mocked.__client.connect.mockClear()
      mocked.__client._reset()
      mount('t1')
      expect(mocked.__client.connect).not.toHaveBeenCalled()
    })

    it('does not stop another tournament from connecting', () => {
      mount('T1')
      comesUpEmpty()
      mocked.__client.connect.mockClear()
      mount('T2')
      expect(mocked.__client.connect).toHaveBeenCalledWith('T2', 'id')
    })

    it('is tried again after half an hour, in case scoring has been switched on', () => {
      jest.useFakeTimers()
      mount('T1')
      comesUpEmpty()
      jest.advanceTimersByTime(29 * 60_000)
      comeBackToTab()
      expect(mocked.__client.connect).toHaveBeenCalledTimes(1)
      jest.advanceTimersByTime(2 * 60_000)
      comeBackToTab()
      expect(mocked.__client.connect).toHaveBeenCalledTimes(2)
    })

    it('is not assumed when the live-score service itself could not be reached', () => {
      mount('T1')
      act(() => { mocked.__client.emit('state', 'negotiating') })
      act(() => { mocked.__client.emit('state', 'disabled') })
      comeBackToTab()
      expect(mocked.__client.connect).toHaveBeenCalledTimes(2)
    })
  })
})
