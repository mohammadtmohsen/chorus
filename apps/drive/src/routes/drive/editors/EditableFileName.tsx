import { useTranslation } from 'react-i18next'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DriveFile } from '@/types/drive'
import { useUpdateFile } from '@/queries/driveQueries/driveQueries'

interface Props {
  file: DriveFile
}

const splitName = (name: string): { base: string; ext: string } => {
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return { base: name, ext: '' }
  return { base: name.slice(0, dot), ext: name.slice(dot) }
}

export const EditableFileName = ({ file }: Props) => {
  const { t: translate } = useTranslation()
  const updateFile = useUpdateFile()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const { base, ext } = splitName(file.name)

  useEffect(() => {
    if (editing) {
      const t = window.setTimeout(() => {
        const el = inputRef.current
        if (el) {
          el.focus()
          el.select()
        }
      }, 0)
      return () => {
        window.clearTimeout(t)
      }
    }
    return undefined
  }, [editing])

  const startEdit = useCallback(() => {
    setDraft(base)
    setEditing(true)
  }, [base])

  const cancel = useCallback(() => {
    setEditing(false)
    setDraft('')
  }, [])

  const commit = useCallback(async () => {
    const trimmed = draft.trim()
    setEditing(false)
    if (!trimmed || trimmed === base) return undefined
    try {
      await updateFile.mutateAsync({
        id: file.id,
        patch: { name: `${trimmed}${ext}` },
      })
    } catch {
      return undefined
    }
  }, [base, draft, ext, file.id, updateFile])

  if (editing) {
    return (
      <span className="flex min-w-0 flex-1 items-center gap-1 text-sm text-textPrimary">
        <input
          ref={inputRef}
          type="text"
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value)
          }}
          onBlur={() => void commit()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              void commit()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              cancel()
            }
          }}
          aria-label={translate('editor.fileName')}
          className="min-w-0 flex-1 rounded border border-primary/40 bg-background px-2 py-0.5 text-sm text-textPrimary outline-none focus:border-primary"
        />
        <span className="shrink-0 text-textMuted">{ext}</span>
      </span>
    )
  }

  return (
    <button
      type="button"
      onClick={startEdit}
      title={translate('editor.clickToRename')}
      aria-label={translate('editor.renameFile', { name: file.name })}
      className="min-w-0 flex-1 truncate rounded px-1 text-left text-sm text-textPrimary hover:bg-surfaceLight focus:bg-surfaceLight focus:outline-none"
    >
      {file.name}
    </button>
  )
}

export default EditableFileName
