import { errorMessage } from '@/i18n/errors'
import { useTranslation } from 'react-i18next'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { mimeToSurface, convertBytesToInlineContent, storeNotebookAsset } from '@/storage'
import {
  type PaneWidthBounds,
  ResizeHandle,
  usePaneWidth,
} from '@/components/ui/atoms/ResizeHandle'
import type {
  NotebookAssetRef,
  DriveFileFull,
  NotebookContent,
  NotebookTabType,
} from '@/types/drive'
import { useNotebookAssetUrl } from '@/utils/blobUrl'
import { toast, useConfirm } from '@/utils/toast/toast'
import { EditorShell, type EditorSavingState } from '@/routes/drive/editors/EditorShell'
import { TabTree } from '@/routes/drive/editors/notebook/TabTree'
import {
  type MovePosition,
  countSubtree,
  createTab,
  findTab,
  firstLeafTabId,
  flattenTabs,
  insertTab,
  isContainerTab,
  moveTab,
  moveTabToRoot,
  normalizeNotebook,
  removeTab,
  TAB_TYPE_LABEL,
  toggleCollapse,
  updateTabContent,
  updateTabTitle,
} from '@/routes/drive/editors/notebook/notebookTree'
import type { EditorContentProps } from '@/routes/drive/editors/useConflictHold'
import { EditorSession } from '@/routes/drive/editors/EditorSession'
import { InvalidContentError } from '@/routes/drive/editors/contentSession'
import {
  NotebookDrafts,
  INVALID_NOTEBOOK_MESSAGE,
} from '@/routes/drive/editors/notebook/notebookDrafts'

const PdfReader = lazy(() =>
  import('@/components/ui/atoms/PdfReader').then((m) => ({ default: m.PdfReader }))
)

const ImageViewer = lazy(() =>
  import('@/components/ui/atoms/ImageViewer').then((m) => ({ default: m.ImageViewer }))
)

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|svg|heic|heif|avif)$/i

const CONVERT_EXT_RE = /\.(docx|xlsx|md|markdown|json|excalidraw)$/i

const DocumentEditor = lazy(() => import('@/routes/drive/editors/DocumentEditor'))

const SheetEditorScreen = lazy(() => import('@/routes/drive/editors/SheetEditorScreen'))

const DiagramEditorScreen = lazy(() => import('@/routes/drive/editors/DiagramEditorScreen'))

const JsonEditor = lazy(() => import('@/routes/drive/editors/JsonEditor'))

const MdEditor = lazy(() => import('@/routes/drive/editors/MdEditor'))

const SAVE_DEBOUNCE_MS = 900

const noop = (): void => undefined

type ConvertSurface = 'word' | 'excel' | 'md' | 'json' | 'diagram'

const convertSurfaceFor = (name: string): ConvertSurface | null => {
  const s = mimeToSurface('', name)
  return s === 'word' || s === 'excel' || s === 'md' || s === 'json' || s === 'diagram' ? s : null
}

const PdfTabPane = ({
  notebookId,
  pdfRef,
}: {
  notebookId: string
  pdfRef: NotebookAssetRef | null
}) => {
  const { t: translate } = useTranslation()
  const url = useNotebookAssetUrl(notebookId, pdfRef?.assetId ?? null)
  if (!pdfRef) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-textMuted">
        {translate('notebook.noPdfInThisTab')}
      </div>
    )
  }
  if (!url) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-textMuted">
        {translate('notebook.loadingPdf')}
      </div>
    )
  }
  return <PdfReader url={url} name={pdfRef.name} onClose={noop} embedded />
}

const ImageTabPane = ({
  notebookId,
  imageRef,
}: {
  notebookId: string
  imageRef: NotebookAssetRef | null
}) => {
  const { t: translate } = useTranslation()
  const url = useNotebookAssetUrl(notebookId, imageRef?.assetId ?? null)
  if (!imageRef) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-textMuted">
        {translate('notebook.noImageInThisTab')}
      </div>
    )
  }
  if (!url) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-textMuted">
        {translate('notebook.loadingImage')}
      </div>
    )
  }
  return <ImageViewer url={url} name={imageRef.name} onClose={noop} embedded />
}

const TABS_BOUNDS: PaneWidthBounds = { min: 140, max: 480 }

export const NotebookEditor = ({ file, onSave, onDirty }: EditorContentProps) => {
  const { t: translate } = useTranslation()
  const confirm = useConfirm()
  const [tabsWidth, setTabsWidth] = usePaneWidth('flowdrive.pane.notebookTabs', 224, TABS_BOUNDS)
  const tabsPaneRef = useRef<HTMLDivElement>(null)
  const [content, setContent] = useState<NotebookContent>(() =>
    normalizeNotebook(file.inlineContent)
  )
  const [savingState, setSavingState] = useState<EditorSavingState>('idle')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const contentRef = useRef(content)
  contentRef.current = content
  const saveTimer = useRef<number | null>(null)
  const [drafts] = useState(() => new NotebookDrafts())
  const [invalidChild, setInvalidChild] = useState(false)
  const canLeaveChild = useCallback((): boolean => {
    if (drafts.canLeave()) return true
    toast.error(INVALID_NOTEBOOK_MESSAGE)
    return false
  }, [drafts])

  const flushSave = useCallback(() => {
    if (!drafts.canSave()) {
      onDirty(undefined)
      setSavingState('error')
      setErrorMsg(INVALID_NOTEBOOK_MESSAGE)
      return
    }
    setSavingState('saving')
    const snapshot = contentRef.current
    void onSave(snapshot)
      .then(() => {
        if (!drafts.canSave()) return
        setSavingState('saved')
        setErrorMsg(null)
      })
      .catch((err: unknown) => {
        setSavingState('error')
        setErrorMsg(errorMessage(err, translate('errors.saveFailed')))
      })
  }, [onSave, onDirty, drafts, translate])

  const scheduleSave = useCallback(() => {
    if (!drafts.canSave()) {
      if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
      saveTimer.current = null
      return
    }
    setSavingState('saving')
    if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null
      flushSave()
    }, SAVE_DEBOUNCE_MS)
  }, [flushSave, drafts])

  useEffect(
    () => () => {
      if (saveTimer.current !== null) {
        window.clearTimeout(saveTimer.current)
        saveTimer.current = null
      }
    },
    [onSave]
  )

  const apply = useCallback(
    (updater: (current: NotebookContent) => NotebookContent) => {
      const next = updater(contentRef.current)
      contentRef.current = next
      onDirty(drafts.value(next))
      setContent(next)
      scheduleSave()
    },
    [scheduleSave, onDirty, drafts]
  )

  const markChildDirty = useCallback(
    (tabId: string, next: unknown) => {
      drafts.mark(tabId, next)
      const invalid = !drafts.canSave()
      setInvalidChild(invalid)
      if (invalid) {
        if (saveTimer.current !== null) window.clearTimeout(saveTimer.current)
        saveTimer.current = null
        onDirty(undefined)
        setSavingState('error')
        setErrorMsg(INVALID_NOTEBOOK_MESSAGE)
        return
      }
      setErrorMsg(null)
      apply((current) => updateTabContent(current, tabId, next))
    },
    [drafts, onDirty, apply]
  )

  const storedActive = content.activeTabId ? findTab(content, content.activeTabId) : null
  const activeId =
    storedActive && !isContainerTab(storedActive.type) ? storedActive.id : firstLeafTabId(content)
  const activeTab = activeId ? findTab(content, activeId) : null

  const handleSelect = useCallback(
    (id: string) => {
      if (!canLeaveChild()) return
      apply((c) => ({ ...c, activeTabId: id }))
    },
    [apply, canLeaveChild]
  )

  const pendingAssetAddRef = useRef<{
    type: 'pdf' | 'image'
    refId: string | null
    asChild: boolean
  } | null>(null)
  const assetInputRef = useRef<HTMLInputElement>(null)

  const handleAddTab = useCallback(
    (type: NotebookTabType, refId: string | null, asChild: boolean) => {
      if (!canLeaveChild()) return
      if (type === 'pdf' || type === 'image') {
        pendingAssetAddRef.current = { type, refId, asChild }
        if (assetInputRef.current) {
          assetInputRef.current.accept = type === 'image' ? 'image/*' : 'application/pdf'
        }
        assetInputRef.current?.click()
        return undefined
      }
      const tab = createTab(type)
      apply((c) => {
        const next = insertTab(c, tab, refId, asChild)
        return isContainerTab(type) ? next : { ...next, activeTabId: tab.id }
      })
    },
    [apply, canLeaveChild]
  )

  const titleFromFilename = (name: string, fallback: string): string =>
    name.replace(/\.[^.]+$/, '').trim() || fallback

  const uploadAsset = useCallback(
    async (f: File, type: 'pdf' | 'image', refId: string | null, asChild: boolean) => {
      if (!canLeaveChild()) return
      setSavingState('saving')
      setErrorMsg(null)
      let asset: NotebookAssetRef
      try {
        const stored = await storeNotebookAsset({
          notebookId: file.id,
          blob: f,
          sizeBytes: f.size,
        })
        asset = { assetId: stored.assetId, name: f.name, sizeBytes: stored.sizeBytes }
      } catch (err) {
        setSavingState('error')
        setErrorMsg(errorMessage(err, translate('errors.uploadFailed')))
        return undefined
      }
      if (!canLeaveChild()) return
      const title = titleFromFilename(
        f.name,
        type === 'image' ? translate('fileTypes.image') : translate('fileTypes.pdf')
      )
      const tab = { ...createTab(type), title, content: asset }
      apply((c) => ({ ...insertTab(c, tab, refId, asChild), activeTabId: tab.id }))
    },
    [file.id, apply, canLeaveChild, translate]
  )

  const convertUploadFile = useCallback(
    async (f: File, refId: string | null, asChild: boolean) => {
      if (!canLeaveChild()) return
      setSavingState('saving')
      setErrorMsg(null)
      const surface = convertSurfaceFor(f.name)
      if (!surface) {
        setSavingState('error')
        setErrorMsg(translate('errors.noConverterForFile', { name: f.name }))
        return undefined
      }
      let inlineContent: unknown
      try {
        inlineContent = await convertBytesToInlineContent(await f.arrayBuffer(), f.name)
      } catch (err) {
        setSavingState('error')
        setErrorMsg(errorMessage(err, translate('errors.conversionFailed')))
        return undefined
      }
      if (!canLeaveChild()) return
      const title = titleFromFilename(f.name, TAB_TYPE_LABEL[surface])
      const tab = { ...createTab(surface), title, content: inlineContent }
      apply((c) => ({ ...insertTab(c, tab, refId, asChild), activeTabId: tab.id }))
    },
    [apply, canLeaveChild, translate]
  )

  const onAssetPicked = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const f = e.target.files?.[0]
      e.target.value = ''
      const pending = pendingAssetAddRef.current
      pendingAssetAddRef.current = null
      if (!f || !pending) return undefined
      await uploadAsset(f, pending.type, pending.refId, pending.asChild)
    },
    [uploadAsset]
  )

  const handleDropFiles = useCallback(
    async (files: File[]) => {
      if (!canLeaveChild()) return
      for (const f of files) {
        if (!drafts.canLeave()) return
        const mime = (f.type || '').toLowerCase()
        const name = f.name.toLowerCase()
        if (mime === 'application/pdf' || name.endsWith('.pdf')) {
          await uploadAsset(f, 'pdf', null, false)
        } else if (mime.startsWith('image/') || IMAGE_EXT_RE.test(name)) {
          await uploadAsset(f, 'image', null, false)
        } else if (CONVERT_EXT_RE.test(name)) {
          await convertUploadFile(f, null, false)
        } else {
          toast.error(translate('notebook.unsupportedFile', { name: f.name }))
        }
      }
    },
    [uploadAsset, convertUploadFile, canLeaveChild, drafts, translate]
  )

  const handleRename = useCallback(
    (id: string, title: string) => {
      if (canLeaveChild()) apply((c) => updateTabTitle(c, id, title))
    },
    [apply, canLeaveChild]
  )

  const handleToggleCollapse = useCallback(
    (id: string) => {
      if (canLeaveChild()) apply((c) => toggleCollapse(c, id))
    },
    [apply, canLeaveChild]
  )

  const handleMove = useCallback(
    (dragId: string, targetId: string, position: MovePosition) => {
      if (canLeaveChild()) apply((c) => moveTab(c, dragId, targetId, position))
    },
    [apply, canLeaveChild]
  )

  const handleMoveToRoot = useCallback(
    (dragId: string) => {
      if (canLeaveChild()) apply((c) => moveTabToRoot(c, dragId))
    },
    [apply, canLeaveChild]
  )

  const handleDelete = useCallback(
    async (id: string) => {
      if (!canLeaveChild()) return
      const target = findTab(content, id)
      if (!target) return undefined
      const sub = countSubtree(target)
      const total = flattenTabs(content).length
      if (sub >= total) {
        toast.info(translate('notebook.aNotebookMustKeepAtLeastOneTab'))
        return undefined
      }
      const ok = await confirm({
        title: translate('notebook.deleteTab'),
        message:
          sub > 1
            ? translate('notebook.deleteTabWithChildren', { name: target.title, count: sub - 1 })
            : translate('notebook.deleteTabConfirm', { name: target.title }),
        confirmLabel: translate('common.delete'),
        variant: 'danger',
      })
      if (!ok || !canLeaveChild()) return undefined
      apply((c) => {
        const { content: next } = removeTab(c, id)
        const stillActive = next.activeTabId ? findTab(next, next.activeTabId) : null
        if (stillActive && !isContainerTab(stillActive.type)) return next
        const fallback = firstLeafTabId(next)
        return fallback ? { ...next, activeTabId: fallback } : next
      })
    },
    [content, confirm, apply, canLeaveChild, translate]
  )

  const handleTabSave = useCallback(
    (tabId: string) =>
      (next: unknown): Promise<undefined> => {
        if (!drafts.canSave() || next === undefined)
          return Promise.reject(new InvalidContentError())
        apply((c) => updateTabContent(c, tabId, next))
        return Promise.resolve(undefined)
      },
    [apply, drafts]
  )

  const renderEditor = (): React.ReactNode => {
    if (!activeTab) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-2 px-3 text-center">
          <p className="text-sm text-textSecondary">
            {translate('notebook.thisNotebookHasNoEditableTab')}
          </p>
          <p className="text-xs text-textMuted">
            {translate('notebook.useThePlusButtonInTheTabsPanelToAddOne')}
          </p>
        </div>
      )
    }
    if (activeTab.type === 'pdf') {
      return (
        <PdfTabPane
          key={activeTab.id}
          notebookId={file.id}
          pdfRef={(activeTab.content as NotebookAssetRef | null) ?? null}
        />
      )
    }
    if (activeTab.type === 'image') {
      return (
        <ImageTabPane
          key={activeTab.id}
          notebookId={file.id}
          imageRef={(activeTab.content as NotebookAssetRef | null) ?? null}
        />
      )
    }
    if (activeTab.type === 'folder') {
      return (
        <div className="flex h-full items-center justify-center text-sm text-textMuted">
          {translate('notebook.selectATabInsideThisFolder')}
        </div>
      )
    }
    const syntheticFile: DriveFileFull = {
      ...file,
      id: `${file.id}#${activeTab.id}`,
      name: activeTab.title,
      surface: activeTab.type,
      hasInlineContent: true,
      inlineContent: activeTab.content,
    }
    const onTabSave = handleTabSave(activeTab.id)
    const common = {
      file: syntheticFile,
      onSave: onTabSave,
      embedded: true,
      onDirty: (next: unknown) => {
        markChildDirty(activeTab.id, next)
      },
    }
    switch (activeTab.type) {
      case 'word':
        return (
          <EditorSession key={`${syntheticFile.id}:${activeTab.type}`} {...common}>
            {(contentProps) => <DocumentEditor {...contentProps} />}
          </EditorSession>
        )
      case 'excel':
        return (
          <EditorSession key={`${syntheticFile.id}:${activeTab.type}`} {...common}>
            {(contentProps) => <SheetEditorScreen {...contentProps} />}
          </EditorSession>
        )
      case 'diagram':
        return (
          <EditorSession key={`${syntheticFile.id}:${activeTab.type}`} {...common}>
            {(contentProps) => <DiagramEditorScreen {...contentProps} />}
          </EditorSession>
        )
      case 'md':
        return (
          <EditorSession key={`${syntheticFile.id}:${activeTab.type}`} {...common}>
            {(contentProps) => <MdEditor {...contentProps} />}
          </EditorSession>
        )
      case 'json':
        return (
          <EditorSession key={`${syntheticFile.id}:${activeTab.type}`} {...common}>
            {(contentProps) => <JsonEditor {...contentProps} />}
          </EditorSession>
        )
      default:
        return null
    }
  }

  return (
    <EditorShell
      savingState={savingState}
      errorMsg={errorMsg}
      onRetrySave={flushSave}
      toolbar={
        invalidChild ? (
          <div
            role="alert"
            className="border-b border-danger/40 bg-danger/10 px-3 py-2 text-xs text-textPrimary"
          >
            {INVALID_NOTEBOOK_MESSAGE}
          </div>
        ) : undefined
      }
    >
      <input
        ref={assetInputRef}
        type="file"
        accept="application/pdf"
        className="hidden"
        onChange={(e) => void onAssetPicked(e)}
      />
      <div className="flex h-full w-full">
        <TabTree
          content={content}
          activeTabId={activeId ?? ''}
          onSelect={handleSelect}
          onAddTab={handleAddTab}
          onRename={handleRename}
          onDelete={(id) => void handleDelete(id)}
          onToggleCollapse={handleToggleCollapse}
          onMove={handleMove}
          onMoveToRoot={handleMoveToRoot}
          onDropFiles={(files) => void handleDropFiles(files)}
          width={tabsWidth}
          containerRef={tabsPaneRef}
        />
        <ResizeHandle
          label={translate('notebook.resizeNotebookTabs')}
          width={tabsWidth}
          bounds={TABS_BOUNDS}
          onResize={setTabsWidth}
          paneRef={tabsPaneRef}
        />
        <div className="relative h-full min-w-0 flex-1">
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center text-textMuted">
                {translate('notebook.loadingEditor')}
              </div>
            }
          >
            {renderEditor()}
          </Suspense>
        </div>
      </div>
    </EditorShell>
  )
}

export default NotebookEditor
