/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, renderHook, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Composer } from './Composer.js'
import { Session } from './Session.js'
import { EMPTY_CONVERSATION_NOTE } from '@chorus/shared'
import { EMPTY_VIEW } from './transcript.js'
import { usePassages } from './usePassages.js'
import type { IpcRequest, IpcResponse, PassageHead } from '../../shared/ipc.js'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { length?: string }) =>
      key === 'conversation.passageCount' && values?.length !== undefined ? values.length : key,
  }),
}))

class FakeObserver {
  observe(): void {
    return undefined
  }

  disconnect(): void {
    return undefined
  }
}

const sendMessage = vi.fn(
  (_request: IpcRequest<'conversation:send'>): Promise<IpcResponse<'conversation:send'>> =>
    Promise.resolve({ targets: [] })
)
const setAnswerStyle = vi.fn((_request: { conversationId: string; on?: boolean }) =>
  Promise.resolve({ styleOn: false })
)

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', FakeObserver)
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  const dom = globalThis as typeof globalThis & { jsdom: { window: Window } }
  vi.stubGlobal('localStorage', dom.jsdom.window.localStorage)
})

describe('Discussion mode', () => {
  it('can send Work while only Chat is busy without treating it as a Work steer', async () => {
    const { container } = render(
      <Composer
        {...props(false)}
        busy
        workBusy={false}
        working={['codex']}
        initial={{ attached: [] }}
      />
    )
    fireEvent.change(parts(container).box, { target: { value: 'Implement the change.' } })
    expect(parts(container).send.getAttribute('data-steering')).toBeNull()
    expect(parts(container).send.title).toBe('conversation.send')
    act(() => {
      fireEvent.keyDown(parts(container).box, { key: 'Enter' })
    })
    await act(() => Promise.resolve())
    expect(sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'work' }))
  })

  it('changes only future prompts and keeps its selection after sending', async () => {
    const { container, getByRole } = render(<Composer {...props(false)} />)
    const work = getByRole('button', { name: 'live.work' })
    const discussion = getByRole('button', { name: 'live.chat' })
    const box = parts(container).box
    expect(work.closest('[role="group"]')).toBe(getByRole('group', { name: 'live.mode' }))
    expect(discussion.closest('[role="group"]')).toBe(work.closest('[role="group"]'))
    expect(work.getAttribute('aria-pressed')).toBe('true')
    expect(discussion.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(work)
    expect(work.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(discussion)
    expect(sendMessage).not.toHaveBeenCalled()
    expect(work.getAttribute('aria-pressed')).toBe('false')
    expect(discussion.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(discussion)
    expect(discussion.getAttribute('aria-pressed')).toBe('true')
    fireEvent.change(box, { target: { value: 'Write a plan file.' } })
    act(() => {
      fireEvent.keyDown(box, { key: 'Enter' })
    })
    await act(() => Promise.resolve())
    expect(sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'discussion' }))
    expect(discussion.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(work)
    expect(work.getAttribute('aria-pressed')).toBe('true')
    expect(discussion.getAttribute('aria-pressed')).toBe('false')
    fireEvent.change(box, { target: { value: 'Implement the plan.' } })
    act(() => {
      fireEvent.keyDown(box, { key: 'Enter' })
    })
    await act(() => Promise.resolve())
    expect(sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'work' }))
  })

  it('keeps the submitted mode when the selection changes before delivery', async () => {
    const { container, getByRole } = render(<Composer {...props(false)} />)
    const discussion = getByRole('button', { name: 'live.chat' })
    const work = getByRole('button', { name: 'live.work' })
    fireEvent.click(discussion)
    fireEvent.change(parts(container).box, { target: { value: 'Discuss this.' } })
    fireEvent.keyDown(parts(container).box, { key: 'Enter' })
    fireEvent.click(work)
    await act(async () => {
      await Promise.resolve()
    })
    expect(sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'discussion' }))
    expect(discussion.getAttribute('aria-pressed')).toBe('false')
    expect(work.getAttribute('aria-pressed')).toBe('true')
  })

  it('restores Discussion selection from the conversation carry', () => {
    const input = props(false)
    const { getByRole } = render(<Composer {...input} initial={{ mode: 'discussion' }} />)
    expect(getByRole('button', { name: 'live.chat' }).getAttribute('aria-pressed')).toBe('true')
    expect(getByRole('button', { name: 'live.work' }).getAttribute('aria-pressed')).toBe('false')
    expect(input.report.current.mode).toBe('discussion')
  })

  it('remembers Discussion selection when reopened without an in-memory carry', () => {
    const first = render(<Composer {...props(false)} />)
    fireEvent.click(first.getByRole('button', { name: 'live.chat' }))
    first.unmount()
    const reopened = render(<Composer {...props(false)} />)
    expect(reopened.getByRole('button', { name: 'live.chat' }).getAttribute('aria-pressed')).toBe(
      'true'
    )
  })
})

afterAll(() => {
  vi.unstubAllGlobals()
})

beforeEach(() => {
  window.localStorage.clear()
  sendMessage.mockClear()
  setAnswerStyle.mockClear()
  Object.assign(window, {
    chorus: {
      sendMessage,
      setAnswerStyle,
      listCommands: () => Promise.resolve({ commands: [] }),
      rememberDraft: () => Promise.resolve({ ok: true }),
      ideSnapshot: () => Promise.resolve({ outcome: 'unavailable' }),
      interrupt: () => Promise.resolve({ ok: true }),
    },
  })
})

afterEach(() => {
  cleanup()
})

type Props = ComponentProps<typeof Composer>

const props = (starting: boolean): Props => ({
  conversationId: 'c1',
  participants: ['claude', 'codex'],
  starting,
  busy: false,
  working: [],
  backgroundAgents: '',
  ide: null,
  onRestart: () => undefined,
  history: [],
  report: { current: { draft: '', attached: [] } },
  onError: () => undefined,
  onSending: () => undefined,
  onSendFailed: () => undefined,
  initial: {
    attached: [{ path: '/tmp/shot.png', name: 'shot.png', bytes: 3, dataUrl: null }],
  },
})

const parts = (container: HTMLElement) => {
  const box = container.querySelector('textarea')
  const send = container.querySelector<HTMLButtonElement>('button.send')
  const style = container.querySelector<HTMLButtonElement>('button.composer-style')
  if (box === null || send === null || style === null) throw new Error('composer did not render')
  return { box, send, style }
}

describe('a composer whose agents are still starting', () => {
  it('takes a draft and attachments but sends nothing, by Enter or by button', async () => {
    const { container, queryByText } = render(<Composer {...props(true)} />)
    const { box, send, style } = parts(container)

    fireEvent.change(box, { target: { value: 'first question' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    fireEvent.submit(box.closest('form') ?? box)
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 0)
      })
    })

    expect(sendMessage).not.toHaveBeenCalled()
    expect(box.value).toBe('first question')
    expect(send.disabled).toBe(true)
    expect(send.getAttribute('aria-busy')).toBe('true')
    expect(box.disabled).toBe(false)
    expect(style.disabled).toBe(true)
    expect(queryByText('conversation.agentsStarting')).toBeNull()
    expect(container.textContent).toContain('shot.png')
  })

  it('keeps the draft, attachments and caret on the same mount once ready, then sends', async () => {
    const view = render(<Composer {...props(true)} />)
    const { box } = parts(view.container)
    fireEvent.change(box, { target: { value: 'first question' } })
    box.focus()
    box.setSelectionRange(6, 14)

    view.rerender(<Composer {...props(false)} />)
    const after = parts(view.container)

    expect(after.box).toBe(box)
    expect(after.box.value).toBe('first question')
    expect(document.activeElement).toBe(box)
    expect(after.box.selectionStart).toBe(6)
    expect(after.box.selectionEnd).toBe(14)
    expect(after.send.disabled).toBe(false)
    expect(after.send.getAttribute('aria-busy')).toBe('false')
    expect(view.queryByText('conversation.readyToSend')).toBeNull()
    expect(view.queryByText('conversation.agentsStarting')).toBeNull()
    expect(view.container.textContent).toContain('shot.png')

    fireEvent.keyDown(after.box, { key: 'Enter' })
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 0)
      })
    })
    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(sendMessage.mock.calls[0]?.[0].text).toContain('first question')
    expect(sendMessage.mock.calls[0]?.[0].text).toContain('/tmp/shot.png')
  })
})

describe('a composer waiting for a restart', () => {
  it('locks the old input and send action until the original chat is usable again', async () => {
    const onRestart = vi.fn()
    const input = { ...props(false), onRestart }
    const view = render(<Composer {...input} restarting />)
    const { box, send } = parts(view.container)
    const restart = view.container.querySelector<HTMLButtonElement>(
      '.composer-more[aria-busy="true"]'
    )
    if (restart === null) throw new Error('Missing restarting control')
    expect(box.disabled).toBe(true)
    expect(send.disabled).toBe(true)
    expect(send.getAttribute('aria-busy')).toBe('true')
    expect(restart).toHaveProperty('disabled', true)
    expect(view.queryByText('conversation.restartingHint')).toBeNull()
    act(() => {
      fireEvent.submit(box.closest('form') ?? box)
      fireEvent.click(restart)
    })
    await act(() => Promise.resolve())
    expect(sendMessage).not.toHaveBeenCalled()
    expect(onRestart).not.toHaveBeenCalled()

    view.rerender(<Composer {...input} restarting={false} />)
    expect(parts(view.container).box.disabled).toBe(false)
    expect(parts(view.container).send.disabled).toBe(false)
    expect(view.queryByText('conversation.readyToSend')).toBeNull()
    expect(view.queryByText('conversation.restartingHint')).toBeNull()
  })
})

describe('pending passages', () => {
  const head = (passageId: string, length: number): PassageHead => ({
    passageId,
    length,
    createdAt: 1,
    sourceTitle: passageId,
    sourceProjectId: 'mobile',
    verified: true,
  })
  const failRead = (reason: unknown): never => {
    throw reason
  }

  function source(heads: PassageHead[]) {
    let notify: ((push: { conversationId: string }) => void) | undefined
    const stop = vi.fn()
    const read = vi.fn(() => Promise.resolve({ passages: [...heads] }))
    const dismiss = vi.fn(() => Promise.resolve({ ok: true }))
    Object.assign(window.chorus, {
      readPassages: read,
      onPassagesChanged: (listener: (push: { conversationId: string }) => void) => {
        notify = listener
        return stop
      },
      dismissPassage: dismiss,
    })
    return { read, stop, dismiss, push: (conversationId: string) => notify?.({ conversationId }) }
  }

  function renderDestination(heads: PassageHead[]) {
    const api = source(heads)
    Object.assign(window.chorus, {
      onEvents: () => () => undefined,
      transcript: () => Promise.resolve({ events: [], throughSeq: 0 }),
      onConversationNote: () => () => undefined,
      prepareConversationNoteJournal: () => Promise.resolve(),
      onConversationNoteJournal: () => () => undefined,
      readConversationNoteJournal: () => ({ ok: true, matched: true, current: null }),
      getConversationNote: () => Promise.resolve(EMPTY_CONVERSATION_NOTE),
    })
    const ui = render(
      <Session
        session={{
          conversationId: 'c1',
          projectId: 'mobile',
          cwd: '/project',
          profileId: 'default',
          participants: ['claude', 'codex'],
          title: 'Release',
        }}
        active={false}
        explainLanguage=""
        carry={{
          view: EMPTY_VIEW,
          draft: '',
          attached: [{ path: '/tmp/shot.png', name: 'shot.png', bytes: 3, dataUrl: null }],
          following: true,
          scrollTop: 0,
        }}
        passageDirectory={() => ({ chats: [], projects: [] })}
        onActivate={vi.fn()}
        onForward={vi.fn()}
        onRestart={vi.fn()}
        onCarry={vi.fn()}
        onDraftReader={vi.fn()}
        onPromoteAside={vi.fn()}
      />
    )
    return { ...ui, api }
  }

  it('reads only when enabled, on mount and on its own push, preserving checkbox choices', async () => {
    const data = [head('B', 30), head('C', 50)]
    const api = source(data)
    const hook = renderHook(({ enabled }) => usePassages('A', enabled, failRead), {
      initialProps: { enabled: false },
    })
    expect(api.read).not.toHaveBeenCalled()
    hook.rerender({ enabled: true })
    await act(() => Promise.resolve())
    expect(api.read).toHaveBeenCalledExactlyOnceWith({ conversationId: 'A' })
    expect(hook.result.current.ids).toEqual(['B', 'C'])
    act(() => {
      hook.result.current.toggle('B')
    })
    act(() => api.push('elsewhere'))
    expect(api.read).toHaveBeenCalledTimes(1)
    data.push(head('D', 200))
    act(() => api.push('A'))
    await act(() => Promise.resolve())
    expect(api.read).toHaveBeenCalledTimes(2)
    expect(hook.result.current.ids).toEqual(['C', 'D'])
    hook.result.current.dismiss('C')
    expect(api.dismiss).toHaveBeenCalledWith({ conversationId: 'A', passageId: 'C' })
    hook.unmount()
    expect(api.stop).toHaveBeenCalledOnce()
  })

  it('enforces both message limits and enables a checkbox once it fits', async () => {
    const heads = Array.from({ length: 10 }, (_, index) => head(String(index), 3000))
    heads.push(head('small', 1), head('large', 15_000))
    const ui = renderDestination(heads)
    await act(() => Promise.resolve())
    const chips = ui.getByRole('region', { name: 'conversation.passages' })
    const boxes = chips.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')
    const small = boxes.item(10)
    const large = boxes.item(11)
    expect([...boxes].filter((box) => box.checked)).toHaveLength(10)
    expect(small.disabled).toBe(true)
    fireEvent.click(boxes.item(0))
    expect(small.disabled).toBe(false)
    expect(large.disabled).toBe(true)
    large.click()
    expect(large.checked).toBe(false)
    fireEvent.click(boxes.item(1))
    expect(large.disabled).toBe(false)
    fireEvent.click(large)
    expect(large.checked).toBe(true)
    expect(within(chips).getByRole('status').textContent).toBe((39_000).toLocaleString())
  })

  it('sends a snapshot of the checked ids and keeps the draft and attachments on a stale send', async () => {
    const data = [head('B', 10), head('C', 10)]
    const ui = renderDestination(data)
    const { api } = ui
    await act(() => Promise.resolve())
    fireEvent.click(
      ui.container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]').item(0)
    )
    let finish: (answer: IpcResponse<'conversation:send'>) => void = () => {
      throw new Error('send did not start')
    }
    sendMessage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    const { box } = parts(ui.container)
    fireEvent.change(box, { target: { value: 'Use the mobile findings' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await act(() => Promise.resolve())
    expect(sendMessage.mock.lastCall?.[0].passageIds).toEqual(['C'])
    data.push(head('later', 10))
    act(() => api.push('c1'))
    await act(() => Promise.resolve())
    expect(sendMessage.mock.lastCall?.[0].passageIds).toEqual(['C'])
    data.splice(1, 1)
    await act(async () => {
      finish({ targets: [], stale: true })
      await Promise.resolve()
    })
    expect(box.value).toBe('Use the mobile findings')
    expect(ui.getByRole('button', { name: 'attachments.remove' })).toBeTruthy()
    expect(api.read).toHaveBeenCalledTimes(3)
    expect(ui.getByText('conversation.passagesStale')).toBeTruthy()
    fireEvent.keyDown(box, { key: 'Enter' })
    await act(() => Promise.resolve())
    expect(sendMessage.mock.lastCall?.[0].passageIds).toEqual(['later'])
    expect(box.value).toBe('')
    expect(ui.queryByRole('button', { name: 'attachments.remove' })).toBeNull()
  })

  it.each(['/status', '/stop'])('leaves chips pending for %s', async (text) => {
    const { container } = render(
      <Composer {...props(false)} initial={{ attached: [] }} passageIds={['mobile']} />
    )
    const { box } = parts(container)
    fireEvent.change(box, { target: { value: text } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await act(() => Promise.resolve())
    expect(sendMessage.mock.lastCall?.[0]).toMatchObject({ text })
    expect(sendMessage.mock.lastCall?.[0]).not.toHaveProperty('passageIds')
  })
})

it('passes the original selection through the picker, and sends a whole reply back to its origin', async () => {
  const pass = vi.fn().mockResolvedValue({ projectId: 'p', title: 'Archive', open: false })
  const reveal = vi.fn().mockResolvedValue({ open: true })
  const reply = 'The mobile fix is ready.'
  Object.assign(window.chorus, {
    transcript: () =>
      Promise.resolve({
        events: [
          {
            id: 'reply',
            seq: 1,
            conversationId: 'source',
            createdAt: 1,
            actor: 'claude',
            type: 'agent.message.completed',
            payload: { itemRef: 'item', text: reply },
          },
        ],
        throughSeq: 1,
        state: {
          approvals: [],
          questions: [],
          working: [],
          usageByActor: {},
          assignment: {
            linked: true,
            boundTaskId: null,
            parent: { conversationId: 'parent', title: 'Release' },
          },
        },
      }),
    onEvents: () => () => undefined,
    onPassagesChanged: () => () => undefined,
    readPassages: () => Promise.resolve({ passages: [] }),
    passPassage: pass,
    revealPassage: reveal,
    findConversations: () => Promise.resolve({ conversations: [], more: false }),
    setWorkbenchVisible: () => Promise.resolve({ stills: [] }),
  })
  const session = {
    conversationId: 'source',
    projectId: 'p',
    participants: ['claude' as const],
    cwd: '/project',
    profileId: 'default',
    title: 'Research',
    starting: true,
  }
  const directory = () => ({
    chats: [{ conversationId: 'target', projectId: 'p', title: 'Archive' }],
    projects: [{ id: 'p', name: 'Mobile' }],
  })
  const input = {
    session,
    active: false,
    explainLanguage: '',
    onActivate: vi.fn(),
    onRestart: vi.fn(),
    onForward: vi.fn(),
    onCarry: vi.fn(),
    onDraftReader: vi.fn(),
    onPromoteAside: vi.fn(),
  }
  const ui = render(<Session {...input} />)
  await act(() => Promise.resolve())
  expect(ui.queryByRole('button', { name: 'conversation.sendTo' })).toBeNull()
  ui.rerender(<Session {...input} passageDirectory={directory} />)
  await act(() => Promise.resolve())
  const words = ui.getByText(reply)
  const range = document.createRange()
  const node = words.firstChild
  if (node === null) throw new Error('reply missing')
  range.setStart(node, 4)
  range.setEnd(node, 14)
  Object.defineProperty(range, 'getBoundingClientRect', { value: () => new DOMRect(0, 0, 80, 20) })
  window.getSelection()?.removeAllRanges()
  window.getSelection()?.addRange(range)
  expect(window.getSelection()?.toString()).toBe('mobile fix')
  expect(words.closest('.score-content')).not.toBeNull()
  fireEvent.mouseUp(words)
  const pill = ui.container.querySelector<HTMLElement>('.quote-offer')
  if (pill === null) throw new Error('selection actions missing')
  expect(within(pill).getByRole('button', { name: 'conversation.backTo' })).toBeTruthy()
  fireEvent.click(within(pill).getByRole('button', { name: 'conversation.sendTo' }))
  expect(window.getSelection()?.toString()).toBe('')
  fireEvent.click(ui.getByRole('option', { name: 'Archive' }))
  await act(() => Promise.resolve())
  expect(pass).toHaveBeenLastCalledWith(
    expect.objectContaining({
      sourceConversationId: 'source',
      conversationId: 'target',
      text: 'mobile fix',
      sourceEventIds: ['reply'],
      wholeReply: false,
    })
  )
  expect(ui.getByText('conversation.savedTo')).toBeTruthy()
  expect(reveal).not.toHaveBeenCalled()
  pass.mockResolvedValueOnce({ projectId: 'p', title: 'Release', open: true })
  fireEvent.click(ui.getByRole('button', { name: 'conversation.backTo' }))
  await act(() => Promise.resolve())
  expect(pass).toHaveBeenLastCalledWith(
    expect.objectContaining({
      conversationId: 'parent',
      text: reply,
      sourceEventIds: ['reply'],
      wholeReply: true,
    })
  )
  expect(reveal).toHaveBeenCalledWith({ conversationId: 'parent', projectId: 'p' })
  expect(ui.queryByText('conversation.savedTo')).toBeNull()
})
