import { errorMessage } from '@/i18n/errors'
import { useTranslation } from 'react-i18next'
import Editor, { type OnMount } from '@monaco-editor/react'
import '@/utils/monaco'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Eye, Pencil, Columns } from 'lucide-react'
import { Button } from '@/components/ui'
import { EditorShell, type EditorSavingState } from '@/routes/drive/editors/EditorShell'
import type { EditorContentProps } from '@/routes/drive/editors/useConflictHold'

const AUTOSAVE_DEBOUNCE_MS = 1500

type MonacoEditor = Parameters<OnMount>[0]

type ViewMode = 'edit' | 'preview' | 'split'

const VIEW_MODE_KEY = 'drive.md.viewMode'

const loadInitialMode = (): ViewMode => {
  if (typeof window === 'undefined') return 'split'
  const raw = window.localStorage.getItem(VIEW_MODE_KEY)
  if (raw === 'edit' || raw === 'preview' || raw === 'split') return raw
  return 'split'
}

export const MdEditor = ({ file, onSave, onDirty, embedded }: EditorContentProps) => {
  const { t: translate } = useTranslation()
  const initial = useMemo(() => {
    const raw = file.inlineContent
    return typeof raw === 'string' ? raw : ''
  }, [file.inlineContent])

  const [value, setValue] = useState(initial)
  const [savingState, setSavingState] = useState<EditorSavingState>('idle')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [viewMode, setViewMode] = useState<ViewMode>(loadInitialMode)
  const timerRef = useRef<number | null>(null)
  const pendingValueRef = useRef<string | null>(null)
  const editorRef = useRef<MonacoEditor | null>(null)
  const previewRef = useRef<HTMLDivElement | null>(null)
  const syncingRef = useRef<'editor' | 'preview' | null>(null)
  const viewModeRef = useRef<ViewMode>(viewMode)
  viewModeRef.current = viewMode

  const onEditorMount = useCallback<OnMount>((ed) => {
    editorRef.current = ed
    ed.onDidScrollChange(() => {
      if (viewModeRef.current !== 'split') return undefined
      if (syncingRef.current === 'preview') return undefined
      const preview = previewRef.current
      if (!preview) return undefined
      const editorMax = ed.getScrollHeight() - ed.getLayoutInfo().height
      if (editorMax <= 0) return undefined
      const ratio = ed.getScrollTop() / editorMax
      const previewMax = preview.scrollHeight - preview.clientHeight
      syncingRef.current = 'editor'
      preview.scrollTop = ratio * previewMax
      requestAnimationFrame(() => {
        syncingRef.current = null
      })
    })
  }, [])

  const onPreviewScroll = useCallback(() => {
    if (viewModeRef.current !== 'split') return undefined
    if (syncingRef.current === 'editor') return undefined
    const ed = editorRef.current
    const preview = previewRef.current
    if (!ed || !preview) return undefined
    const previewMax = preview.scrollHeight - preview.clientHeight
    if (previewMax <= 0) return undefined
    const ratio = preview.scrollTop / previewMax
    const editorMax = ed.getScrollHeight() - ed.getLayoutInfo().height
    syncingRef.current = 'preview'
    ed.setScrollTop(ratio * editorMax)
    requestAnimationFrame(() => {
      syncingRef.current = null
    })
  }, [])

  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(VIEW_MODE_KEY, viewMode)
    }
  }, [viewMode])

  const persist = useCallback(
    (text: string) => {
      setSavingState('saving')
      void onSave(text)
        .then(() => {
          setSavingState('saved')
          setErrorMsg(null)
        })
        .catch((err: unknown) => {
          setSavingState('error')
          setErrorMsg(errorMessage(err, translate('errors.saveFailed')))
        })
    },
    [onSave, translate]
  )

  const retrySave = useCallback(() => {
    persist(value)
  }, [persist, value])

  const handleChange = useCallback(
    (next: string | undefined) => {
      const text = next ?? ''
      setValue(text)
      onDirty(text)
      pendingValueRef.current = text
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        const v = pendingValueRef.current
        pendingValueRef.current = null
        if (v !== null) persist(v)
      }, AUTOSAVE_DEBOUNCE_MS)
    },
    [persist, onDirty]
  )

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [])

  const toolbar = (
    <div className="flex items-center gap-1">
      <Button
        type="button"
        size="xs"
        variant={viewMode === 'edit' ? 'primary' : 'ghost'}
        onClick={() => {
          setViewMode('edit')
        }}
        tooltip={translate('editor.editOnly')}
      >
        <Pencil className="h-3.5 w-3.5" />
      </Button>
      <Button
        type="button"
        size="xs"
        variant={viewMode === 'split' ? 'primary' : 'ghost'}
        onClick={() => {
          setViewMode('split')
        }}
        tooltip={translate('editor.splitView')}
      >
        <Columns className="h-3.5 w-3.5" />
      </Button>
      <Button
        type="button"
        size="xs"
        variant={viewMode === 'preview' ? 'primary' : 'ghost'}
        onClick={() => {
          setViewMode('preview')
        }}
        tooltip={translate('editor.previewOnly')}
      >
        <Eye className="h-3.5 w-3.5" />
      </Button>
    </div>
  )

  return (
    <EditorShell
      savingState={savingState}
      errorMsg={errorMsg}
      onRetrySave={retrySave}
      toolbar={toolbar}
      embedded={embedded}
    >
      <div className="flex h-full w-full">
        {(viewMode === 'edit' || viewMode === 'split') && (
          <div className={viewMode === 'split' ? 'w-1/2 border-r border-border' : 'w-full'}>
            <Editor
              language="markdown"
              theme="vs-dark"
              value={value}
              onChange={handleChange}
              onMount={onEditorMount}
              loading={
                <div className="flex h-full items-center justify-center text-textMuted">
                  {translate('editor.loadingEditor')}
                </div>
              }
              options={{
                wordWrap: 'on',
                minimap: { enabled: false },
                scrollBeyondLastLine: false,
                tabSize: 2,
                automaticLayout: true,
                fontSize: 13,
                lineNumbers: 'on',
              }}
            />
          </div>
        )}
        {(viewMode === 'preview' || viewMode === 'split') && (
          <div
            ref={previewRef}
            onScroll={onPreviewScroll}
            className={
              viewMode === 'split'
                ? 'w-1/2 overflow-y-auto bg-background px-3 py-3'
                : 'w-full overflow-y-auto bg-background px-3 py-3'
            }
          >
            <article
              className="mx-auto max-w-3xl text-sm leading-relaxed text-textPrimary
                [&_h1]:mb-3 [&_h1]:mt-3 [&_h1]:text-2xl [&_h1]:font-semibold [&_h1]:text-textPrimary
                [&_h2]:mb-2 [&_h2]:mt-3 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:text-textPrimary
                [&_h3]:mb-2 [&_h3]:mt-3 [&_h3]:text-lg [&_h3]:font-semibold [&_h3]:text-textPrimary
                [&_h4]:mb-2 [&_h4]:mt-3 [&_h4]:text-base [&_h4]:font-semibold [&_h4]:text-textPrimary
                [&_p]:my-3
                [&_ul]:my-3 [&_ul]:list-disc [&_ul]:pl-6
                [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:pl-6
                [&_li]:my-1
                [&_a]:text-primary [&_a]:underline [&_a]:underline-offset-2 hover:[&_a]:text-primary/80
                [&_code]:rounded [&_code]:bg-surface/60 [&_code]:px-1.5 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-xs
                [&_pre]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded [&_pre]:border [&_pre]:border-border [&_pre]:bg-surface/40 [&_pre]:p-3
                [&_pre_code]:bg-transparent [&_pre_code]:p-0
                [&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:border-primary/60 [&_blockquote]:pl-3 [&_blockquote]:text-textSecondary [&_blockquote]:italic
                [&_table]:my-3 [&_table]:w-full [&_table]:border-collapse [&_table]:text-xs
                [&_th]:border [&_th]:border-border [&_th]:bg-surface/40 [&_th]:px-2 [&_th]:py-1 [&_th]:text-left [&_th]:font-semibold
                [&_td]:border [&_td]:border-border [&_td]:px-2 [&_td]:py-1
                [&_hr]:my-3 [&_hr]:border-border
                [&_strong]:font-semibold [&_strong]:text-textPrimary
                [&_em]:italic
                [&_img]:my-3 [&_img]:max-w-full [&_img]:rounded"
            >
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{value}</ReactMarkdown>
            </article>
          </div>
        )}
      </div>
    </EditorShell>
  )
}

export default MdEditor
