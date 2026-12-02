import i18n from '@/i18n'
import { errorMessage } from '@/i18n/errors'
import { useTranslation } from 'react-i18next'
import { useState } from 'react'
import { Folder, RotateCcw, Trash2, X } from 'lucide-react'
import type { DriveFile, DriveFolder } from '@/types/drive'
import { Badge, Button } from '@/components/ui'
import {
  usePurgeFile,
  usePurgeFolder,
  useRestoreFile,
  useRestoreFolder,
  useTrash,
} from '@/queries/driveQueries/driveQueries'
import { toast, useConfirm } from '@/utils/toast/toast'

interface Props {
  onClose: () => void
}

const relTime = (iso: string): string => {
  const ms = Date.now() - new Date(iso).getTime()
  if (ms < 60_000) return i18n.t('format.justNow')
  if (ms < 3_600_000) return i18n.t('format.minutesAgo', { count: Math.floor(ms / 60_000) })
  if (ms < 86_400_000) return i18n.t('format.hoursAgo', { count: Math.floor(ms / 3_600_000) })
  return i18n.t('format.daysAgo', { count: Math.floor(ms / 86_400_000) })
}

export const Trash = ({ onClose }: Props) => {
  const { t: translate } = useTranslation()
  const trashQuery = useTrash()
  const restoreFileMut = useRestoreFile()
  const restoreFolderMut = useRestoreFolder()
  const purgeFileMut = usePurgeFile()
  const purgeFolderMut = usePurgeFolder()
  const confirm = useConfirm()
  const [busyId, setBusyId] = useState<string | null>(null)
  const [emptying, setEmptying] = useState(false)

  const handleRestoreFile = async (f: DriveFile): Promise<void> => {
    setBusyId(f.id)
    try {
      const res = await restoreFileMut.mutateAsync(f.id)
      if (res.movedToRoot) {
        toast.info(translate('trash.fileRestoredToRoot', { name: f.name }))
      } else {
        toast.success(translate('trash.restored', { name: f.name }))
      }
    } catch (error) {
      toast.error(errorMessage(error, translate('errors.trashFailed')))
    } finally {
      setBusyId(null)
    }
  }

  const handleRestoreFolder = async (f: DriveFolder): Promise<void> => {
    setBusyId(f.id)
    try {
      const res = await restoreFolderMut.mutateAsync(f.id)
      if (res.movedToRoot) {
        toast.info(translate('trash.folderRestoredToRoot', { name: f.name }))
      } else {
        toast.success(translate('trash.restored', { name: f.name }))
      }
    } catch (error) {
      toast.error(errorMessage(error, translate('errors.trashFailed')))
    } finally {
      setBusyId(null)
    }
  }

  const handlePurgeFile = async (f: DriveFile): Promise<void> => {
    const ok = await confirm({
      title: translate('trash.permanentlyDeleteFile'),
      message: translate('trash.deleteFileConfirm', { name: f.name }),
      confirmLabel: translate('common.delete'),
      variant: 'danger',
    })
    if (!ok) return undefined
    setBusyId(f.id)
    try {
      await purgeFileMut.mutateAsync(f.id)
    } catch (error) {
      toast.error(errorMessage(error, translate('errors.trashFailed')))
    } finally {
      setBusyId(null)
    }
  }

  const handlePurgeFolder = async (f: DriveFolder): Promise<void> => {
    const ok = await confirm({
      title: translate('trash.permanentlyDeleteFolder'),
      message: translate('trash.deleteFolderConfirm', { name: f.name }),
      confirmLabel: translate('common.delete'),
      variant: 'danger',
    })
    if (!ok) return undefined
    setBusyId(f.id)
    try {
      await purgeFolderMut.mutateAsync(f.id)
    } catch (error) {
      toast.error(errorMessage(error, translate('errors.trashFailed')))
    } finally {
      setBusyId(null)
    }
  }

  const folders = trashQuery.data?.folders ?? []
  const files = trashQuery.data?.files ?? []
  const total = folders.length + files.length

  const handleEmptyTrash = async (): Promise<void> => {
    if (total === 0) return undefined
    const ok = await confirm({
      title: translate('trash.emptyTrash'),
      message: translate('trash.emptyConfirm', {
        folders: translate('common.folderCount', { count: folders.length }),
        files: translate('common.fileCount', { count: files.length }),
      }),
      confirmLabel: translate('common.empty'),
      variant: 'danger',
    })
    if (!ok) return undefined
    setEmptying(true)
    try {
      await Promise.allSettled(folders.map((f) => purgeFolderMut.mutateAsync(f.id)))
      await Promise.allSettled(files.map((f) => purgeFileMut.mutateAsync(f.id)))
    } finally {
      setEmptying(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm">
      <div className="flex max-h-[80vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-border bg-surface shadow-2xl">
        <div className="flex items-center justify-between border-b border-border px-3 py-3">
          <div className="flex items-center gap-2">
            <Trash2 className="h-4 w-4 text-textSecondary" />
            <span className="text-sm font-medium text-textPrimary">
              {translate('common.trash')}
            </span>
            <Badge>{translate('common.itemCount', { count: total })}</Badge>
          </div>
          <div className="flex items-center gap-1">
            {total > 0 && (
              <Button
                type="button"
                size="xs"
                variant="ghost-danger"
                tooltip={translate('trash.emptyTrashPermanentlyDeleteEverything')}
                disabled={emptying}
                onClick={() => void handleEmptyTrash()}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            )}
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={onClose}
              tooltip={translate('common.close')}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto">
          {trashQuery.isLoading ? (
            <div className="py-3 text-center text-sm text-textMuted">
              {translate('common.loading')}
            </div>
          ) : total === 0 ? (
            <div className="py-3 text-center text-sm text-textMuted">
              {translate('trash.trashIsEmptyDeletedFilesStayHereUntilYouPermanentlyDeleteThem')}
            </div>
          ) : (
            <div className="divide-y divide-border/40">
              {folders.map((f) => (
                <div
                  key={`f-${f.id}`}
                  className="flex items-center gap-3 px-3 py-2.5 transition hover:bg-surface/40"
                >
                  <Folder className="h-4 w-4 shrink-0 text-primary" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm text-textPrimary">{f.name}</div>
                    <div className="text-xs text-textMuted">
                      {translate('trash.deletedAt', { time: relTime(f.updatedAt) })}
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    tooltip={translate('common.restore')}
                    disabled={busyId === f.id}
                    onClick={() => void handleRestoreFolder(f)}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-danger"
                    tooltip={translate('trash.permanentlyDelete')}
                    disabled={busyId === f.id}
                    onClick={() => void handlePurgeFolder(f)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
              {files.map((f) => (
                <div
                  key={`x-${f.id}`}
                  className="flex items-center gap-3 px-3 py-2.5 transition hover:bg-surface/40"
                >
                  <Trash2 className="h-4 w-4 shrink-0 text-textMuted" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm text-textPrimary">{f.name}</div>
                    <div className="text-xs text-textMuted">
                      {translate('trash.deletedAt', { time: relTime(f.updatedAt) })}
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    tooltip={translate('common.restore')}
                    disabled={busyId === f.id}
                    onClick={() => void handleRestoreFile(f)}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-danger"
                    tooltip={translate('trash.permanentlyDelete')}
                    disabled={busyId === f.id}
                    onClick={() => void handlePurgeFile(f)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
