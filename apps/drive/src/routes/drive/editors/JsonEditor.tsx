import { errorMessage, jsonErrorMessage } from '@/i18n/errors'
import { useTranslation } from 'react-i18next'
import '@/utils/monaco'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Editor from '@monaco-editor/react'
import { EditorShell, type EditorSavingState } from '@/routes/drive/editors/EditorShell'
import type { EditorContentProps } from '@/routes/drive/editors/useConflictHold'

const AUTOSAVE_DEBOUNCE_MS = 1500

export const JsonEditor = ({ file, onSave, onDirty, embedded }: EditorContentProps) => {
  const { t: translate } = useTranslation()
  const initial = useMemo(() => {
    const raw = file.inlineContent
    if (raw === undefined) return '{}'
    try {
      return JSON.stringify(raw, null, 2)
    } catch {
      return '{}'
    }
  }, [file.inlineContent])

  const [value, setValue] = useState(initial)
  const [savingState, setSavingState] = useState<EditorSavingState>('idle')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [parseError, setParseError] = useState<string | null>(null)
  const timerRef = useRef<number | null>(null)
  const pendingParsedRef = useRef<{ value: unknown } | null>(null)

  const persist = useCallback(
    (parsed: unknown) => {
      setSavingState('saving')
      void onSave(parsed)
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

  const handleChange = useCallback(
    (next: string | undefined) => {
      const text = next ?? ''
      setValue(text)
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch (err) {
        onDirty(undefined)
        const msg = jsonErrorMessage(err)
        setParseError(msg)
        setSavingState('error')
        setErrorMsg(msg)
        pendingParsedRef.current = null
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current)
          timerRef.current = null
        }
        return undefined
      }
      setParseError(null)
      onDirty(parsed)
      pendingParsedRef.current = { value: parsed }
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        const p = pendingParsedRef.current
        pendingParsedRef.current = null
        if (p !== null) persist(p.value)
      }, AUTOSAVE_DEBOUNCE_MS)
    },
    [persist, onDirty]
  )

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
    }
  }, [])

  const retrySave = useCallback(() => {
    if (parseError !== null) return undefined
    let parsed: unknown
    try {
      parsed = JSON.parse(value)
    } catch {
      return undefined
    }
    persist(parsed)
  }, [persist, value, parseError])

  return (
    <EditorShell
      savingState={savingState}
      errorMsg={errorMsg}
      onRetrySave={retrySave}
      embedded={embedded}
    >
      <Editor
        language="json"
        theme="vs-dark"
        value={value}
        onChange={handleChange}
        loading={
          <div className="flex h-full items-center justify-center text-textMuted">
            {translate('editor.loadingEditor')}
          </div>
        }
        options={{
          wordWrap: 'on',
          formatOnPaste: true,
          formatOnType: true,
          minimap: { enabled: false },
          scrollBeyondLastLine: false,
          tabSize: 2,
          automaticLayout: true,
          fontSize: 13,
        }}
      />
    </EditorShell>
  )
}

export default JsonEditor
