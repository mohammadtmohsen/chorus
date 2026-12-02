import { useTranslation } from 'react-i18next'
import { useCallback, useEffect, useState } from 'react'
import { usePathname, useSearchParams, useParams } from '@/routing/navigation'
import { useAllDriveFolders, useDriveFile } from '@/queries/driveQueries/driveQueries'
import { parseFolder } from '@/routing/search'
import {
  onEditorStatus,
  retryEditorSave,
  type EditorStatus,
} from '@/routes/drive/editors/editorStatus'

export type ShellStatusKind = 'saveError' | 'saving'
export const useShellHeader = () => {
  const { t: translate } = useTranslation()
  const pathname = usePathname()
  const { id } = useParams()
  const fileQuery = useDriveFile(id)
  const folders = useAllDriveFolders()
  const folderId = parseFolder(useSearchParams())
  const [editor, setEditor] = useState<EditorStatus>({ savingState: 'idle', errorMsg: null })
  useEffect(() => onEditorStatus(setEditor), [])
  const kind: ShellStatusKind | null =
    editor.savingState === 'error' ? 'saveError' : editor.savingState === 'saving' ? 'saving' : null
  const retry = useCallback(() => {
    retryEditorSave()
  }, [])
  return {
    title: id
      ? (fileQuery.data?.name ?? '')
      : pathname === '/drive' && folderId
        ? (folders.data?.find((folder) => folder.id === folderId)?.name ??
          translate('common.drive'))
        : translate('common.drive'),
    kind,
    isError: kind === 'saveError',
    retry,
    label:
      kind === 'saveError'
        ? translate('shell.saveRetry', {
            message: editor.errorMsg ?? translate('errors.saveFailedTitle'),
          })
        : kind === 'saving'
          ? translate('shell.saving')
          : '',
  }
}
