import { errorMessage } from '@/i18n/errors'
import i18n from '@/i18n'
import { useTranslation } from 'react-i18next'
import type * as ExcalidrawModule from '@excalidraw/excalidraw'
import '@/components/diagram/HubDiagram.css'
import { useEffect, useState, type CSSProperties, useCallback, useMemo, useRef } from 'react'
import type {
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
  AppState,
  BinaryFiles,
} from '@excalidraw/excalidraw/types'
import type { OrderedExcalidrawElement } from '@excalidraw/excalidraw/element/types'
import { QuickConnect } from '@/components/diagram/QuickConnect'

export interface HubDiagramScene {
  type?: string
  version?: number
  source?: string
  elements?: unknown
  appState?: unknown
  files?: unknown
}

export interface HubDiagramProps {
  scene?: HubDiagramScene | null
  onSceneChange?: ((scene: HubDiagramScene) => void) | undefined
  onDirty?: ((scene: HubDiagramScene) => void) | undefined
  viewOnly?: boolean
  height?: number | undefined
  bare?: boolean
  quickConnect?: boolean
}

const SAVE_DEBOUNCE_MS = 1000

const DEFAULT_HEIGHT_PX = 360

type ExcaliModule = typeof ExcalidrawModule

export const HubDiagram = ({
  scene,
  onSceneChange,
  onDirty,
  viewOnly = false,
  height,
  bare = false,
  quickConnect = false,
}: HubDiagramProps) => {
  const { t: translate } = useTranslation()
  const [mod, setMod] = useState<ExcaliModule | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  useEffect(() => {
    const work = new AbortController()
    const isCancelled = (): boolean => work.signal.aborted
    void (async () => {
      try {
        const [excaliMod] = await Promise.all([
          import('@excalidraw/excalidraw'),
          import('@excalidraw/excalidraw/index.css'),
        ])
        if (!isCancelled()) setMod(excaliMod)
      } catch (err) {
        if (isCancelled()) return undefined
        setLoadError(errorMessage(err, i18n.t('errors.diagramEngineFailed')))
      }
    })()
    return () => {
      work.abort()
    }
  }, [])

  const sizeStyle: CSSProperties =
    typeof height === 'number'
      ? { width: '100%', height: `${String(height)}px` }
      : bare
        ? { width: '100%', height: `${String(DEFAULT_HEIGHT_PX)}px` }
        : { width: '100%', height: '100%' }

  return (
    <div className="hub-diagram-root" style={{ position: 'relative', ...sizeStyle }}>
      {mod ? (
        <HubDiagramInner
          mod={mod}
          scene={scene}
          onSceneChange={onSceneChange}
          onDirty={onDirty}
          viewOnly={viewOnly}
          bare={bare}
          quickConnect={quickConnect}
        />
      ) : loadError ? (
        <div className="absolute inset-0 flex items-center justify-center bg-background/80 px-3 text-center text-sm text-danger">
          {loadError}
        </div>
      ) : (
        <div className="absolute inset-0 flex items-center justify-center bg-background/40 text-sm text-textMuted">
          {translate('diagram.loadingDiagramEngine')}
        </div>
      )}
    </div>
  )
}

interface InnerProps {
  mod: ExcaliModule
  scene: HubDiagramScene | null | undefined
  onSceneChange: ((scene: HubDiagramScene) => void) | undefined
  onDirty: HubDiagramProps['onDirty']
  viewOnly: boolean
  bare: boolean
  quickConnect: boolean
}

const HubDiagramInner = ({
  mod,
  scene,
  onSceneChange,
  onDirty,
  viewOnly,
  bare,
  quickConnect,
}: InnerProps) => {
  const {
    Excalidraw,
    MainMenu,
    FONT_FAMILY,
    THEME,
    hashElementsVersion,
    restore,
    serializeAsJSON,
  } = mod

  const hostRef = useRef<HTMLDivElement | null>(null)
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null)
  const [excalidrawApi, setExcalidrawApi] = useState<ExcalidrawImperativeAPI | null>(null)
  const saveTimerRef = useRef<number | null>(null)
  const lastVersionRef = useRef<number>(-1)
  const onSceneChangeRef = useRef(onSceneChange)
  const onDirtyRef = useRef(onDirty)
  onDirtyRef.current = onDirty

  useEffect(() => {
    onSceneChangeRef.current = onSceneChange
  }, [onSceneChange])

  const initialData = useMemo<ExcalidrawInitialDataState>(() => {
    const safe = scene ?? {}
    const restored = restore(
      {
        elements: (safe.elements as OrderedExcalidrawElement[] | undefined) ?? [],
        appState: (safe.appState as Partial<AppState> | undefined) ?? {},
        files: (safe.files as BinaryFiles | undefined) ?? {},
      },
      null,
      null
    )

    const nextAppState = { ...restored.appState, theme: THEME.DARK } as Partial<AppState>
    const savedAppState = safe.appState as Record<string, unknown> | undefined
    if (!savedAppState || !('gridModeEnabled' in savedAppState)) {
      nextAppState.gridModeEnabled = true
    }
    if (!savedAppState || !('currentItemArrowType' in savedAppState)) {
      ;(nextAppState as Record<string, unknown>)['currentItemArrowType'] = 'elbow'
    }
    if (!savedAppState || !('currentItemBackgroundColor' in savedAppState)) {
      nextAppState.currentItemBackgroundColor = '#ffffff'
    }
    if (!savedAppState || !('currentItemFontFamily' in savedAppState)) {
      nextAppState.currentItemFontFamily = FONT_FAMILY.Nunito
    }
    if (nextAppState.viewBackgroundColor === '#1a1a2e' || !nextAppState.viewBackgroundColor) {
      nextAppState.viewBackgroundColor = '#ffffff'
    }

    lastVersionRef.current = hashElementsVersion(restored.elements)
    return {
      elements: restored.elements,
      appState: nextAppState,
      files: restored.files,
      scrollToContent: false,
    }
  }, [])

  const serializeFromApi = useCallback((): HubDiagramScene | null => {
    const api = apiRef.current
    if (!api) return null
    const els = api.getSceneElements()
    const app = api.getAppState()
    const files = api.getFiles()
    const baseJson = serializeAsJSON(els, app, files, 'database')
    try {
      const parsed = JSON.parse(baseJson) as Record<string, unknown>
      if (Object.keys(files).length > 0) parsed['files'] = files
      return parsed
    } catch {
      return null
    }
  }, [serializeAsJSON])

  const scheduleSave = useCallback(() => {
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current)
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null
      const cb = onSceneChangeRef.current
      if (!cb) return undefined
      const next = serializeFromApi()
      if (next) cb(next)
    }, SAVE_DEBOUNCE_MS)
  }, [serializeFromApi])

  const handleChange = useCallback(
    (elements: readonly OrderedExcalidrawElement[]) => {
      const version = hashElementsVersion(elements)
      if (version === lastVersionRef.current) return undefined
      lastVersionRef.current = version
      const draft = serializeFromApi()
      if (draft) onDirtyRef.current?.(draft)
      scheduleSave()
    },
    [hashElementsVersion, scheduleSave, serializeFromApi]
  )

  const handleApi = useCallback((api: ExcalidrawImperativeAPI) => {
    apiRef.current = api
    setExcalidrawApi(api)
  }, [])

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
    }
  }, [serializeFromApi])

  const uiOptions = bare
    ? {
        canvasActions: {
          changeViewBackgroundColor: false,
          clearCanvas: false,
          export: false as const,
          loadScene: false,
          saveAsImage: false,
          saveToActiveFile: false,
          toggleTheme: false,
        },
      }
    : {
        canvasActions: {
          changeViewBackgroundColor: true,
          clearCanvas: true,
          export: { saveFileToDisk: true },
          loadScene: true,
          saveAsImage: true,
          saveToActiveFile: true,
          toggleTheme: true,
        },
      }

  return (
    <div ref={hostRef} className="absolute inset-0" data-hub-theme="dark">
      <Excalidraw
        initialData={initialData}
        onChange={handleChange}
        excalidrawAPI={handleApi}
        viewModeEnabled={viewOnly}
        theme={THEME.DARK}
        aiEnabled={false}
        UIOptions={uiOptions}
        {...(bare ? { renderTopRightUI: () => null } : {})}
      >
        {bare ? null : (
          <MainMenu>
            <MainMenu.DefaultItems.LoadScene />
            <MainMenu.DefaultItems.SaveAsImage />
            <MainMenu.DefaultItems.Export />
            <MainMenu.DefaultItems.CommandPalette />
            <MainMenu.DefaultItems.SearchMenu />
            <MainMenu.DefaultItems.Help />
            <MainMenu.DefaultItems.ClearCanvas />
            <MainMenu.Separator />
            <MainMenu.DefaultItems.ChangeCanvasBackground />
          </MainMenu>
        )}
      </Excalidraw>
      {quickConnect && excalidrawApi ? (
        <QuickConnect api={excalidrawApi} mod={mod} hostRef={hostRef} />
      ) : null}
    </div>
  )
}

export default HubDiagram
