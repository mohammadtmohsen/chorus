import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal, flushSync } from 'react-dom'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import {
  BOX_WIDTH,
  DEVTOOLS_WIDTH,
  EDITOR_WIDTH,
  GIT_WIDTH,
  TRAFFIC_WIDTH,
  type BrowserTab,
  type WorkspaceLayoutNode,
} from '../../../shared/workspace-layout.js'
import type { SessionInfo } from '../Session.js'
import { BrowserPanel } from '../BrowserPanel.js'
import { DevtoolsPanel } from '../DevtoolsPanel.js'
import type { RepositorySettingsTab } from '../RepositorySettingsDialog.js'
import { RepositoryPanel } from '../RepositoryPanel.js'
import { canStopRun } from '../run-status.js'
import { GitPanel } from '../GitPanel.js'
import { BrowserScreencast } from '../BrowserScreencast.js'
import type { BrowserResponse } from '../../../shared/browser-ipc.js'
import { ProjectTerminalPane } from '../ProjectTerminalPane.js'
import { TrafficAll } from '../TrafficAll.js'
import { TrafficPanel, type TrafficTerminalOption } from '../TrafficPanel.js'
import type { TrafficStream } from '../traffic-stream.js'
import type { WorkbenchGeometry } from '../host-views.js'
import { useHostEnvironment } from '../host-context.js'
import { rowWheelDistance } from '../host-resources.js'
import { ConversationTree } from './ConversationTree.js'
import { ProjectNotes } from './ProjectNotes.js'
import type { NoteSize } from '../noteSize.js'
import { useConversationDrag } from './useConversationDrag.js'
import type { ProjectInfo } from './session-row.js'
import type { ActiveTabDrag } from './useTabDrag.js'
import {
  clampActivityBar,
  clampEditorWidth,
  columnWidths,
  columnsOf,
  editorViewport,
  editorWidthIn,
  leafPaneIds,
  projectTerminalMinimum,
  projectTerminalWidth,
  ROW_DIVIDER_WIDTH,
  ROW_EDGE_INSET,
  browserUnit,
} from './layout.js'
import {
  useCollapsedBrowsers,
  useConsoleWidth,
  useRepositoryWidth,
  useBrowserTabs,
  useConversationGroups,
  useDevtoolsPanel,
  useEditorWidthFraction,
  useGitPanel,
  usePane,
  useProjectRepos,
  useProjectRuns,
  useProjectTerminalPane,
  useRowScroll,
  useRowScrollOffset,
  useTrafficPanel,
  useWorkspaceActions,
} from './hooks.js'
import { PaneTabStrip } from './PaneTabStrip.js'
import {
  routeRowWheel,
  startEditorResize,
  startRowPush,
  stepEditorResize,
  stepRow,
  type RowWidths,
} from './row-drag.js'
import { useWorkspaceStore } from './store.js'

const COLLAPSED_BROWSER_WIDTH = 100
const COLLAPSED_TOOL_WIDTH = 100

function EditorResizeDivider(props: {
  readonly projectId: string
  readonly width: number
  readonly windowWidth: number
  readonly onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void
  readonly onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void
  readonly onKeyUp: (event: ReactKeyboardEvent<HTMLDivElement>) => void
  readonly onReset: () => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const offset = useRowScrollOffset(props.projectId)
  const width = clampEditorWidth(props.width - offset, props.windowWidth)
  return (
    <div
      className="conversation-sash"
      data-editor-resize
      style={{ flexBasis: `${String(ROW_DIVIDER_WIDTH)}px` }}
      role="separator"
      aria-orientation="vertical"
      aria-label={t('workspace.resizeEditor')}
      aria-valuemin={Math.min(EDITOR_WIDTH.min, props.windowWidth)}
      aria-valuemax={Math.floor(props.windowWidth * EDITOR_WIDTH.maxFraction)}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={props.onPointerDown}
      onKeyDown={props.onKeyDown}
      onKeyUp={props.onKeyUp}
      onDoubleClick={props.onReset}
    />
  )
}

export interface LayoutViewProps {
  readonly webTabsPaneId?: string | null
  readonly webShowing?: boolean
  readonly node: WorkspaceLayoutNode
  readonly path: readonly number[]
  readonly sessions: ReadonlyMap<string, SessionInfo>
  readonly focusedPaneId: string | null
  readonly drag: ActiveTabDrag | null
  readonly onTabPointerDown: (
    conversationId: string,
    title: string,
    paneId: string | null,
    event: ReactPointerEvent<HTMLElement>
  ) => void
  readonly consumeSuppressedClick: () => boolean
  /** Starts a conversation in one named project — the `+` inside a pane. */
  readonly onStartInProject: (projectId: string) => void
  /** Ends one conversation — the × on its tab. Opens `App`'s confirmation. */
  readonly onEndConversation: (conversationId: string) => void
  readonly onActivate: (paneId: string, conversationId: string) => void
  readonly onFocus: (paneId: string) => void
  readonly onClose: (paneId: string, projectId: string) => void
  readonly closingProjects?: readonly string[]
  readonly onReorder: (paneId: string, fromIndex: number, slotBefore: number) => void
  readonly onRename: (conversationId: string, title: string) => void
  /**
   * Every project, because a tab is a project and now says so.
   *
   * The strip had only the session map, so it named a tab with its project's
   * newest conversation — the one string it could reach. That read correctly
   * while a conversation defaulted to its folder's name and became wrong the
   * moment either could be renamed.
   */
  readonly projects: readonly ProjectInfo[]
  /** Names the project. The folder it points at is never touched. */
  readonly onRenameProject: (projectId: string, name: string) => void
  /** Writes the project's scratchpad. Debounced by the pad, not here. */
  readonly onSetProjectNotes: (projectId: string, notes: string) => void
  readonly onSetProjectNoteSize: (projectId: string, size: NoteSize) => void
  readonly onSendProjectNoteSelection: (conversationId: string, text: string) => void
  readonly onCommitLayout: () => void
  readonly renderSession: (
    session: SessionInfo,
    focused: boolean,
    paneId: string
  ) => React.ReactNode
  readonly trafficTerminals: readonly TrafficTerminalOption[]
}

function repoLabel(repo: string): string {
  const parts = repo.split(repo.startsWith('/') ? '/' : /[/\\]/).filter((part) => part !== '')
  return parts.at(-1) ?? repo
}

export function EditorPane(
  props: LayoutViewProps & { readonly paneId: string }
): React.JSX.Element {
  const {
    capabilities,
    views: { PaneWorkbench },
  } = useHostEnvironment()
  const embeddedEditor = capabilities.embeddedEditor
  const { t } = useTranslation()
  const webShowing =
    (capabilities.nativeBrowserViews || capabilities.drive) && props.webShowing === true
  const pane = usePane(props.paneId)
  /*
   * The workbench failure message moved down into `PaneWorkbench`, which holds
   * one per project. It was held here, per pane, on the reasoning that "one
   * project failing to open a surface says nothing about the other three" — and
   * that argument was right about panes and wrong about tabs, because a pane now
   * has a surface per open project and a single slot could only ever name one of
   * them.
   */
  /*
   * A tab names a project; what gets rendered is one conversation inside it.
   *
   * The pointer is stored per project and the fallback is the newest — in that
   * order, and the order is the point. A stored pointer alone would blank the
   * pane when the conversation it names ends; a derived newest alone cannot
   * express "show me the older one", which is the whole reason the dock exists.
   * Together, the pointer decides and the list heals it.
   */
  const projectId = pane?.activeTabId ?? null
  const visibleProjectId = projectId !== null && !webShowing ? projectId : null
  const startedProjects = useWorkspaceStore((state) => state.startedProjects)
  const markProjectStarted = useWorkspaceStore((state) => state.markProjectStarted)
  useEffect(() => {
    if (visibleProjectId !== null) markProjectStarted(visibleProjectId)
  }, [visibleProjectId, markProjectStarted])
  /* The row the pad is drawn from — its text and the box it is read in, which
     travel together precisely so they cannot be one refresh apart. */
  const note = props.projects.find((project) => project.id === projectId)
  const selectedRepos = useWorkspaceStore((state) => state.selectedRepos)
  const reposSelectable = (id: string): boolean =>
    embeddedEditor &&
    props.projects.some((project) => project.id === id && project.folder !== undefined)
  const repoOf = (id: string): string | undefined =>
    reposSelectable(id) ? selectedRepos[id] : undefined
  const repo = projectId === null ? undefined : repoOf(projectId)
  const selectable = projectId !== null && reposSelectable(projectId)
  const ownRepo =
    note?.folder === undefined ? null : note.folder.slice(note.folder.indexOf('\u0000') + 1)
  const browserTabs = useBrowserTabs()
  const tabsOf = (id: string): readonly BrowserTab[] => browserTabs[id]?.tabs ?? []
  const activeTabOf = (id: string): string | undefined => {
    const tabs = browserTabs[id]
    return tabs?.activeId ?? tabs?.tabs[0]?.id
  }
  const shownTab = projectId === null ? undefined : activeTabOf(projectId)
  const [loadedTabs, setLoadedTabs] = useState<Readonly<Record<string, readonly string[]>>>({})
  const [freshTabs, setFreshTabs] = useState<ReadonlySet<string>>(() => new Set())
  const [pendingAddresses, setPendingAddresses] = useState<Readonly<Record<string, string>>>({})
  useEffect(() => {
    if (projectId === null || shownTab === undefined) return
    setLoadedTabs((current) =>
      current[projectId]?.includes(shownTab) === true
        ? current
        : { ...current, [projectId]: [...(current[projectId] ?? []), shownTab] }
    )
  }, [projectId, shownTab])
  const mountedTabsOf = (id: string): readonly BrowserTab[] => {
    const loaded = loadedTabs[id] ?? []
    const shown = id === projectId ? shownTab : undefined
    return tabsOf(id).filter((tab) => tab.id === shown || loaded.includes(tab.id))
  }
  const content = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const trafficBox = useRef<HTMLElement>(null)
  const gitBox = useRef<HTMLElement>(null)
  const terminalBox = useRef<HTMLElement>(null)
  const devtoolsBox = useRef<HTMLElement>(null)
  const websiteBox = useRef<HTMLElement>(null)
  const [runHost, setRunHost] = useState<HTMLDivElement | null>(null)
  const settingsRef = useRef<((tab: RepositorySettingsTab) => void) | null>(null)
  const [commandSaving, setCommandSaving] = useState(false)
  const activityBar = useRef<HTMLDivElement>(null)
  const [paneWidth, setPaneWidth] = useState(0)
  const [rowWidth, setRowWidth] = useState(0)
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth)
  const [activityBars, setActivityBars] = useState<Readonly<Record<string, number>>>({})
  const collapsedBrowsers = useCollapsedBrowsers()
  const collapsedWebsites = useWorkspaceStore((state) => state.collapsedWebsites)
  const devtoolsPanels = useWorkspaceStore((state) => state.devtoolsPanels)
  const [browserLinks, setBrowserLinks] = useState<
    Record<string, { attachment: BrowserResponse<'browser:attach'> | null; revision: number }>
  >({})
  const reportBrowserAttached = useCallback(
    (unit: string, attachment: BrowserResponse<'browser:attach'> | null): void => {
      setBrowserLinks((current) => ({
        ...current,
        [unit]: {
          attachment,
          revision: (current[unit]?.revision ?? 0) + (attachment === null ? 0 : 1),
        },
      }))
    },
    []
  )
  const hasPane = pane !== undefined
  useLayoutEffect(() => {
    const element = content.current
    if (element === null) return undefined
    const measureWidth = (): void => {
      setPaneWidth(element.clientWidth)
      setRowWidth(scroller.current?.clientWidth ?? 0)
      setWindowWidth(window.innerWidth)
    }
    measureWidth()
    const observer = new ResizeObserver(measureWidth)
    observer.observe(element)
    if (scroller.current !== null) observer.observe(scroller.current)
    window.addEventListener('resize', measureWidth)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', measureWidth)
    }
  }, [hasPane])
  const editorFraction = useEditorWidthFraction(projectId)
  const editorCapacity = embeddedEditor ? clampEditorWidth(windowWidth, windowWidth) : 0
  const barWidth =
    !embeddedEditor || projectId === null
      ? 0
      : clampActivityBar(activityBars[projectId] ?? 0, editorCapacity, paneWidth)
  const gutterWidth = embeddedEditor ? ROW_EDGE_INSET + barWidth : 0
  const availableWidth = rowWidth > 0 ? rowWidth + gutterWidth : paneWidth || windowWidth
  const editorWidth = embeddedEditor
    ? editorWidthIn(windowWidth, editorFraction, availableWidth)
    : 0
  const rowOrigin = editorCapacity - editorWidth
  const bodyWidth = Math.max(0, editorCapacity - gutterWidth)
  const geometry = useCallback((host: HTMLElement): WorkbenchGeometry | null => {
    const bar = activityBar.current
    const row = scroller.current
    if (bar === null || row === null) return null
    return editorViewport(
      bar.getBoundingClientRect(),
      host.getBoundingClientRect(),
      row.getBoundingClientRect()
    )
  }, [])
  const recordActivityBar = useCallback((id: string, width: number) => {
    setActivityBars((current) => (current[id] === width ? current : { ...current, [id]: width }))
  }, [])
  const revealRow = (id: string): void => {
    if (id !== projectId) return
    markRowTouched(id)
    const row = scroller.current
    if (row !== null) row.scrollLeft = 0
  }
  const scrollRow = (id: string, delta: number): void => {
    if (id !== projectId) return
    markRowTouched(id)
    const row = scroller.current
    if (row !== null) row.scrollLeft += rowWheelDistance(delta)
  }
  const revealInRow = (box: Element | null): void => {
    const row = scroller.current
    if (row === null || box === null) return
    const shown = row.getBoundingClientRect()
    const placed = box.getBoundingClientRect()
    if (placed.left >= shown.left && placed.right <= shown.right) return
    row.scrollLeft += placed.left - shown.left
  }
  const arrangement = useConversationGroups(projectId)
  const traffic = useTrafficPanel(projectId)
  const [liveUnits, setLiveUnits] = useState<Readonly<Record<string, boolean>>>({})
  const trafficUnit = projectId === null ? null : browserUnit(projectId, repo)
  const trafficLive = trafficUnit !== null && liveUnits[trafficUnit] === true
  const reportLive = useMemo(
    () =>
      trafficUnit === null
        ? undefined
        : (live: boolean): void => {
            setLiveUnits((current) =>
              current[trafficUnit] === live ? current : { ...current, [trafficUnit]: live }
            )
          },
    [trafficUnit]
  )
  const repos = useProjectRepos(embeddedEditor ? projectId : null)
  const units = useMemo(
    () =>
      (repos?.repos ?? []).map((each) => ({
        ...each,
        repo: each.id === ownRepo ? undefined : each.id,
      })),
    [ownRepo, repos]
  )
  const runTargets = useMemo(
    () => (selectable ? [repo, undefined, ...units.map((unit) => unit.repo)] : [undefined]),
    [repo, selectable, units]
  )
  const runs = useProjectRuns(projectId, runTargets, selectable)
  const run = runs.get(repo) ?? null
  const hasRepositoryScope = units.length > 0 || repo !== undefined
  const hasLiveRepo =
    selectable &&
    Array.from(runs).some(([target, state]) => target !== undefined && canStopRun(state))
  const showRepositoryBox = embeddedEditor && (hasRepositoryScope || hasLiveRepo)
  const overviewUnits = selectable && units.length > 1 ? units : null
  const scopeName =
    units.find((unit) => unit.repo === repo)?.name ??
    (repo === undefined ? (note?.name ?? '') : repoLabel(repo))
  const [gitRevision, setGitRevision] = useState(0)
  const [trafficAll, setTrafficAll] = useState<Readonly<Record<string, boolean>>>({})
  const [panelStream, setPanelStream] = useState<{
    readonly repo: string | undefined
    readonly stream: TrafficStream
  } | null>(null)
  const sharePanelStream = useMemo(
    () =>
      (stream: TrafficStream): void => {
        setPanelStream({ repo, stream })
      },
    [repo]
  )
  const allShown = projectId !== null && overviewUnits !== null && trafficAll[projectId] === true
  const repoNames = useMemo(
    () => new Map((repos?.repos ?? []).map((each) => [each.id, each.name])),
    [repos]
  )
  const terminalPane = useProjectTerminalPane(projectId)
  const devtools = useDevtoolsPanel(projectId)
  const git = useGitPanel(projectId)
  const terminalShown = run !== null && (run.available || run.process.kind !== 'idle')
  const terminalMinimum = projectTerminalMinimum(terminalPane.shells.length)
  const trafficCollapsed = traffic.collapsed === true
  const terminalCollapsed = terminalPane.collapsed === true
  const devtoolsCollapsed = devtools.collapsed
  const gitCollapsed = git.collapsed
  const gitWidth = gitCollapsed ? COLLAPSED_TOOL_WIDTH : Math.max(git.width, GIT_WIDTH.min)
  const trafficWidth = trafficCollapsed
    ? COLLAPSED_TOOL_WIDTH
    : Math.max(traffic.width, TRAFFIC_WIDTH.min)
  const terminalWidth = terminalCollapsed
    ? COLLAPSED_TOOL_WIDTH
    : projectTerminalWidth(terminalPane)
  const consoleWidth = useConsoleWidth(projectId)
  const repositoryWidth = useRepositoryWidth(projectId)
  const devtoolsWidth = devtoolsCollapsed
    ? COLLAPSED_TOOL_WIDTH
    : Math.max(devtools.width, DEVTOOLS_WIDTH.min)
  const browserCollapsed = projectId !== null && collapsedBrowsers[projectId] === true
  const websiteCollapsed = projectId !== null && collapsedWebsites[projectId] === true
  const trafficBodyId = useId()
  const gitBodyId = useId()
  const markRowTouched = useRowScroll(scroller, projectId, run !== null, hasPane, rowOrigin)
  useEffect(() => {
    const row = scroller.current
    if (row === null) return undefined
    return routeRowWheel(row, props.paneId, () => {
      if (projectId !== null) markRowTouched(projectId)
    })
  }, [hasPane, props.paneId, projectId, markRowTouched])
  const widths = arrangement === undefined ? [] : columnWidths(arrangement)
  const focusedConversationGroupId = arrangement?.focusedPaneId ?? null
  const activeConversationId =
    focusedConversationGroupId === null
      ? null
      : (arrangement?.panes[focusedConversationGroupId]?.activeTabId ?? null)
  const {
    setConversationSizes,
    equalizeConversationBranch,
    moveConversationBox,
    setConversationWidths,
    resetProjectWidths,
    setEditorWidthFraction,
    setConsoleWidth,
    setRepositoryWidth,
    setDevtoolsWidth,
    setDevtoolsCollapsed,
    setGitWidth,
    setGitCollapsed,
    setGitTab,
    setRowScroll,
    setTrafficWidth,
    setProjectTerminalWidth,
    setTrafficCollapsed,
    setProjectTerminalCollapsed,
    setBrowserCollapsed,
    setWebsiteCollapsed,
    addProjectShell,
    removeProjectShell,
    selectRepo,
    openBrowserTab,
    closeBrowserTab,
    focusBrowserTab,
    setBrowserTabTitle,
  } = useWorkspaceActions()
  const commitLayout = props.onCommitLayout
  const chooseRepo = (id: string, next: string | null): void => {
    selectRepo(id, next)
    commitLayout()
  }
  const firstRepo =
    selectable && repo === undefined && !units.some((unit) => unit.repo === undefined)
      ? (units[0]?.repo ?? null)
      : null
  useEffect(() => {
    if (projectId === null || firstRepo === null) return
    selectRepo(projectId, firstRepo)
    commitLayout()
  }, [projectId, firstRepo, selectRepo, commitLayout])
  const needsFirstTab =
    projectId !== null && !capabilities.streamedBrowser && tabsOf(projectId).length === 0
  useEffect(() => {
    if (projectId === null || !needsFirstTab) return
    openBrowserTab(projectId)
    commitLayout()
  }, [projectId, needsFirstTab, openBrowserTab, commitLayout])
  const focusTab = (id: string, tab: string): void => {
    focusBrowserTab(id, tab)
    commitLayout()
  }
  const closeTab = (id: string, tab: string): void => {
    closeBrowserTab(id, tab)
    setLoadedTabs((current) => ({
      ...current,
      [id]: (current[id] ?? []).filter((each) => each !== tab),
    }))
    commitLayout()
    window.chorus.closeBrowserTab({ projectId: id, tab }).catch(() => undefined)
  }
  const newTab = (id: string): void => {
    const tab = openBrowserTab(id)
    if (tab === null) return
    setFreshTabs((current) => new Set(current).add(tab))
    commitLayout()
  }
  const setDevtools = (id: string, collapsed: boolean): void => {
    markRowTouched(id)
    flushSync(() => {
      setDevtoolsCollapsed(id, collapsed)
    })
    if (!collapsed && id === projectId) revealInRow(devtoolsBox.current)
    commitLayout()
  }
  const revealWebsite = (id: string): void => {
    if (!capabilities.streamedBrowser || id !== projectId) return
    markRowTouched(id)
    if (collapsedWebsites[id] === true) {
      flushSync(() => {
        setWebsiteCollapsed(id, false)
      })
      commitLayout()
    }
    revealInRow(websiteBox.current)
    websiteBox.current
      ?.querySelector<HTMLTextAreaElement>('.website-panel:not([hidden]) .website-editor')
      ?.focus({ preventScroll: true })
  }
  /*
   * One drag per pane, not one per app. A conversation cannot leave its project
   * and a project's boxes live in exactly one pane, so there is nothing for a
   * shared instance to coordinate — and per-pane state means dragging in one
   * pane re-renders only that pane.
   */
  const conversationDrag = useConversationDrag({
    projectId,
    onMove: (boxId, targetGroupId, direction) => {
      if (projectId === null) return
      moveConversationBox(projectId, boxId, targetGroupId, direction)
      commitLayout()
    },
  })
  const applyRow = (id: string) => (row: RowWidths) => {
    setConversationWidths(id, row.boxes)
    if (row.git !== null) setGitWidth(id, row.git)
    if (row.repos !== null) setRepositoryWidth(id, row.repos)
    if (row.traffic !== null) setTrafficWidth(id, row.traffic)
    if (row.terminal !== null) setProjectTerminalWidth(id, row.terminal)
    if (row.console !== null) setConsoleWidth(id, row.console)
    if (row.devtools !== null) setDevtoolsWidth(id, row.devtools)
  }
  const pushRow = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (projectId === null) return
    startRowPush(event, applyRow(projectId), commitLayout)
  }
  const applyEditorWidth = (width: number): void => {
    if (!embeddedEditor || projectId === null || windowWidth <= 0) return
    setEditorWidthFraction(projectId, width / windowWidth)
    setRowScroll(projectId, 0)
    if (scroller.current !== null) scroller.current.scrollLeft = editorCapacity - width
  }
  const visibleEditorWidth = (): number =>
    clampEditorWidth(editorCapacity - (scroller.current?.scrollLeft ?? rowOrigin), windowWidth)
  const resizeEditor = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (projectId === null || event.button !== 0) return
    markRowTouched(projectId)
    startEditorResize(event, visibleEditorWidth(), windowWidth, applyEditorWidth, commitLayout)
  }
  const nudgeEditor = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    stepEditorResize(event, visibleEditorWidth(), windowWidth, (width) => {
      if (projectId !== null) markRowTouched(projectId)
      applyEditorWidth(width)
    })
  }
  const commitEditorNudge = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) commitLayout()
  }
  const nudgeRow = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (projectId === null) return
    stepRow(event, applyRow(projectId))
  }
  const commitNudge = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') commitLayout()
  }
  const resetWidths = (): void => {
    if (projectId === null) return
    markRowTouched(projectId)
    flushSync(() => {
      resetProjectWidths(projectId)
      setRowScroll(projectId, 0)
    })
    if (scroller.current !== null) {
      scroller.current.scrollLeft = embeddedEditor
        ? editorCapacity - editorWidthIn(windowWidth, undefined, availableWidth)
        : 0
    }
    commitLayout()
  }
  const addShell = (id: string, repo?: string): string => {
    setProjectTerminalCollapsed(id, false)
    const shell = addProjectShell(id, repo)
    commitLayout()
    return shell
  }
  const removeShell = (id: string, shellId: string): void => {
    removeProjectShell(id, shellId)
    commitLayout()
  }

  /*
   * Every hook above the early return, which it was not.
   *
   * `useActiveConversationFor` sat *below* `if (pane === undefined)`, so the
   * number of hooks this component ran depended on whether the pane still
   * existed — and a pane is normalised away while a caller is still holding its
   * id, which is exactly the case the guard is there for. React would have
   * renumbered the remaining hooks on that render. Reading `pane?.activeTabId`
   * costs nothing and makes the order unconditional.
   */
  if (pane === undefined) return <div />

  const conversations =
    projectId === null
      ? []
      : [...props.sessions.values()].filter((session) => session.projectId === projectId)
  const focused = props.focusedPaneId === props.paneId
  const rowSash = (
    <div
      className="conversation-sash"
      role="separator"
      aria-orientation="vertical"
      tabIndex={0}
      onPointerDown={pushRow}
      onKeyDown={nudgeRow}
      onKeyUp={commitNudge}
      onDoubleClick={resetWidths}
    />
  )
  return (
    <section
      className="workspace-pane"
      data-workspace-pane={props.paneId}
      data-focused={focused}
      onPointerDown={() => {
        props.onFocus(props.paneId)
      }}
    >
      <PaneTabStrip {...props} pane={pane} />
      <div
        className="workspace-pane-content"
        inert={webShowing}
        data-pane-content
        ref={content}
        /*
         * Keyed by the project, matching the tab's `aria-controls`. It used to
         * be the conversation id on both sides; only the tab moved to the
         * project, which left the two naming different things and the
         * tab/panel relationship broken for assistive technology.
         */
        id={projectId === null ? undefined : `panel-${props.paneId}-${projectId}`}
        role="tabpanel"
        aria-labelledby={projectId === null ? undefined : `tab-${props.paneId}-${projectId}`}
      >
        {/*
          The project's scratchpad, above its conversations.

          **Keyed by project, and the key is load-bearing.** The pad seeds its
          draft from props once, so without it switching tabs would leave the
          previous project's note in the box — the worst failure available to
          something you type into, because the next keystroke files it against
          the wrong project.
        */}
        {projectId !== null && (
          <div className="project-header">
            <ProjectNotes
              key={projectId}
              projectId={projectId}
              /* Only the focused pane's pad answers ⌘⇧N — see the effect that
                 reads this. Four panes are four mounted pads. */
              active={focused && !webShowing}
              conversationId={activeConversationId}
              notes={note?.notes ?? null}
              size={{ width: note?.noteWidth ?? null, height: note?.noteHeight ?? null }}
              onSave={props.onSetProjectNotes}
              onSaveSize={props.onSetProjectNoteSize}
              onSendSelection={props.onSendProjectNoteSelection}
            />
            {repos?.reshaped === true && (
              <div className="project-repos">
                <p className="project-repos-reshaped">{t('project.repos.reshaped')}</p>
              </div>
            )}
            {!showRepositoryBox && <div className="project-run" ref={setRunHost} />}
            <button
              type="button"
              className="conversation-dock-add"
              aria-label={t('conversation.newInGroup')}
              title={t('conversation.newInGroup')}
              onClick={() => {
                props.onStartInProject(projectId)
              }}
            >
              +
            </button>
          </div>
        )}
        <div className="workspace-pane-row">
          {embeddedEditor && projectId !== null && (
            <div
              className="workspace-pane-gutter"
              style={{
                width: `${String(gutterWidth)}px`,
                paddingLeft: `${String(ROW_EDGE_INSET)}px`,
              }}
            >
              <div
                className="workspace-pane-bar"
                ref={activityBar}
                style={{ width: `${String(barWidth)}px` }}
              />
            </div>
          )}
          <div className="conversation-scroller" ref={scroller}>
            {embeddedEditor && projectId !== null && (
              /*
                One slot per project started in this pane, keyed by project so a tab
                switch moves which one is visible rather than destroying one surface
                and building another.
              */
              <div
                className="workspace-pane-workbench"
                style={{ flex: `0 0 ${String(bodyWidth)}px` }}
              >
                {/* `pane` is non-null here: `projectId` is read off it, and the
                    guard above is what narrows both. */}
                {pane.tabs
                  .filter((id) => id === visibleProjectId || startedProjects[id] === true)
                  .map(
                    (id) =>
                      PaneWorkbench !== null && (
                        <PaneWorkbench
                          key={id}
                          projectId={id}
                          active={id === projectId && !webShowing}
                          projectRoot={
                            [...props.sessions.values()].find((session) => session.projectId === id)
                              ?.cwd ?? ''
                          }
                          geometry={geometry}
                          onActivityBar={recordActivityBar}
                          onRevealRow={revealRow}
                          onScrollRow={scrollRow}
                        />
                      )
                  )}
              </div>
            )}
            {embeddedEditor && projectId !== null && (
              <EditorResizeDivider
                projectId={projectId}
                width={editorWidth}
                windowWidth={windowWidth}
                onPointerDown={resizeEditor}
                onKeyDown={nudgeEditor}
                onKeyUp={commitEditorNudge}
                onReset={resetWidths}
              />
            )}
            {/*
              A project whose conversations have all ended.

              The column rendered nothing at all here, which reads as a pane that
              failed rather than one with nothing in it — and there was no way
              back, because the only `+` was in the rail and meant "the most recent
              project", not this one.
            */}
            {projectId !== null && arrangement?.layout == null && (
              <div className="conversation-empty">
                <p>{t('project.noConversations')}</p>
                <button
                  type="button"
                  onClick={() => {
                    props.onStartInProject(projectId)
                  }}
                >
                  {t('conversation.newInGroup')}
                </button>
              </div>
            )}
            {projectId !== null &&
              arrangement?.layout != null &&
              columnsOf(arrangement.layout).map((column, index, columns) => (
                <Fragment key={leafPaneIds(column)[0] ?? index}>
                  {index > 0 && rowSash}
                  <div
                    className="conversation-slot"
                    style={{
                      flex: `0 0 ${String(widths[index] ?? BOX_WIDTH.default)}px`,
                    }}
                  >
                    {/*
                      Rendered the way the workspace renders its panes, one level
                      in — same node type, same split and move functions, same
                      drop zones. The arrangement is absent for a project with no
                      conversations, and then there is nothing to draw.
                    */}
                    <ConversationTree
                      node={column}
                      path={columns.length > 1 ? [index] : []}
                      projectId={projectId}
                      arrangement={arrangement}
                      sessions={conversations}
                      paneId={props.paneId}
                      paneFocused={focused && !webShowing}
                      drag={conversationDrag}
                      onSizes={(path, sizes) => {
                        setConversationSizes(projectId, path, sizes)
                        commitLayout()
                      }}
                      /* Wired exactly as `onSizes` is, commit included: an
                         arrangement that evened out and came back uneven on
                         relaunch would be the same gesture failing silently. */
                      onEqualize={(path) => {
                        equalizeConversationBranch(projectId, path)
                        commitLayout()
                      }}
                      onEndConversation={props.onEndConversation}
                      onRename={props.onRename}
                      renderSession={props.renderSession}
                    />
                  </div>
                </Fragment>
              ))}
            {projectId !== null && capabilities.embeddedEditor && (
              <>
                {rowSash}
                {showRepositoryBox && (
                  <>
                    <RepositoryPanel
                      key={projectId}
                      projectId={projectId}
                      units={units}
                      width={repositoryWidth}
                      selected={repo}
                      scopeName={scopeName}
                      selectable={selectable}
                      ready={repos !== null}
                      runs={runs}
                      savingSelected={commandSaving}
                      onSettings={(target, tab) => {
                        if (target !== repo) {
                          flushSync(() => {
                            chooseRepo(projectId, target ?? null)
                          })
                        }
                        settingsRef.current?.(tab)
                      }}
                      onSelect={(next) => {
                        chooseRepo(projectId, next ?? null)
                      }}
                      onGitUpdated={() => {
                        setGitRevision((revision) => revision + 1)
                      }}
                      onOpenAddress={(address) => {
                        const tab = openBrowserTab(projectId)
                        if (tab === null) return
                        setPendingAddresses((current) => ({ ...current, [tab]: address }))
                        if (collapsedBrowsers[projectId] === true) {
                          setBrowserCollapsed(projectId, false)
                        }
                        commitLayout()
                      }}
                      onLogs={(target) => {
                        if (target !== repo) chooseRepo(projectId, target ?? null)
                        if (terminalCollapsed) {
                          flushSync(() => {
                            setProjectTerminalCollapsed(projectId, false)
                          })
                          commitLayout()
                        }
                        revealInRow(terminalBox.current)
                      }}
                    />
                    <div className="conversation-sash" data-fixed aria-hidden="true" />
                  </>
                )}
                <section
                  className="git-box"
                  ref={gitBox}
                  data-collapsed={gitCollapsed}
                  data-min-width={GIT_WIDTH.min}
                  style={{ flex: `0 0 ${String(gitWidth)}px` }}
                >
                  <div className="conversation-dock">
                    <div className="conversation-dock-tabs">
                      <div className="conversation-dock-tab" data-active="true">
                        <span className="conversation-dock-tab-main">
                          <span className="conversation-dock-tab-title">
                            {selectable && hasRepositoryScope
                              ? t('git.tabTitleFor', { repo: scopeName })
                              : t('git.tabTitle')}
                          </span>
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="conversation-dock-toggle"
                      aria-expanded={!gitCollapsed}
                      aria-controls={gitBodyId}
                      aria-label={gitCollapsed ? t('git.expand') : t('git.collapse')}
                      title={gitCollapsed ? t('git.expand') : t('git.collapse')}
                      onClick={() => {
                        markRowTouched(projectId)
                        flushSync(() => {
                          setGitCollapsed(projectId, !gitCollapsed)
                        })
                        if (gitCollapsed) revealInRow(gitBox.current)
                        commitLayout()
                      }}
                    >
                      <span aria-hidden="true">{gitCollapsed ? '▸' : '◂'}</span>
                    </button>
                  </div>
                  <div id={gitBodyId} className="conversation-body" hidden={gitCollapsed}>
                    <GitPanel
                      key={browserUnit(projectId, repo)}
                      projectId={projectId}
                      {...(repo === undefined ? {} : { repo })}
                      collapsed={gitCollapsed}
                      canChooseRepo={selectable && hasRepositoryScope}
                      overviewRevision={gitRevision}
                      tab={git.tab}
                      onTab={(tab) => {
                        setGitTab(projectId, tab)
                        commitLayout()
                      }}
                      onOpenProject={(id) => {
                        useWorkspaceStore.getState().openProject(id)
                      }}
                    />
                  </div>
                </section>
              </>
            )}
            {projectId !== null && (
              <>
                {rowSash}
                <section
                  className="traffic-box"
                  ref={trafficBox}
                  data-collapsed={trafficCollapsed}
                  data-min-width={TRAFFIC_WIDTH.min}
                  style={{ flex: `0 0 ${String(trafficWidth)}px` }}
                >
                  <div className="conversation-dock">
                    <div className="conversation-dock-tabs">
                      <div
                        className="conversation-dock-tab"
                        data-traffic-tab="true"
                        data-active="true"
                      >
                        <span className="conversation-dock-tab-main">
                          <span className="conversation-dock-tab-title">
                            {allShown
                              ? t('traffic.tabTitleAll')
                              : selectable && hasRepositoryScope
                                ? t('traffic.tabTitleFor', { repo: scopeName })
                                : t('traffic.tabTitle')}
                          </span>
                          {trafficLive && !allShown && !trafficCollapsed && (
                            <span className="traffic-live">
                              <span className="traffic-live-dot" aria-hidden="true" />
                              {t('traffic.live')}
                            </span>
                          )}
                        </span>
                      </div>
                      {overviewUnits !== null && !trafficCollapsed && (
                        <button
                          type="button"
                          className="traffic-all-toggle"
                          aria-pressed={allShown}
                          title={t('traffic.allLabel')}
                          onClick={() => {
                            setTrafficAll((current) => ({
                              ...current,
                              [projectId]: current[projectId] !== true,
                            }))
                          }}
                        >
                          {t('traffic.all')}
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      className="conversation-dock-toggle"
                      aria-expanded={!trafficCollapsed}
                      aria-controls={trafficBodyId}
                      aria-label={trafficCollapsed ? t('traffic.expand') : t('traffic.collapse')}
                      title={trafficCollapsed ? t('traffic.expand') : t('traffic.collapse')}
                      onClick={() => {
                        markRowTouched(projectId)
                        flushSync(() => {
                          setTrafficCollapsed(projectId, !trafficCollapsed)
                        })
                        if (trafficCollapsed) revealInRow(trafficBox.current)
                        commitLayout()
                      }}
                    >
                      <span aria-hidden="true">{trafficCollapsed ? '▸' : '◂'}</span>
                    </button>
                  </div>
                  <div id={trafficBodyId} className="conversation-body" hidden={trafficCollapsed}>
                    <TrafficPanel
                      key={browserUnit(projectId, repo)}
                      projectId={projectId}
                      repo={repo}
                      onLive={reportLive}
                      onStream={sharePanelStream}
                      hidden={allShown}
                      terminals={props.trafficTerminals}
                      run={run}
                      scopeName={repo === undefined ? (note?.name ?? scopeName) : scopeName}
                      runHost={showRepositoryBox ? null : runHost}
                      settingsRef={settingsRef}
                      onCommandSaving={setCommandSaving}
                      collapsed={trafficCollapsed}
                    />
                    {allShown && (
                      <TrafficAll
                        projectId={projectId}
                        units={overviewUnits}
                        shownRepo={repo}
                        shown={panelStream}
                      />
                    )}
                  </div>
                </section>
                {terminalShown && (
                  <>
                    {rowSash}
                    <section
                      className="project-terminal-box"
                      ref={terminalBox}
                      data-collapsed={terminalCollapsed}
                      data-min-width={terminalMinimum}
                      style={{ flex: `0 0 ${String(terminalWidth)}px` }}
                    >
                      <ProjectTerminalPane
                        key={projectId}
                        projectId={projectId}
                        repo={repo}
                        run={run}
                        repoNames={repoNames}
                        shells={
                          note?.folder === undefined
                            ? terminalPane.shells.filter((shell) => shell.repo === undefined)
                            : terminalPane.shells
                        }
                        onAddShell={addShell}
                        onRemoveShell={removeShell}
                        onReveal={revealInRow}
                        collapsed={terminalCollapsed}
                        onToggleCollapsed={() => {
                          markRowTouched(projectId)
                          flushSync(() => {
                            setProjectTerminalCollapsed(projectId, !terminalCollapsed)
                          })
                          if (terminalCollapsed) revealInRow(terminalBox.current)
                          commitLayout()
                        }}
                      />
                    </section>
                  </>
                )}
              </>
            )}
            {projectId !== null && capabilities.nativeBrowserViews && (
              <>
                {rowSash}
                <section
                  className="devtools-box"
                  ref={devtoolsBox}
                  data-collapsed={devtoolsCollapsed}
                  data-min-width={DEVTOOLS_WIDTH.min}
                  style={{ flex: `0 0 ${String(devtoolsWidth)}px` }}
                >
                  {pane.tabs.map((id) => (
                    <DevtoolsPanel
                      key={id}
                      projectId={id}
                      browserId={
                        browserLinks[
                          browserUnit(
                            id,
                            capabilities.streamedBrowser ? undefined : activeTabOf(id)
                          )
                        ]?.attachment?.browserId ?? null
                      }
                      active={id === projectId && !webShowing}
                      collapsed={devtoolsPanels[id]?.collapsed === true}
                      scroller={scroller}
                      markTouched={markRowTouched}
                      onCollapse={(collapsed) => {
                        setDevtools(id, collapsed)
                      }}
                    />
                  ))}
                </section>
              </>
            )}
            {projectId !== null && (
              <>
                {rowSash}
                <section
                  className={
                    capabilities.streamedBrowser ? 'browser-box console-box' : 'browser-box'
                  }
                  data-collapsed={browserCollapsed}
                  style={{
                    flex: `0 0 ${String(
                      browserCollapsed
                        ? COLLAPSED_BROWSER_WIDTH
                        : capabilities.streamedBrowser
                          ? consoleWidth
                          : rowWidth
                    )}px`,
                  }}
                >
                  {pane.tabs.flatMap((id) => {
                    const shared = {
                      projectId: id,
                      collapsed: collapsedBrowsers[id] === true,
                      scroller,
                      markTouched: markRowTouched,
                      onReveal: revealInRow,
                      onBrowserAttached: reportBrowserAttached,
                      ...(capabilities.streamedBrowser ? { onRevealWebsite: revealWebsite } : {}),
                      onToggleCollapsed: () => {
                        flushSync(() => {
                          setBrowserCollapsed(id, collapsedBrowsers[id] !== true)
                        })
                        commitLayout()
                      },
                    }
                    if (capabilities.streamedBrowser) {
                      return [
                        <BrowserPanel
                          key={browserUnit(id, undefined)}
                          {...shared}
                          active={id === projectId && !webShowing}
                        />,
                      ]
                    }
                    const tabs = tabsOf(id)
                    const shown = activeTabOf(id)
                    return mountedTabsOf(id).map((tab) => (
                      <BrowserPanel
                        key={browserUnit(id, tab.id)}
                        {...shared}
                        tab={tab.id}
                        tabs={tabs}
                        fresh={freshTabs.has(tab.id)}
                        pendingAddress={pendingAddresses[tab.id]}
                        onPendingAddressUsed={() => {
                          setPendingAddresses((current) =>
                            Object.fromEntries(
                              Object.entries(current).filter(([key]) => key !== tab.id)
                            )
                          )
                        }}
                        active={id === projectId && tab.id === shown && !webShowing}
                        onFocusTab={(next) => {
                          focusTab(id, next)
                        }}
                        onCloseTab={(closing) => {
                          closeTab(id, closing)
                        }}
                        onNewTab={() => {
                          newTab(id)
                        }}
                        onTitle={(titled, title) => {
                          setBrowserTabTitle(id, titled, title)
                        }}
                      />
                    ))
                  })}
                </section>
              </>
            )}
            {projectId !== null && capabilities.streamedBrowser && (
              <>
                {rowSash}
                <section
                  className="website-box"
                  ref={websiteBox}
                  data-collapsed={websiteCollapsed}
                  style={{
                    flex: `0 0 ${String(websiteCollapsed ? COLLAPSED_BROWSER_WIDTH : rowWidth)}px`,
                  }}
                >
                  {pane.tabs.map((id) => (
                    <BrowserScreencast
                      key={`${id}:${String(browserLinks[id]?.revision ?? 0)}`}
                      attachment={browserLinks[id]?.attachment ?? null}
                      selected={id === projectId && !webShowing}
                      collapsed={collapsedWebsites[id] === true}
                      row={scroller}
                      onReveal={() => {
                        revealWebsite(id)
                      }}
                      onToggleCollapsed={() => {
                        markRowTouched(id)
                        flushSync(() => {
                          setWebsiteCollapsed(id, collapsedWebsites[id] !== true)
                        })
                        if (collapsedWebsites[id] === true) revealInRow(websiteBox.current)
                        commitLayout()
                      }}
                    />
                  ))}
                </section>
              </>
            )}
            {/*
              The ghost, portalled to the body so no column's overflow clips it.

              Without something following the pointer a drag reads as a tab that
              has stopped responding — the source dims and a target tints, but
              neither is under your hand. `pointer-events: none` in the stylesheet
              is load-bearing rather than cosmetic: the drop target is resolved
              with `elementFromPoint`, and a ghost that could be hit would be the
              element found on every single move.
            */}
            {conversationDrag.drag !== null &&
              createPortal(
                <div
                  className="conversation-drag-ghost"
                  style={{ left: conversationDrag.drag.x, top: conversationDrag.drag.y }}
                >
                  {conversationDrag.drag.title}
                </div>,
                document.body
              )}
          </div>
        </div>
      </div>
    </section>
  )
}
