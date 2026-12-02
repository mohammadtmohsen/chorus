import { errorMessage } from '@/i18n/errors'
import { useTranslation } from 'react-i18next'
import { useCallback, useRef, useState } from 'react'
import type { IWorkbookData } from '@univerjs/presets'
import { HubSheet } from '@/components/sheet/HubSheet'
import { EditorShell, type EditorSavingState } from '@/routes/drive/editors/EditorShell'
import type { EditorContentProps } from '@/routes/drive/editors/useConflictHold'

export const SheetEditorScreen = ({ file, onSave, onDirty, embedded }: EditorContentProps) => {
  const { t: translate } = useTranslation()
  const [savingState, setSavingState] = useState<EditorSavingState>('idle')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const snapshotRef = useRef<IWorkbookData | null>(null)
  const handleSnapshotChange = useCallback(
    (snapshot: IWorkbookData) => {
      snapshotRef.current = snapshot
      setSavingState('saving')
      void onSave(snapshot)
        .then(() => {
          setSavingState('saved')
          setErrorMsg(null)
        })
        .catch((error: unknown) => {
          setSavingState('error')
          setErrorMsg(errorMessage(error, translate('errors.saveFailed')))
        })
    },
    [onSave, translate]
  )
  const handleDirty = useCallback(
    (snapshot: IWorkbookData) => {
      snapshotRef.current = snapshot
      onDirty(snapshot)
    },
    [onDirty]
  )
  const retrySave = useCallback(() => {
    if (snapshotRef.current) handleSnapshotChange(snapshotRef.current)
  }, [handleSnapshotChange])
  return (
    <EditorShell
      savingState={savingState}
      errorMsg={errorMsg}
      embedded={embedded}
      overscrollContain
      onRetrySave={retrySave}
    >
      <HubSheet
        snapshot={(file.inlineContent as IWorkbookData | null | undefined) ?? null}
        onSnapshotChange={handleSnapshotChange}
        onDirty={handleDirty}
        fill
      />
    </EditorShell>
  )
}

export default SheetEditorScreen
