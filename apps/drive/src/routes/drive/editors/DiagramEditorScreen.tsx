import { errorMessage } from '@/i18n/errors'
import { useTranslation } from 'react-i18next'
import { useCallback, useRef, useState } from 'react'
import { HubDiagram, type HubDiagramScene } from '@/components/diagram/HubDiagram'
import { EditorShell, type EditorSavingState } from '@/routes/drive/editors/EditorShell'
import type { EditorContentProps } from '@/routes/drive/editors/useConflictHold'

export const DiagramEditorScreen = ({ file, onSave, onDirty, embedded }: EditorContentProps) => {
  const { t: translate } = useTranslation()
  const [savingState, setSavingState] = useState<EditorSavingState>('idle')
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const lastSceneRef = useRef<HubDiagramScene | null>(null)
  const handleSceneChange = useCallback(
    (scene: HubDiagramScene) => {
      lastSceneRef.current = scene
      setSavingState('saving')
      void onSave(scene)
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
    (scene: HubDiagramScene) => {
      lastSceneRef.current = scene
      onDirty(scene)
    },
    [onDirty]
  )
  const retrySave = useCallback(() => {
    if (lastSceneRef.current) handleSceneChange(lastSceneRef.current)
  }, [handleSceneChange])
  return (
    <EditorShell
      savingState={savingState}
      errorMsg={errorMsg}
      embedded={embedded}
      overscrollContain
      onRetrySave={retrySave}
    >
      <HubDiagram
        scene={(file.inlineContent as HubDiagramScene | null | undefined) ?? null}
        onSceneChange={handleSceneChange}
        onDirty={handleDirty}
        quickConnect={!embedded}
      />
    </EditorShell>
  )
}

export default DiagramEditorScreen
