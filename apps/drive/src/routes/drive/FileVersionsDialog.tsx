import { errorMessage, TranslatedError } from '@/i18n/errors'
import { useTranslation } from 'react-i18next'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui'
import { getFile, listFileVersions, restoreFileVersion, RevisionConflictError } from '@/storage'
import { driveKeys } from '@/queries/driveQueries/driveQueries.keys'
import { useDriveFile } from '@/queries/driveQueries/driveQueries'
import { acceptFullFile } from '@/queries/driveQueries/driveCache'
import { formatBytes } from '@/utils/formatters'
import { toast, useConfirm } from '@/utils/toast/toast'

export const FileVersionsDialog = ({ id, onClose }: { id: string; onClose: () => void }) => {
  const { t: translate } = useTranslation()
  const qc = useQueryClient()
  const fileQuery = useDriveFile(id)
  const versions = useQuery({
    queryKey: driveKeys.versions(id),
    queryFn: () => listFileVersions(id),
  })
  const [restoring, setRestoring] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const confirm = useConfirm()
  const restore = async (contentRevision: number): Promise<void> => {
    const currentRevision = fileQuery.data?.contentRevision
    if (currentRevision === undefined) return
    const accepted = await confirm({
      title: translate('versions.restoreVersion'),
      message: translate(
        'versions.replaceTheCurrentContentWithThisSavedVersionTheCurrentContentWillAlsoBeKeptAsAVersion'
      ),
      confirmLabel: translate('common.restore'),
    })
    if (!accepted) return
    setRestoring(true)
    setError(null)
    try {
      const restored = await restoreFileVersion(id, contentRevision, currentRevision)
      if (!restored) throw new TranslatedError(translate('errors.fileNotFound'))
      acceptFullFile(qc, restored)
      await qc.invalidateQueries({ queryKey: driveKeys.all() })
      toast.success(translate('versions.restored'))
      onClose()
    } catch (caught) {
      if (caught instanceof RevisionConflictError) {
        acceptFullFile(qc, caught.current)
        setError(
          translate('versions.theCurrentFileChangedReviewItsUpdatedRevisionBeforeRestoringAgain')
        )
      } else setError(errorMessage(caught, translate('errors.restoreVersionFailed')))
      const latest = await getFile(id).catch(() => null)
      if (latest) acceptFullFile(qc, latest)
    } finally {
      setRestoring(false)
    }
  }
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={translate('versions.fileVersions')}
      className="fixed inset-0 z-80 flex items-center justify-center bg-background/80 p-3"
    >
      <div className="flex max-h-[80vh] w-full max-w-lg flex-col overflow-hidden rounded-lg border border-border bg-surface p-3">
        <div className="mb-3 flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate font-medium">
            {translate('versions.titleWithName', { name: fileQuery.data?.name ?? '' })}
          </span>
          <Button type="button" size="xs" onClick={onClose} disabled={restoring}>
            {translate('common.close')}
          </Button>
        </div>
        <p className="mb-3 text-xs text-textMuted">
          {translate('versions.currentRevision', {
            revision: fileQuery.data?.contentRevision ?? '…',
          })}
        </p>
        {error && (
          <p role="alert" className="mb-3 text-sm text-danger">
            {error}
          </p>
        )}
        {versions.error && <p className="text-sm text-danger">{errorMessage(versions.error)}</p>}
        {versions.isPending ? (
          <p>{translate('versions.loadingVersions')}</p>
        ) : (
          <div className="overflow-auto">
            {versions.data?.length === 0 ? (
              <p className="text-sm text-textMuted">{translate('versions.noSavedVersionsYet')}</p>
            ) : (
              versions.data?.map((version) => (
                <div
                  key={version.contentRevision}
                  className="flex items-center gap-2 border-t border-border py-2"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-sm">
                      {translate('versions.revision', { revision: version.contentRevision })}
                    </p>
                    <p className="text-xs text-textMuted">
                      {version.writtenBy === 'agent'
                        ? translate('versions.agentWrite', {
                            date: new Date(version.savedAt).toLocaleString(),
                            agent: version.agentId ?? translate('versions.agent'),
                            size: formatBytes(version.sizeBytes),
                          })
                        : translate('versions.yourWrite', {
                            date: new Date(version.savedAt).toLocaleString(),
                            size: formatBytes(version.sizeBytes),
                          })}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    disabled={restoring || fileQuery.data?.contentRevision === undefined}
                    onClick={() => void restore(version.contentRevision)}
                  >
                    {translate('common.restore')}
                  </Button>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>,
    document.body
  )
}
