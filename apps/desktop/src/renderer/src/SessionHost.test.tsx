/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  passTo,
  selectedMessageIds,
  type Session,
  type SessionCarry,
  type SessionInfo,
} from './Session.js'
import { SessionHost, type SessionHostProps } from './SessionHost.js'
import { EMPTY_VIEW } from './transcript.js'
import { PassageActions } from './PassageActions.js'
import { PassageTargetDialog } from './PassageTargetDialog.js'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

type SessionProps = ComponentProps<typeof Session>

const { renders, focusPane } = vi.hoisted(() => ({
  renders: [] as SessionProps[],
  focusPane: vi.fn(),
}))

vi.mock('./Session.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  Session: (props: SessionProps) => {
    renders.push(props)
    return null
  },
}))

vi.mock('./workspace/store.js', () => ({
  useWorkspaceStore: { getState: () => ({ focusPane }) },
}))

const session: SessionInfo = {
  conversationId: 'c1',
  participants: ['claude'],
  projectId: 'p1',
  cwd: '/tmp/one',
  profileId: 'default',
  title: 'One',
}

const base = (): SessionHostProps => ({
  session,
  active: false,
  paneId: 'pane-1',
  startIn: vi.fn(),
  carry: undefined,
  onCarry: vi.fn(),
  onDraftReader: vi.fn(),
  onPromoteAside: vi.fn(),
  explainLanguage: '',
})

const latest = (): SessionProps => {
  const props = renders.at(-1)
  expect(props).toBeDefined()
  return props!
}

beforeEach(() => {
  renders.length = 0
  focusPane.mockClear()
})

afterEach(() => {
  cleanup()
})

describe('SessionHost', () => {
  it('does not render an unchanged chat again when its parent renders', () => {
    const props = base()
    const { rerender } = render(<SessionHost {...props} />)
    rerender(<SessionHost {...props} />)
    rerender(<SessionHost {...props} />)
    expect(renders).toHaveLength(1)
  })

  it('renders again for a changed session, active state or carry, and passes them through', () => {
    const props = base()
    const { rerender } = render(<SessionHost {...props} />)

    const renamed: SessionInfo = { ...session, title: 'Renamed' }
    rerender(<SessionHost {...props} session={renamed} />)
    expect(renders).toHaveLength(2)
    expect(latest().session).toBe(renamed)

    rerender(<SessionHost {...props} session={renamed} active />)
    expect(renders).toHaveLength(3)
    expect(latest().active).toBe(true)

    const carry: SessionCarry = {
      view: EMPTY_VIEW,
      draft: 'kept',
      attached: [],
      following: true,
      scrollTop: 0,
    }
    rerender(<SessionHost {...props} session={renamed} active carry={carry} />)
    expect(renders).toHaveLength(4)
    expect(latest().carry).toBe(carry)
  })

  it('hands the chat the shell callbacks and settings it was given', () => {
    const props = { ...base(), explainLanguage: 'Arabic' }
    render(<SessionHost {...props} />)
    const received = latest()
    expect(received.onCarry).toBe(props.onCarry)
    expect(received.onDraftReader).toBe(props.onDraftReader)
    expect(received.onPromoteAside).toBe(props.onPromoteAside)
    expect(received.explainLanguage).toBe('Arabic')
    expect(received).not.toHaveProperty('paneId')
    expect(received).not.toHaveProperty('startIn')
  })

  it('activates the current pane, and starts the current chat through the current action', () => {
    const first = vi.fn()
    const second = vi.fn()
    const props = { ...base(), startIn: first }
    const { rerender } = render(<SessionHost {...props} />)

    latest().onActivate()
    expect(focusPane).toHaveBeenLastCalledWith('pane-1')

    rerender(<SessionHost {...props} paneId="pane-2" />)
    latest().onActivate()
    expect(focusPane).toHaveBeenLastCalledWith('pane-2')

    rerender(<SessionHost {...props} paneId="pane-2" startIn={second} />)
    latest().onRestart()
    expect(second).toHaveBeenLastCalledWith('p1', { replacing: 'c1' })

    const other: SessionInfo = { ...session, conversationId: 'c2', projectId: 'p2' }
    rerender(<SessionHost {...props} paneId="pane-2" startIn={second} session={other} />)
    latest().onRestart()
    expect(second).toHaveBeenLastCalledWith('p2', { replacing: 'c2' })
    latest().onForward({ text: 'Fix the API retries', sourceEventIds: ['e1', 'e2'] })
    expect(second).toHaveBeenLastCalledWith('p2', {
      continueFrom: 'c2',
      objective: 'Fix the API retries',
      sourceEventIds: ['e1', 'e2'],
    })
    expect(first).not.toHaveBeenCalled()
  })

  it('forwards a whole reply with its Summary, anchored to that reply alone', () => {
    const startIn = vi.fn()
    render(<SessionHost {...base()} startIn={startIn} />)
    const reply = 'Did the work.\n\nIt holds.\n\n## Summary\n- one\n- two'
    latest().onForward({ text: reply, sourceEventIds: ['e-reply'] })
    expect(startIn).toHaveBeenLastCalledWith('p1', {
      continueFrom: 'c1',
      objective: reply,
      sourceEventIds: ['e-reply'],
    })
  })

  it('cuts a long selection to the 2,000 units the start accepts without splitting a character', () => {
    const startIn = vi.fn()
    render(<SessionHost {...base()} startIn={startIn} />)
    latest().onForward({ text: `  ${'a'.repeat(1_999)}🚀tail  `, sourceEventIds: [] })
    const objective = (startIn.mock.calls.at(-1)?.[1] as { objective: string }).objective
    expect(objective).toBe('a'.repeat(1_999))
    expect(objective.length).toBeLessThanOrEqual(2_000)
  })
})

describe('passing a finding', () => {
  const conversation = { conversationId: 'source', title: 'Research', projectId: 'research' }
  const directory = {
    chats: [conversation, { conversationId: 'target', title: 'Release', projectId: 'mobile' }],
    projects: [{ id: 'mobile', name: 'Mobile' }],
  }

  it('collects each selected message once in source-event order, even when replies finish out of order', () => {
    const content = document.createElement('div')
    content.innerHTML = ['first', 'middle', 'last']
      .map(
        (id) =>
          `<p class="entry" data-kind="message" data-status="complete" data-actor="claude" data-event-id="${id}">${id}</p>`
      )
      .join('')
    const range = document.createRange()
    range.selectNodeContents(content)
    expect(selectedMessageIds(content, range)).toEqual(['first', 'middle', 'last'])
    const entries = content.querySelectorAll<HTMLElement>('.entry')
    entries.item(0).dataset['eventSeq'] = '5'
    entries.item(1).dataset['eventSeq'] = '3'
    entries.item(2).dataset['eventSeq'] = '4'
    expect(selectedMessageIds(content, range)).toEqual(['middle', 'last', 'first'])
  })

  it('shows Back only with an origin and offers actions only when enabled', () => {
    const choose = vi.fn()
    const { rerender, queryByRole, getByRole } = render(
      <PassageActions className="quote-offer-action" onPass={undefined} parent={undefined} />
    )
    expect(queryByRole('button')).toBeNull()
    rerender(<PassageActions className="quote-offer-action" onPass={choose} parent={undefined} />)
    expect(queryByRole('button', { name: /backTo/ })).toBeNull()
    fireEvent.click(getByRole('button', { name: 'conversation.sendTo' }))
    expect(choose).toHaveBeenLastCalledWith()
    rerender(
      <PassageActions
        className="quote-offer-action"
        onPass={choose}
        parent={{ conversationId: 'parent', title: null }}
      />
    )
    fireEvent.click(getByRole('button', { name: 'conversation.backToOrigin' }))
    expect(choose).toHaveBeenLastCalledWith('parent')
  })

  it('reveals an open destination and reports a saved passage if it is closed or closes', async () => {
    const pass = vi.fn().mockResolvedValue({ projectId: 'mobile', title: 'Release', open: true })
    const reveal = vi.fn().mockResolvedValue({ open: true })
    vi.stubGlobal('chorus', { passPassage: pass, revealPassage: reveal })
    try {
      const passage = { sourceEventIds: ['one'], text: 'The fix is ready.', wholeReply: false }
      expect(await passTo('source', 'dest', passage)).toBeNull()
      expect(pass).toHaveBeenCalledWith(
        expect.objectContaining({
          ...passage,
          sourceConversationId: 'source',
          conversationId: 'dest',
          passId: expect.stringMatching(/^[\da-f-]{36}$/i),
        })
      )
      expect(reveal).toHaveBeenLastCalledWith({ projectId: 'mobile', conversationId: 'dest' })
      reveal.mockResolvedValueOnce({ open: false })
      expect(await passTo('source', 'dest', passage)).toBe('Release')
      pass.mockResolvedValueOnce({ projectId: 'mobile', title: 'Release', open: false })
      expect(await passTo('source', 'dest', passage)).toBe('Release')
      expect(reveal).toHaveBeenCalledTimes(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('lists only this project’s chats, local first, debounces the archive, and lets the keyboard choose or cancel', async () => {
    vi.useFakeTimers()
    const find = vi.fn().mockResolvedValue({
      conversations: [
        {
          conversationId: 'archive',
          projectId: 'mobile',
          title: 'Release notes',
          open: false,
          updatedAt: 1,
        },
      ],
      more: true,
    })
    vi.stubGlobal('chorus', {
      findConversations: find,
      setWorkbenchVisible: () => Promise.resolve({ stills: [] }),
    })
    const pick = vi.fn()
    const close = vi.fn()
    try {
      const { getByRole, getAllByRole, queryByRole } = render(
        <PassageTargetDialog
          sourceId="source"
          projectId="mobile"
          directory={{
            ...directory,
            chats: [
              ...directory.chats,
              { conversationId: 'elsewhere', title: 'Release plan', projectId: 'chorus' },
            ],
          }}
          onChoose={pick}
          onClose={close}
        />
      )
      const input = getByRole('combobox')
      expect(getAllByRole('option')).toHaveLength(1)
      expect(queryByRole('option', { name: 'Research' })).toBeNull()
      fireEvent.change(input, { target: { value: 'rel' } })
      await act(() => vi.advanceTimersByTimeAsync(199))
      expect(find).not.toHaveBeenCalled()
      await act(() => vi.advanceTimersByTimeAsync(1))
      expect(find).toHaveBeenLastCalledWith({
        query: 'rel',
        page: 0,
        excludeConversationId: 'source',
      })
      expect(getAllByRole('option').map((row) => row.textContent)).toEqual([
        'Release',
        'Release notes',
      ])
      fireEvent.keyDown(input, { key: 'ArrowDown' })
      fireEvent.keyDown(input, { key: 'Enter' })
      expect(pick).toHaveBeenCalledWith('archive')
      fireEvent.click(getByRole('button', { name: 'conversation.morePassageTargets' }))
      await act(() => vi.advanceTimersByTimeAsync(1))
      expect(find).toHaveBeenLastCalledWith({
        query: 'rel',
        page: 1,
        excludeConversationId: 'source',
      })
      fireEvent.keyDown(input, { key: 'Escape' })
      expect(close).toHaveBeenCalledOnce()
    } finally {
      cleanup()
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })
})
