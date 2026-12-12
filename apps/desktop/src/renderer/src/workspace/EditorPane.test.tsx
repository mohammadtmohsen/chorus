import { useShellOverlay } from './overlay.js'
import { useToastWindow } from '../useToastWindow.js'
import { HostContext } from '../host-context.js'
import { DESKTOP_CAPABILITIES } from '../../../shared/host-capabilities.js'
/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, renderHook, within } from '@testing-library/react'
import { StrictMode, useImperativeHandle, useState, type ComponentProps, type Ref } from 'react'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReposState } from '../../../shared/repos-ipc.js'
import type { RunState } from '../../../shared/run-ipc.js'
import type { ConversationArrangement } from '../../../shared/workspace-layout.js'
import type { RepositorySettingsTab } from '../RepositorySettingsDialog.js'
import type { SessionInfo } from '../Session.js'
import { TrafficPanel } from '../TrafficPanel.js'
import type * as TrafficPanelModule from '../TrafficPanel.js'
import { EditorPane } from './EditorPane.js'
import { Workspace } from './Workspace.js'
import { EMPTY_WORKSPACE } from './layout.js'
import { setRunningPlatform } from '../shortcuts.js'
import { useWorkspaceStore } from './store.js'

const mocked = vi.hoisted(() => ({
  repos: null as ReposState | null,
  run: null as RunState | null,
  repoRuns: new Map<string, RunState | null>(),
  openSettings: vi.fn<(repo: string | undefined, tab: RepositorySettingsTab) => void>(),
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { readonly repo?: string }) =>
      values?.repo === undefined ? key : `${key} ${values.repo}`,
  }),
}))
vi.mock('./PaneTabStrip.js', () => ({ PaneTabStrip: () => null }))
vi.mock('./PaneWorkbench.js', () => ({ PaneWorkbench: () => null }))
vi.mock('../BrowserPanel.js', () => ({
  BrowserPanel: (panel: {
    readonly tab?: string
    readonly active: boolean
    readonly tabs?: readonly { readonly id: string }[]
    readonly onNewTab?: () => void
    readonly onFocusTab?: (tab: string) => void
    readonly onCloseTab?: (tab: string) => void
  }) => (
    <div data-browser-tab={panel.tab ?? ''} data-active={panel.active}>
      <button type="button" data-new-tab onClick={() => panel.onNewTab?.()} />
      {(panel.tabs ?? []).map((tab) => (
        <button
          key={`focus-${tab.id}`}
          type="button"
          data-focus-tab={tab.id}
          onClick={() => panel.onFocusTab?.(tab.id)}
        />
      ))}
      {(panel.tabs ?? []).map((tab) => (
        <button
          key={`close-${tab.id}`}
          type="button"
          data-close-tab={tab.id}
          onClick={() => panel.onCloseTab?.(tab.id)}
        />
      ))}
    </div>
  ),
}))
vi.mock('./ProjectNotes.js', () => ({ ProjectNotes: () => null }))
vi.mock('./DriveStage.js', () => ({ DriveStage: () => null }))
vi.mock('./useUsage.js', () => ({ useUsage: () => [] }))
vi.mock('../TerminalPanel.js', () => ({
  TerminalPanel: () => <div className="terminal-panel terminal-panel--global" tabIndex={0} />,
}))
vi.mock('../TrafficPanel.js', () => ({
  TrafficPanel: vi.fn(function MockTrafficPanel(panel: {
    readonly repo?: string
    readonly run?: RunState | null
    readonly settingsRef?: Ref<(tab: RepositorySettingsTab) => void>
  }) {
    useImperativeHandle(panel.settingsRef, () => (tab: RepositorySettingsTab) => {
      mocked.openSettings(panel.repo, tab)
    })
    return (
      <div
        data-traffic-repo={panel.repo ?? ''}
        data-default-command={panel.run?.commands?.defaultId}
      />
    )
  }),
}))
vi.mock('../GitPanel.js', () => ({
  GitPanel: (panel: { readonly repo?: string }) => <div data-git-repo={panel.repo ?? ''} />,
}))
vi.mock('../GitOverview.js', () => ({
  useRepositoryGit: () => ({ states: {}, results: {}, working: null, runAll: vi.fn() }),
  RepositoryStatus: () => null,
}))
vi.mock('../TrafficAll.js', () => ({ TrafficAll: () => null }))
vi.mock('../ProjectTerminalPane.js', () => ({
  ProjectTerminalPane: (pane: { readonly shells: readonly { readonly id: string }[] }) => (
    <div data-shells={pane.shells.map((shell) => shell.id).join(',')} />
  ),
}))
vi.mock('./hooks.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useTrafficLive: () => false,
  useProjectRuns: () =>
    new Map<string | undefined, RunState | null>([[undefined, mocked.run], ...mocked.repoRuns]),
  useProjectRepos: () => mocked.repos,
}))

class FakeObserver {
  observe(): void {
    return undefined
  }

  disconnect(): void {
    return undefined
  }
}

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', FakeObserver)
})

afterAll(() => {
  vi.unstubAllGlobals()
})

afterEach(() => {
  cleanup()
})

const session = (conversationId: string): SessionInfo => ({
  conversationId,
  participants: ['claude'],
  projectId: 'p1',
  cwd: '/tmp/p1',
  profileId: 'read-only',
  title: conversationId,
})

const twoColumns: ConversationArrangement = {
  layout: {
    kind: 'branch',
    orientation: 'row',
    children: [
      { kind: 'leaf', paneId: 'g1' },
      { kind: 'leaf', paneId: 'g2' },
    ],
    sizes: [1, 1],
  },
  panes: {
    g1: { id: 'g1', tabs: ['source'], activeTabId: 'source' },
    g2: { id: 'g2', tabs: ['replacement'], activeTabId: 'replacement' },
  },
  focusedPaneId: 'g2',
}

function Chat(props: { readonly conversationId: string }): React.JSX.Element {
  const [draft, setDraft] = useState('')
  return (
    <textarea
      data-chat={props.conversationId}
      value={draft}
      onChange={(event) => {
        setDraft(event.target.value)
      }}
    />
  )
}

const props = (sessions: readonly SessionInfo[]): ComponentProps<typeof EditorPane> => ({
  paneId: 'pane-1',
  node: { kind: 'leaf', paneId: 'pane-1' },
  path: [],
  sessions: new Map(sessions.map((each) => [each.conversationId, each])),
  focusedPaneId: 'pane-1',
  drag: null,
  onTabPointerDown: () => undefined,
  consumeSuppressedClick: () => false,
  onStartInProject: () => undefined,
  onEndConversation: () => undefined,
  onActivate: () => undefined,
  onFocus: () => undefined,
  onClose: () => undefined,
  onReorder: () => undefined,
  onRename: () => undefined,
  projects: [],
  onRenameProject: () => undefined,
  onSetProjectNotes: () => undefined,
  onSetProjectNoteSize: () => undefined,
  onSendProjectNoteSelection: () => undefined,
  onCommitLayout: () => undefined,
  renderSession: (each) => <Chat key={each.conversationId} conversationId={each.conversationId} />,
  trafficTerminals: [],
})

const chat = (container: HTMLElement, conversationId: string): HTMLTextAreaElement | null =>
  container.querySelector<HTMLTextAreaElement>(`textarea[data-chat="${conversationId}"]`)

beforeEach(() => {
  useWorkspaceStore.setState({
    panes: { 'pane-1': { id: 'pane-1', tabs: ['p1'], activeTabId: 'p1' } },
    focusedPaneId: 'pane-1',
    conversationGroups: { p1: twoColumns },
    editorWidthFractions: {},
    rowScroll: {},
  })
})

describe('the editor resize control', () => {
  it('resizes through the saved project width and resets to the default width', () => {
    const originalWidth = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1_000 })
    try {
      const settings = props([session('source'), session('replacement')])
      const commit = vi.fn()
      const view = render(<EditorPane {...settings} onCommitLayout={commit} />)
      commit.mockClear()
      const divider = view.container.querySelector<HTMLElement>('[data-editor-resize]')
      const editor = view.container.querySelector<HTMLElement>('.workspace-pane-workbench')
      const row = view.container.querySelector<HTMLElement>('.conversation-scroller')
      if (divider === null || editor === null || row === null) {
        throw new Error('the editor is not drawn')
      }
      const groups = useWorkspaceStore.getState().conversationGroups

      expect(divider.getAttribute('aria-valuenow')).toBe('500')
      expect(divider.getAttribute('aria-valuemax')).toBe('1000')
      expect(row.scrollLeft).toBe(500)
      expect(editor.style.flexBasis).toBe('997px')
      fireEvent.keyDown(divider, { key: 'End' })
      fireEvent.keyUp(divider, { key: 'End' })
      expect(useWorkspaceStore.getState().editorWidthFractions['p1']).toBe(1)
      expect(useWorkspaceStore.getState().conversationGroups).toBe(groups)
      expect(divider.getAttribute('aria-valuenow')).toBe('1000')
      expect(editor.style.flexBasis).toBe('997px')
      expect(row.scrollLeft).toBe(0)
      expect(commit).toHaveBeenCalledTimes(1)

      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 800 })
      fireEvent(window, new Event('resize'))
      expect(divider.getAttribute('aria-valuemax')).toBe('800')
      expect(divider.getAttribute('aria-valuenow')).toBe('800')
      expect(editor.style.flexBasis).toBe('797px')

      fireEvent.doubleClick(divider)
      expect(useWorkspaceStore.getState().editorWidthFractions['p1']).toBeUndefined()
      expect(divider.getAttribute('aria-valuenow')).toBe('500')
      expect(editor.style.flexBasis).toBe('797px')
      expect(row.scrollLeft).toBe(300)
      expect(commit).toHaveBeenCalledTimes(2)
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth })
    }
  })

  it('keeps the first chat fully visible at the default and after resetting a narrower pane', () => {
    const originalWidth = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 2_000 })
    let paneWidth = 1_880
    const measuredWidth = vi
      .spyOn(HTMLElement.prototype, 'clientWidth', 'get')
      .mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains('workspace-pane-content')) return paneWidth
        if (this.classList.contains('conversation-scroller')) return paneWidth - 3
        return 0
      })
    try {
      const commit = vi.fn()
      const view = render(
        <EditorPane
          {...props([session('source'), session('replacement')])}
          onCommitLayout={commit}
        />
      )
      const divider = view.container.querySelector<HTMLElement>('[data-editor-resize]')
      const editor = view.container.querySelector<HTMLElement>('.workspace-pane-workbench')
      const row = view.container.querySelector<HTMLElement>('.conversation-scroller')
      const firstChat = view.container.querySelector<HTMLElement>('.conversation-slot')
      const typed = chat(view.container, 'source')
      if (
        divider === null ||
        editor === null ||
        row === null ||
        firstChat === null ||
        typed === null
      ) {
        throw new Error('the editor and first chat are not drawn')
      }
      const firstChatRight = (): number =>
        Number.parseFloat(editor.style.flexBasis) +
        Number.parseFloat(divider.style.flexBasis) +
        Number.parseFloat(firstChat.style.flexBasis) -
        row.scrollLeft

      expect(divider.getAttribute('aria-valuenow')).toBe('1371')
      expect(firstChatRight()).toBe(row.clientWidth)
      fireEvent.change(typed, { target: { value: 'draft preserved after reset' } })
      fireEvent.keyDown(divider, { key: 'End' })
      fireEvent.keyUp(divider, { key: 'End' })
      expect(divider.getAttribute('aria-valuenow')).toBe('2000')
      expect(row.scrollLeft).toBe(0)

      fireEvent.doubleClick(divider)
      expect(divider.getAttribute('aria-valuenow')).toBe('1371')
      expect(row.scrollLeft).toBe(629)
      expect(firstChatRight()).toBe(row.clientWidth)
      expect(useWorkspaceStore.getState().editorWidthFractions['p1']).toBeUndefined()
      expect(useWorkspaceStore.getState().rowScroll['p1']).toBe(0)
      expect(chat(view.container, 'source')).toBe(typed)
      expect(typed.value).toBe('draft preserved after reset')
      expect(commit).toHaveBeenCalledTimes(2)

      paneWidth = 1_480
      fireEvent(window, new Event('resize'))
      expect(divider.getAttribute('aria-valuenow')).toBe('971')
      expect(firstChatRight()).toBe(row.clientWidth)
    } finally {
      measuredWidth.mockRestore()
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth })
    }
  })

  it('scrolls back to the full editor and resizes from that position without remounting chats', () => {
    const originalWidth = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1_000 })
    try {
      const commit = vi.fn()
      const view = render(
        <EditorPane
          {...props([session('source'), session('replacement')])}
          onCommitLayout={commit}
        />
      )
      const divider = view.container.querySelector<HTMLElement>('[data-editor-resize]')
      const row = view.container.querySelector<HTMLElement>('.conversation-scroller')
      const typed = chat(view.container, 'source')
      if (divider === null || row === null || typed === null) {
        throw new Error('the project row is not drawn')
      }
      fireEvent.change(typed, { target: { value: 'draft preserved while scrolling' } })
      expect(row.scrollLeft).toBe(500)
      fireEvent.wheel(row, { deltaX: -250, deltaY: 0 })
      fireEvent.scroll(row)
      expect(row.scrollLeft).toBe(0)
      expect(divider.getAttribute('aria-valuenow')).toBe('1000')
      expect(useWorkspaceStore.getState().rowScroll['p1']).toBe(-500)
      expect(useWorkspaceStore.getState().editorWidthFractions['p1']).toBeUndefined()
      expect(chat(view.container, 'source')).toBe(typed)
      expect(typed.value).toBe('draft preserved while scrolling')

      fireEvent.keyDown(divider, { key: 'ArrowLeft' })
      fireEvent.keyUp(divider, { key: 'ArrowLeft' })
      expect(divider.getAttribute('aria-valuenow')).toBe('992')
      expect(row.scrollLeft).toBe(8)
      expect(useWorkspaceStore.getState().editorWidthFractions['p1']).toBe(0.992)
      expect(useWorkspaceStore.getState().rowScroll['p1']).toBe(0)
      expect(commit).toHaveBeenCalledTimes(1)
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth })
    }
  })
})

describe('a project row losing the column to the left of a chat', () => {
  it('keeps the chat on the right mounted, with what was typed in it', () => {
    const view = render(<EditorPane {...props([session('source'), session('replacement')])} />)
    const typed = chat(view.container, 'replacement')
    if (typed === null) throw new Error('the replacement chat is not drawn')
    fireEvent.change(typed, { target: { value: 'restart draft kept through boot' } })
    typed.setSelectionRange(4, 10)

    act(() => {
      useWorkspaceStore.getState().removeSession('source')
    })
    view.rerender(<EditorPane {...props([session('replacement')])} />)

    expect(useWorkspaceStore.getState().conversationGroups['p1']?.layout).toEqual({
      kind: 'leaf',
      paneId: 'g2',
    })
    expect(chat(view.container, 'source')).toBeNull()
    expect(chat(view.container, 'replacement')).toBe(typed)
    expect(typed.value).toBe('restart draft kept through boot')
    expect(typed.selectionStart).toBe(4)
    expect(typed.selectionEnd).toBe(10)
  })
})

it('starts the extension row at its first chat without an editor prefix', () => {
  const settings = props([session('source'), session('replacement')])
  const view = render(
    <HostContext.Provider
      value={{
        capabilities: { ...DESKTOP_CAPABILITIES, embeddedEditor: false, nativeBrowserViews: false },
        views: { PaneWorkbench: null, Probe: null },
      }}
    >
      <EditorPane {...settings} />
    </HostContext.Provider>
  )
  expect(view.container.querySelector('.workspace-pane-workbench')).toBeNull()
  expect(view.container.querySelector('.workspace-pane-gutter')).toBeNull()
  expect(view.container.querySelector('[data-editor-resize]')).toBeNull()
  expect(view.container.querySelector('.browser-box')).not.toBeNull()
  const row = view.container.querySelector<HTMLElement>('.conversation-scroller')
  expect(row?.scrollLeft).toBe(0)
})

it('keeps overlays and toast popups inside a host without native views', () => {
  const descriptor = Object.getOwnPropertyDescriptor(window, 'chorus')
  const visible = vi.fn(() => Promise.resolve({ stills: [] }))
  const open = vi.spyOn(window, 'open').mockReturnValue(null)
  Object.defineProperty(window, 'chorus', {
    configurable: true,
    value: { setWorkbenchVisible: visible },
  })
  const hook = renderHook(
    () => {
      useShellOverlay(true)
      return useToastWindow(true, () => undefined)
    },
    {
      wrapper: ({ children }) => (
        <HostContext.Provider
          value={{
            capabilities: {
              ...DESKTOP_CAPABILITIES,
              embeddedEditor: false,
              nativeBrowserViews: false,
            },
            views: { PaneWorkbench: null, Probe: null },
          }}
        >
          {children}
        </HostContext.Provider>
      ),
    }
  )
  try {
    expect(open).not.toHaveBeenCalled()
    expect(visible).not.toHaveBeenCalled()
  } finally {
    hook.unmount()
    open.mockRestore()
    if (descriptor === undefined) Reflect.deleteProperty(window, 'chorus')
    else Object.defineProperty(window, 'chorus', descriptor)
  }
})

describe('Workspace project shortcuts while Drive is open', () => {
  afterEach(() => {
    setRunningPlatform('darwin')
    useWorkspaceStore.setState({
      ...EMPTY_WORKSPACE,
      driveOpen: false,
      conversationGroups: {},
    })
  })

  it.each(['darwin', 'win32'] as const)(
    'guards hidden projects on %s while retaining the earlier global terminal shortcuts',
    (platform) => {
      setRunningPlatform(platform)
      const initial = {
        ...EMPTY_WORKSPACE,
        driveOpen: false,
        layout: { kind: 'leaf' as const, paneId: 'pane-1' },
        panes: { 'pane-1': { id: 'pane-1', tabs: ['p1', 'p2'], activeTabId: 'p1' } },
        focusedPaneId: 'pane-1',
        conversationGroups: { p1: twoColumns },
      }
      useWorkspaceStore.setState(initial)
      const close = vi.fn()
      const settings: ComponentProps<typeof Workspace> = {
        ...props([session('source'), session('replacement')]),
        sessions: [session('source'), session('replacement')],
        starting: false,
        onNewSession: () => undefined,
        onEnd: () => undefined,
        onCloseProject: close,
        closingProjects: [],
        onReorderSessions: () => undefined,
        onMoveProject: () => undefined,
        onDetachProject: () => undefined,
        profiles: [],
        installed: [],
        onChooseProjectProfile: () => Promise.resolve(),
        onRelocateProject: () => Promise.resolve(),
        onForgetProject: () => Promise.resolve(),
        onOpenProject: () => undefined,
        onOpenDecision: () => undefined,
        home: '/tmp',
        onChooseProfile: () => Promise.resolve(),
      }
      const view = render(
        <HostContext.Provider
          value={{
            capabilities: { ...DESKTOP_CAPABILITIES, nativeBrowserViews: false },
            views: { PaneWorkbench: null, Probe: null },
          }}
        >
          <Workspace {...settings} />
        </HostContext.Provider>
      )
      const primary = platform === 'darwin' ? { metaKey: true } : { ctrlKey: true }
      const press = (key: string, modifiers: KeyboardEventInit = {}): KeyboardEvent => {
        const event = new KeyboardEvent('keydown', {
          key,
          bubbles: true,
          cancelable: true,
          ...primary,
          ...modifiers,
        })
        act(() => {
          ;(document.activeElement ?? document).dispatchEvent(event)
        })
        return event
      }

      expect(press('w').defaultPrevented).toBe(true)
      expect(close).toHaveBeenCalledTimes(1)
      expect(close).toHaveBeenCalledWith('p1')
      expect(press('ArrowRight', { altKey: true, shiftKey: true }).defaultPrevented).toBe(true)
      expect(useWorkspaceStore.getState().panes['pane-1']?.tabs).toEqual(['p2', 'p1'])
      expect(press('\\').defaultPrevented).toBe(true)
      expect(Object.keys(useWorkspaceStore.getState().panes)).toHaveLength(2)
      act(() => {
        useWorkspaceStore.setState(initial)
      })
      const terminal = { ctrlKey: true, metaKey: false, shiftKey: true, code: 'Backquote' }
      expect(press('~', terminal).defaultPrevented).toBe(true)
      expect(useWorkspaceStore.getState().terminals['p1']?.tabs).toHaveLength(1)

      expect(view.container.querySelector('[data-rail-drive]')).toBeNull()
      act(() => {
        useWorkspaceStore.getState().showDrive()
      })
      expect(useWorkspaceStore.getState().driveOpen).toBe(true)
      expect(press('w').defaultPrevented).toBe(false)
      expect(press('\\').defaultPrevented).toBe(false)
      expect(press('ArrowRight', { altKey: true, shiftKey: true }).defaultPrevented).toBe(false)
      expect(close).toHaveBeenCalledTimes(1)
      expect(useWorkspaceStore.getState().panes['pane-1']?.tabs).toEqual(['p1', 'p2'])
      expect(Object.keys(useWorkspaceStore.getState().panes)).toHaveLength(1)
      press('~', terminal)
      expect(useWorkspaceStore.getState().terminals['p1']?.tabs).toHaveLength(1)

      expect(press('j', { shiftKey: true }).defaultPrevented).toBe(true)
      expect(useWorkspaceStore.getState().globalTerminal.open).toBe(true)
      const global = view.container.querySelector<HTMLElement>('.terminal-panel--global')
      if (global === null) throw new Error('missing global terminal')
      global.focus()
      const count = useWorkspaceStore.getState().globalTerminal.tabs.length
      press('~', terminal)
      expect(useWorkspaceStore.getState().globalTerminal.tabs).toHaveLength(count + 1)
      expect(useWorkspaceStore.getState().terminals['p1']?.tabs).toHaveLength(1)
      expect(useWorkspaceStore.getState().driveOpen).toBe(true)
    }
  )
})

describe('the project repository picker', () => {
  afterEach(() => {
    mocked.repos = null
    mocked.run = null
    mocked.repoRuns.clear()
    mocked.openSettings.mockClear()
    useWorkspaceStore.setState({ selectedRepos: {}, projectTerminals: {}, browserTabs: {} })
  })

  const tpa = (folder: string | undefined) => ({
    id: 'p1',
    name: 'TPA',
    root: '/code/tpa',
    ...(folder === undefined ? {} : { folder }),
    openConversations: 1,
    profileId: null,
    agentIds: null,
    notes: null,
    noteWidth: null,
    noteHeight: null,
    missing: false,
  })

  const twoRepos: ReposState = {
    shape: 'multi',
    reshaped: false,
    repos: [
      { id: '/code/tpa/mobile', name: 'mobile', branch: 'develop', changed: 0 },
      { id: '/code/tpa/web', name: 'web', branch: null, changed: null },
    ],
  }

  it('shows a restored target before discovery and follows external changes without taking focus', () => {
    useWorkspaceStore.setState({ selectedRepos: { p1: '/code/tpa/web' } })
    const settings = { ...props([]), projects: [tpa('local\u0000/code/tpa')] }
    const view = render(<EditorPane {...settings} />)
    expect(view.getByText('git.tabTitleFor web')).toBeTruthy()
    view.container.tabIndex = -1
    view.container.focus()

    mocked.repos = twoRepos
    view.rerender(<EditorPane {...settings} />)
    expect(view.container.querySelector('[data-git-repo]')?.getAttribute('data-git-repo')).toBe(
      '/code/tpa/web'
    )
    expect(view.getByText('git.tabTitleFor web')).toBeTruthy()
    expect(view.getByText('traffic.tabTitleFor web')).toBeTruthy()
    act(() => {
      useWorkspaceStore.getState().selectRepo('p1', '/code/tpa/mobile')
    })
    expect(view.getByText('git.tabTitleFor mobile')).toBeTruthy()
    expect(document.activeElement).toBe(view.container)
  })

  it('selects the first repository when none was chosen and persists the one chosen next', () => {
    mocked.repos = twoRepos
    const commit = vi.fn()
    const view = render(
      <EditorPane
        {...props([session('source')])}
        projects={[tpa('local\u0000/code/tpa')]}
        onCommitLayout={commit}
      />
    )
    expect(useWorkspaceStore.getState().selectedRepos).toEqual({ p1: '/code/tpa/mobile' })
    expect(view.getByText('git.tabTitleFor mobile')).toBeTruthy()
    expect(view.getByText('traffic.tabTitleFor mobile')).toBeTruthy()
    const box = view.getByRole('region', { name: 'project.repos.title' })
    expect(view.queryByRole('combobox')).toBeNull()
    expect(
      within(box)
        .getByRole('button', { name: /^mobile/ })
        .getAttribute('aria-pressed')
    ).toBe('true')
    fireEvent.click(within(box).getByRole('button', { name: /^web/ }))
    expect(useWorkspaceStore.getState().selectedRepos).toEqual({ p1: '/code/tpa/web' })
    expect(commit).toHaveBeenCalledTimes(2)
    expect(
      view.container.querySelector('[data-traffic-repo]')?.getAttribute('data-traffic-repo')
    ).toBe('/code/tpa/web')
    expect(
      view.getByRole('region', { name: 'project.repos.title' }).querySelectorAll('li')
    ).toHaveLength(2)
  })

  it('keeps each command and action on its own row when another repository is selected', () => {
    mocked.repos = twoRepos
    const commands = {
      version: 1 as const,
      defaultId: 'serve',
      commands: [
        { id: 'build', label: 'Build', command: 'pnpm build' },
        { id: 'serve', label: 'Serve web', command: 'pnpm dev' },
      ],
    }
    mocked.repoRuns.set('/code/tpa/web', {
      process: { kind: 'idle' },
      cleanupPending: false,
      commands,
      available: true,
    })
    mocked.repoRuns.set('/code/tpa/mobile', {
      process: { kind: 'idle' },
      cleanupPending: false,
      commands: null,
      available: true,
    })
    const commit = vi.fn()
    const view = render(
      <EditorPane
        {...props([session('source')])}
        projects={[tpa('local\u0000/code/tpa')]}
        onCommitLayout={commit}
      />
    )
    const box = view.getByRole('region', { name: 'project.repos.title' })
    expect(box.parentElement).toBe(view.container.querySelector('.git-box')?.parentElement)
    expect(box.nextElementSibling?.nextElementSibling?.classList.contains('git-box')).toBe(true)
    const fetchAll = within(box).getByRole('button', { name: 'git.overview.fetchAll' })
    expect(view.container.querySelector('.project-header .project-run')).toBeNull()
    expect(fetchAll.closest('.project-header')).toBeNull()
    expect(within(box).getByRole('button', { name: 'git.overview.syncAll' })).toBeTruthy()
    const rows = [...box.querySelectorAll<HTMLButtonElement>('.repository-row')]
    expect(rows).toHaveLength(2)
    const mobileRow = within(box).getByRole('listitem', { name: 'mobile' })
    const webRow = within(box).getByRole('listitem', { name: 'web' })
    const setup = within(mobileRow).getByRole('button', { name: 'run.setUp mobile' })
    const runWeb = within(webRow).getByRole('button', { name: 'run.run web' })
    expect(webRow.querySelector('code')?.textContent).toBe('pnpm dev')
    const web = within(webRow).getByRole('button', { name: /^web/ })
    fireEvent.click(web)
    expect(web.getAttribute('aria-pressed')).toBe('true')
    expect(view.getByText('git.tabTitleFor web')).toBeTruthy()
    expect(view.getByText('traffic.tabTitleFor web')).toBeTruthy()
    expect(
      view.container
        .querySelector('[data-traffic-repo="/code/tpa/web"]')
        ?.getAttribute('data-default-command')
    ).toBe('serve')
    expect(useWorkspaceStore.getState().selectedRepos['p1']).toBe('/code/tpa/web')
    fireEvent.click(web)
    expect(commit).toHaveBeenCalledTimes(2)
    fireEvent.click(view.getByRole('button', { name: 'traffic.all' }))
    fireEvent.click(setup)
    expect(mocked.openSettings).toHaveBeenCalledExactlyOnceWith('/code/tpa/mobile', 'command')
    expect(view.getByText('traffic.tabTitleAll')).toBeTruthy()
    expect(rows[0]?.getAttribute('aria-pressed')).toBe('true')
    expect(web.getAttribute('aria-pressed')).toBe('false')
    expect(within(webRow).getByRole('button', { name: 'run.run web' })).toBe(runWeb)
    fireEvent.click(
      within(webRow).getByRole('button', { name: 'project.repos.editSettingsFor web' })
    )
    expect(mocked.openSettings).toHaveBeenLastCalledWith('/code/tpa/web', 'capture')
    expect(web.getAttribute('aria-pressed')).toBe('true')
    expect(view.getByText('traffic.tabTitleAll')).toBeTruthy()
  })

  it('opens Capture on the first Edit click for another repository while Traffic is loading', async () => {
    const mobile = '/code/tpa/mobile'
    const web = '/code/tpa/web'
    mocked.repos = twoRepos
    useWorkspaceStore.setState({ selectedRepos: { p1: mobile } })
    const pending = new Promise<never>(() => undefined)
    const attachTraffic = vi.fn<typeof window.chorus.attachTraffic>(() => pending)
    const original = window.chorus
    const real = await vi.importActual<typeof TrafficPanelModule>('../TrafficPanel.js')
    vi.mocked(TrafficPanel).mockImplementation(real.TrafficPanel)
    vi.stubGlobal('chorus', {
      ...original,
      onTraffic: () => () => undefined,
      attachTraffic,
      readTrafficLegacy: () => pending,
      setWorkbenchVisible: () => Promise.resolve({ ok: true, stills: [] }),
    } satisfies Partial<typeof window.chorus>)

    try {
      const view = render(
        <StrictMode>
          <EditorPane {...props([])} projects={[tpa('local\u0000/code/tpa')]} />
        </StrictMode>
      )
      expect(view.queryByRole('dialog')).toBeNull()
      fireEvent.click(view.getByRole('button', { name: 'project.repos.editSettingsFor web' }))
      const dialog = view.getByRole('dialog', { name: 'project.repos.settingsTitle web' })
      expect(within(dialog).getByRole('tab', { selected: true }).textContent).toBe(
        'project.repos.captureTab'
      )
      expect(useWorkspaceStore.getState().selectedRepos['p1']).toBe(web)
      expect(attachTraffic).toHaveBeenCalledWith({ projectId: 'p1', repo: web })
      fireEvent.click(within(dialog).getByRole('button', { name: 'workspace.close' }))
      expect(view.queryByRole('dialog')).toBeNull()
    } finally {
      cleanup()
      vi.mocked(TrafficPanel).mockReset()
      vi.stubGlobal('chorus', original)
    }
  })

  it('runs the displayed command and stops it on the clicked row without changing selection', async () => {
    const mobile = '/code/tpa/mobile'
    const web = '/code/tpa/web'
    const build = { id: 'build', label: 'Build', command: 'pnpm build' }
    const serve = { id: 'serve', label: 'Serve', command: 'pnpm dev' }
    const webState: RunState = {
      available: true,
      cleanupPending: false,
      process: { kind: 'idle' },
      commands: { version: 1, defaultId: serve.id, commands: [build, serve] },
    }
    mocked.repos = twoRepos
    mocked.repoRuns.set(web, webState)
    useWorkspaceStore.setState({ selectedRepos: { p1: mobile } })
    const original = window.chorus
    const startRun = vi.fn().mockResolvedValue(webState)
    const stopRun = vi.fn().mockResolvedValue(webState)
    vi.stubGlobal('chorus', { ...original, startRun, stopRun })
    try {
      const settings = { ...props([]), projects: [tpa('local\u0000/code/tpa')] }
      const view = render(<EditorPane {...settings} />)
      const row = within(view.getByRole('listitem', { name: 'web' }))
      fireEvent.click(row.getByRole('button', { name: 'run.run web' }))
      await act(() => Promise.resolve())
      expect(startRun).toHaveBeenCalledExactlyOnceWith({
        projectId: 'p1',
        repo: web,
        commandId: 'serve',
      })
      expect(useWorkspaceStore.getState().selectedRepos['p1']).toBe(mobile)

      mocked.repoRuns.set(web, {
        ...webState,
        process: { kind: 'running', token: 1, active: serve, pgid: 42 },
      })
      view.rerender(<EditorPane {...settings} />)
      fireEvent.click(row.getByRole('button', { name: 'run.stop web' }))
      await act(() => Promise.resolve())
      expect(stopRun).toHaveBeenCalledExactlyOnceWith({ projectId: 'p1', repo: web })
      expect(useWorkspaceStore.getState().selectedRepos['p1']).toBe(mobile)
      expect(view.getByText('git.tabTitleFor mobile')).toBeTruthy()
    } finally {
      vi.stubGlobal('chorus', original)
    }
  })

  it('keeps the run control in the header for a project without a repository box', () => {
    mocked.repos = { shape: 'single', reshaped: false, repos: [] }
    const view = render(<EditorPane {...props([])} projects={[tpa('local\u0000/code/tpa')]} />)
    expect(view.queryByRole('region', { name: 'project.repos.title' })).toBeNull()
    expect(view.container.querySelector('.project-header .project-run')).toBeTruthy()
  })

  it('groups a worktree with its main checkout and offers exactly one root row', () => {
    mocked.repos = {
      shape: 'single',
      reshaped: false,
      repos: [
        { id: '/code/tpa', name: 'tpa', branch: 'main', changed: 0, worktreeOf: null },
        { id: '/code/tpa/.wt/x', name: 'x', branch: 'x', changed: 0, worktreeOf: '/code/tpa' },
      ],
    }
    useWorkspaceStore.setState({ selectedRepos: { p1: '/code/tpa/.wt/x' } })
    const view = render(
      <EditorPane {...props([session('source')])} projects={[tpa('local\u0000/code/tpa')]} />
    )
    const box = view.getByRole('region', { name: 'project.repos.title' })
    expect(box.querySelectorAll('.repository-row')).toHaveLength(2)
    expect(within(box).getByRole('button', { name: /^x/ }).getAttribute('aria-pressed')).toBe(
      'true'
    )
    fireEvent.click(within(box).getByRole('button', { name: /^tpa/ }))
    expect(useWorkspaceStore.getState().selectedRepos).toEqual({})
    expect(view.getByText('git.tabTitleFor tpa')).toBeTruthy()
    const root = box.querySelector<HTMLButtonElement>('[aria-pressed="true"]')
    expect(root?.title).toBe('/code/tpa')
    expect(box.querySelector('[data-worktree="true"]')?.getAttribute('title')).toBe(
      '/code/tpa/.wt/x'
    )
  })

  it('keeps an unavailable repo visible until the user chooses another repository', () => {
    mocked.repos = twoRepos
    useWorkspaceStore.setState({ selectedRepos: { p1: '/code/tpa/online' } })
    const view = render(
      <EditorPane {...props([session('source')])} projects={[tpa('local\u0000/code/tpa')]} />
    )
    const box = view.getByRole('region', { name: 'project.repos.title' })
    const missing = within(box).getByRole('listitem', { name: 'online' })
    expect(missing.textContent).toContain('project.repos.missing')
    const row = within(missing).getByRole('button', { name: /^online/ })
    expect(row.hasAttribute('disabled')).toBe(true)
    fireEvent.click(row)
    expect(useWorkspaceStore.getState().selectedRepos).toEqual({ p1: '/code/tpa/online' })
    fireEvent.click(within(box).getByRole('button', { name: /^mobile/ }))
    expect(useWorkspaceStore.getState().selectedRepos).toEqual({ p1: '/code/tpa/mobile' })
  })

  it('displays a read-only roster when the engine does not name folders', () => {
    mocked.repos = twoRepos
    useWorkspaceStore.setState({ selectedRepos: { p1: '/code/tpa/mobile' } })
    const view = render(<EditorPane {...props([session('source')])} projects={[tpa(undefined)]} />)
    const box = view.getByRole('region', { name: 'project.repos.title' })
    expect(
      within(box)
        .getByRole('button', { name: /^mobile/ })
        .hasAttribute('disabled')
    ).toBe(true)
    expect(view.getByText('git.tabTitle')).toBeTruthy()
    expect(within(box).getByText('project.repos.readOnly')).toBeTruthy()
    expect(within(box).queryByRole('button', { name: 'git.overview.fetchAll' })).toBeNull()
  })

  it('keeps Traffic All visibly distinct from the selected repository', () => {
    mocked.repos = twoRepos
    useWorkspaceStore.setState({ selectedRepos: { p1: '/code/tpa/web' } })
    const view = render(
      <EditorPane {...props([session('source')])} projects={[tpa('local\u0000/code/tpa')]} />
    )
    fireEvent.click(view.getByRole('button', { name: 'traffic.all' }))
    expect(view.getByText('traffic.tabTitleAll')).toBeTruthy()
    expect(view.getByText('git.tabTitleFor web')).toBeTruthy()
  })

  it('open a child’s saved shell only on an engine that can place it', () => {
    mocked.run = {
      process: { kind: 'idle' },
      cleanupPending: false,
      commands: null,
      available: true,
    }
    useWorkspaceStore.setState({
      projectTerminals: {
        p1: { width: 480, shells: [{ id: 'main' }, { id: 'child', repo: '/code/tpa/mobile' }] },
      },
    })
    const older = render(<EditorPane {...props([session('source')])} projects={[tpa(undefined)]} />)
    expect(older.container.querySelector('[data-shells]')?.getAttribute('data-shells')).toBe('main')
    older.unmount()
    const current = render(
      <EditorPane {...props([session('source')])} projects={[tpa('local\u0000/code/tpa')]} />
    )
    expect(current.container.querySelector('[data-shells]')?.getAttribute('data-shells')).toBe(
      'main,child'
    )
  })

  it('keeps the Browser on its tabs when the repository changes, and opens, focuses and closes tabs', () => {
    mocked.repos = twoRepos
    useWorkspaceStore.setState({ selectedRepos: { p1: '/code/tpa/mobile' } })
    const original = window.chorus
    const closeBrowserTab = vi.fn(() => Promise.resolve({ ok: true as const }))
    vi.stubGlobal('chorus', { ...original, closeBrowserTab })
    try {
      const settings = { ...props([session('source')]), projects: [tpa('local\u0000/code/tpa')] }
      const view = render(<EditorPane {...settings} />)
      const click = (selector: string): void => {
        const target = view.container.querySelector(`[data-active="true"] ${selector}`)
        if (target === null) throw new Error(`nothing matches ${selector}`)
        fireEvent.click(target)
      }
      const mounted = (): string[] =>
        [...view.container.querySelectorAll('[data-browser-tab]')].map(
          (each) =>
            `${each.getAttribute('data-browser-tab') ?? ''}:${each.getAttribute('data-active') ?? ''}`
        )
      const first = useWorkspaceStore.getState().browserTabs['p1']?.tabs[0]?.id ?? ''
      expect(first).not.toBe('')
      expect(mounted()).toEqual([`${first}:true`])
      act(() => {
        useWorkspaceStore.getState().selectRepo('p1', '/code/tpa/web')
      })
      expect(mounted()).toEqual([`${first}:true`])
      click('[data-new-tab]')
      const second = useWorkspaceStore.getState().browserTabs['p1']?.activeId ?? ''
      expect(second).not.toBe(first)
      expect(mounted()).toEqual([`${first}:false`, `${second}:true`])
      click(`[data-focus-tab="${first}"]`)
      expect(mounted()).toEqual([`${first}:true`, `${second}:false`])
      click(`[data-close-tab="${first}"]`)
      expect(closeBrowserTab).toHaveBeenCalledExactlyOnceWith({ projectId: 'p1', tab: first })
      expect(mounted()).toEqual([`${second}:true`])
      expect(useWorkspaceStore.getState().browserTabs['p1']?.tabs.map((tab) => tab.id)).toEqual([
        second,
      ])
    } finally {
      vi.stubGlobal('chorus', original)
    }
  })
})
