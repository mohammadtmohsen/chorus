import i18n from '@/i18n'
import { Trans, useTranslation } from 'react-i18next'
import type { DriveFile, DriveFolder, DriveSearchResultFile } from '@/types/drive'
import {
  Folder,
  MoveRight,
  Pencil,
  Trash2,
  Download,
  Check,
  ChevronRight,
  FolderPlus,
  Upload,
  X,
} from 'lucide-react'
import { Button, Input, Card, EmptyState } from '@/components/ui'
import { surfaceIcon } from '@/routes/drive/surfaceIcon'
import { EXPORTABLE_SURFACES, runExport } from '@/routes/drive/exportAction'
import { formatBytes } from '@/routes/drive/format'
import type { ReactNode } from 'react'
import { useRouter, useSearchParams } from '@/routing/navigation'
import { fileHref, parseQ } from '@/routing/search'
import { MoveDialog } from '@/routes/drive/MoveDialog'
import { useDrive } from '@/routes/drive/useDrive'
import { useDriveSearch } from '@/queries/driveQueries/driveQueries'
import { DriveCard, DriveFolderCard } from '@/routes/drive/DriveCard'

const relativeUpdated = (iso: string): string => {
  const ms = Date.now() - new Date(iso).getTime()
  const m = Math.floor(ms / 60_000)
  if (m < 1) return i18n.t('format.justNow')
  if (m < 60) return i18n.t('format.minutesAgo', { count: m })
  const h = Math.floor(m / 60)
  if (h < 24) return i18n.t('format.hoursAgo', { count: h })
  const d = Math.floor(h / 24)
  if (d < 30) return i18n.t('format.daysAgo', { count: d })
  return new Date(iso).toLocaleDateString()
}

interface FolderRowProps {
  folder: DriveFolder
  onOpen: (id: string) => void
  onRename: (folder: DriveFolder) => void
  onMove: (folder: DriveFolder) => void
  onDelete: (folder: DriveFolder) => void
  renaming: string | null
  draft: string
  setDraft: (v: string) => void
  commitRename: () => void
  cancelRename: () => void
  busy: boolean
  selected: boolean
  selectionActive: boolean
  onToggleSelect: (folder: DriveFolder) => void
}

const RowCheckbox = ({
  selected,
  active,
  onToggle,
}: {
  selected: boolean
  active: boolean
  onToggle: () => void
}) => {
  const { t: translate } = useTranslation()
  return (
    <input
      type="checkbox"
      checked={selected}
      onChange={onToggle}
      onClick={(e) => {
        e.stopPropagation()
      }}
      aria-label={selected ? translate('common.deselect') : translate('common.select')}
      className={`h-4 w-4 shrink-0 cursor-pointer accent-primary transition ${
        active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
      } checked:opacity-100`}
    />
  )
}

const FolderRow = ({
  folder,
  onOpen,
  onRename,
  onMove,
  onDelete,
  renaming,
  draft,
  setDraft,
  commitRename,
  cancelRename,
  busy,
  selected,
  selectionActive,
  onToggleSelect,
}: FolderRowProps) => {
  const { t: translate } = useTranslation()
  const isRenaming = renaming === folder.id
  return (
    <div
      className={`group flex items-center gap-3 border-b border-border/40 px-3 py-2.5 transition hover:bg-surface/40 ${
        selected ? 'bg-primary/10' : ''
      }`}
    >
      <RowCheckbox
        selected={selected}
        active={selectionActive}
        onToggle={() => {
          onToggleSelect(folder)
        }}
      />
      <Folder className="h-4 w-4 shrink-0 text-accent" />
      <div className="min-w-0 flex-1">
        {isRenaming ? (
          <Input
            type="text"
            autoFocus
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitRename()
              if (e.key === 'Escape') cancelRename()
            }}
            onBlur={cancelRename}
            className="w-full"
          />
        ) : (
          <button
            type="button"
            onClick={() => {
              onOpen(folder.id)
            }}
            className="block w-full truncate text-left text-sm text-textPrimary hover:text-primary"
          >
            {folder.name}
          </button>
        )}
      </div>
      <span className="hidden w-24 shrink-0 text-right text-xs text-textMuted sm:inline">
        {relativeUpdated(folder.updatedAt)}
      </span>
      <div className="flex shrink-0 items-center gap-1 opacity-0 transition group-hover:opacity-100">
        {
          <Button
            type="button"
            size="xs"
            variant="ghost"
            tooltip={translate('common.rename')}
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation()
              onRename(folder)
            }}
          >
            <Pencil className="h-3.5 w-3.5" />
          </Button>
        }
        {
          <>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              tooltip={translate('common.move')}
              disabled={busy}
              onClick={(e) => {
                e.stopPropagation()
                onMove(folder)
              }}
            >
              <MoveRight className="h-3.5 w-3.5" />
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost-danger"
              tooltip={translate('common.delete')}
              disabled={busy}
              onClick={(e) => {
                e.stopPropagation()
                onDelete(folder)
              }}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </>
        }
      </div>
    </div>
  )
}

interface FileRowProps {
  file: DriveFile
  onOpen: (id: string) => void
  onRename: (file: DriveFile) => void
  onMove: (file: DriveFile) => void
  onDelete: (file: DriveFile) => void
  renaming: string | null
  draft: string
  setDraft: (v: string) => void
  commitRename: () => void
  cancelRename: () => void
  busy: boolean
  selected: boolean
  selectionActive: boolean
  onToggleSelect: (file: DriveFile) => void
}

const FileRow = ({
  file,
  onOpen,
  onRename,
  onMove,
  onDelete,
  renaming,
  draft,
  setDraft,
  commitRename,
  cancelRename,
  busy,
  selected,
  selectionActive,
  onToggleSelect,
}: FileRowProps) => {
  const { t: translate } = useTranslation()
  const isRenaming = renaming === file.id
  return (
    <div
      className={`group flex items-center gap-3 border-b border-border/40 px-3 py-2.5 transition hover:bg-surface/40 ${
        selected ? 'bg-primary/10' : ''
      }`}
    >
      <RowCheckbox
        selected={selected}
        active={selectionActive}
        onToggle={() => {
          onToggleSelect(file)
        }}
      />
      <span className="shrink-0">{surfaceIcon(file.surface)}</span>
      <div className="min-w-0 flex-1">
        {isRenaming ? (
          <Input
            type="text"
            autoFocus
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitRename()
              if (e.key === 'Escape') cancelRename()
            }}
            onBlur={cancelRename}
            className="w-full"
          />
        ) : (
          <button
            type="button"
            onClick={() => {
              onOpen(file.id)
            }}
            className="block w-full truncate text-left text-sm text-textPrimary hover:text-primary"
          >
            {file.name}
          </button>
        )}
      </div>
      <span className="hidden w-20 shrink-0 text-right text-xs text-textMuted sm:inline">
        {formatBytes(file.sizeBytes)}
      </span>
      <span className="hidden w-24 shrink-0 text-right text-xs text-textMuted sm:inline">
        {relativeUpdated(file.updatedAt)}
      </span>
      <div className="flex shrink-0 items-center gap-1 opacity-0 transition group-hover:opacity-100">
        {
          <Button
            type="button"
            size="xs"
            variant="ghost"
            tooltip={translate('common.rename')}
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation()
              onRename(file)
            }}
          >
            <Pencil className="h-3.5 w-3.5" />
          </Button>
        }
        {
          <Button
            type="button"
            size="xs"
            variant="ghost"
            tooltip={translate('common.move')}
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation()
              onMove(file)
            }}
          >
            <MoveRight className="h-3.5 w-3.5" />
          </Button>
        }
        {EXPORTABLE_SURFACES.has(file.surface) && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            tooltip={translate('common.export')}
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation()
              void runExport(file.id)
            }}
          >
            <Download className="h-3.5 w-3.5" />
          </Button>
        )}
        {
          <Button
            type="button"
            size="xs"
            variant="ghost-danger"
            tooltip={translate('common.delete')}
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation()
              onDelete(file)
            }}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        }
      </div>
    </div>
  )
}

const HighlightedSnippet = ({ snippet }: { snippet: string }): ReactNode => {
  const parts = snippet.split(/(\*\*[^*]+\*\*)/g)
  return (
    <>
      {parts.map((part, i) => {
        if (part.startsWith('**') && part.endsWith('**')) {
          return (
            <mark key={i} className="bg-primary/25 text-textPrimary px-0.5 rounded-sm">
              {part.slice(2, -2)}
            </mark>
          )
        }
        return <span key={i}>{part}</span>
      })}
    </>
  )
}

interface SearchResultRowProps {
  file: DriveSearchResultFile
  onOpen: (id: string) => void
}

const SearchFileRow = ({ file, onOpen }: SearchResultRowProps) => (
  <button
    type="button"
    onClick={() => {
      onOpen(file.id)
    }}
    className="flex w-full min-w-0 items-start gap-3 border-b border-border/40 px-3 py-2.5 text-left transition hover:bg-surface/40"
  >
    <span className="mt-0.5 shrink-0">{surfaceIcon(file.surface)}</span>
    <div className="min-w-0 flex-1">
      <div className="truncate text-sm font-medium text-textPrimary">{file.name}</div>
      {file.snippet && (
        <div className="mt-1 line-clamp-2 text-xs text-textSecondary">
          <HighlightedSnippet snippet={file.snippet} />
        </div>
      )}
    </div>
  </button>
)

interface SearchFolderRowProps {
  folder: DriveFolder
  onOpen: (id: string) => void
}

const SearchFolderRow = ({ folder, onOpen }: SearchFolderRowProps) => (
  <button
    type="button"
    onClick={() => {
      onOpen(folder.id)
    }}
    className="flex w-full min-w-0 items-center gap-3 border-b border-border/40 px-3 py-2.5 text-left transition hover:bg-surface/40"
  >
    <Folder className="h-4 w-4 shrink-0 text-primary" />
    <span className="truncate text-sm text-textPrimary">{folder.name}</span>
  </button>
)

const Drive = () => {
  const { t: translate } = useTranslation()
  const router = useRouter()
  const q = parseQ(useSearchParams())
  const searchQuery = q ?? ''
  const searchActive = searchQuery.length > 0
  const searchResults = useDriveSearch({ q: searchQuery, limit: 50 }, searchActive)

  const {
    folder,
    breadcrumb,
    folders,
    files,
    loading,
    error,
    busy,
    dragActive,
    uploadProgress,
    renaming,
    draft,
    setDraft,
    creating,
    createDraft,
    setCreateDraft,
    handleStartCreate,
    handleCancelCreate,
    handleCommitCreate,
    moveTarget,
    handleCancelMove,
    handleConfirmMove,
    pickFiles,
    handleOpenFolder,
    handleStartRename,
    commitRename,
    cancelRename,
    renameItem,
    handleMoveFolder,
    handleMoveFile,
    handleDeleteFolder,
    handleDeleteFile,
    viewMode,
    selectedFolderIds,
    selectedFileIds,
    toggleFolderSelection,
    toggleFileSelection,
    clearSelection,
    handleBulkDelete,
    handleBulkDownload,
    handleBulkMove,
  } = useDrive()

  const empty = !loading && folders.length === 0 && files.length === 0
  const selectionCount = selectedFolderIds.size + selectedFileIds.size
  const selectionActive = selectionCount > 0

  return (
    <div className="relative">
      <header className="flex h-12.5 items-center border-b border-border px-3">
        <nav className="flex min-w-0 flex-wrap items-center gap-1 text-sm text-textSecondary">
          {breadcrumb.map((crumb, idx) => (
            <span key={crumb.id} className="flex items-center gap-1">
              {idx > 0 && <ChevronRight className="h-3 w-3 shrink-0 text-textMuted" />}
              {idx === breadcrumb.length - 1 ? (
                <span className="font-medium text-textPrimary">
                  {crumb.id === 'root' ? translate('common.drive') : crumb.name}
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    handleOpenFolder(crumb.id)
                  }}
                  className="hover:text-primary"
                >
                  {crumb.id === 'root' ? translate('common.drive') : crumb.name}
                </button>
              )}
            </span>
          ))}
        </nav>
      </header>

      <div className="space-y-3 p-3">
        {(selectionActive || error !== null || uploadProgress !== null) && (
          <Card as="section" padding="none" className="overflow-hidden">
            {selectionActive && (
              <div className="mt-3 flex items-center justify-between gap-2 rounded-md border border-primary/55 bg-primary/15 px-2.5 py-1.5">
                <span className="text-sm text-textPrimary">
                  <Trans
                    i18nKey="drive.selectedCount"
                    count={selectionCount}
                    components={{ count: <span className="font-semibold text-primary" /> }}
                  />
                </span>
                <div className="flex items-center gap-1">
                  {selectedFileIds.size > 0 && (
                    <button
                      type="button"
                      onClick={handleBulkDownload}
                      title={translate('drive.downloadSelectedFiles')}
                      aria-label={translate('drive.downloadSelectedFiles')}
                      className="shrink-0 rounded p-0.5 text-textMuted hover:bg-surfaceLight hover:text-textPrimary"
                    >
                      <Download className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {
                    <>
                      <button
                        type="button"
                        onClick={handleBulkMove}
                        disabled={busy}
                        title={translate('drive.moveSelected')}
                        aria-label={translate('drive.moveSelected')}
                        className="shrink-0 rounded p-0.5 text-textMuted hover:bg-surfaceLight hover:text-textPrimary disabled:opacity-40"
                      >
                        <MoveRight className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleBulkDelete()}
                        disabled={busy}
                        title={translate('drive.moveSelectedToTrash')}
                        aria-label={translate('drive.moveSelectedToTrash')}
                        className="shrink-0 rounded p-0.5 text-textMuted hover:bg-danger/10 hover:text-danger disabled:opacity-40"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </>
                  }
                  <button
                    type="button"
                    onClick={clearSelection}
                    title={translate('drive.clearSelection')}
                    aria-label={translate('drive.clearSelection')}
                    className="shrink-0 rounded p-0.5 text-textMuted hover:bg-surfaceLight hover:text-textPrimary"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}

            {error && (
              <div className="border-b border-border px-3 py-3 text-sm text-danger sm:px-3">
                {error}
              </div>
            )}

            {uploadProgress !== null && (
              <div className="border-b border-border px-3 py-2 sm:px-3">
                <div className="flex items-center justify-between text-xs text-textSecondary">
                  <span>{translate('drive.uploading')}</span>
                  <span>{Math.round(uploadProgress * 100)}%</span>
                </div>
                <div className="mt-1 h-1 overflow-hidden rounded bg-surface">
                  <div
                    className="h-full bg-primary transition-[width] duration-200"
                    style={{ width: `${String(uploadProgress * 100)}%` }}
                  />
                </div>
              </div>
            )}
          </Card>
        )}

        {creating && (
          <Card padding="none" className="overflow-hidden">
            <div className="flex items-center gap-3 border-b border-border/40 bg-surface/60 px-3 py-2.5">
              <Folder className="h-4 w-4 shrink-0 text-accent" />
              <Input
                type="text"
                autoFocus
                value={createDraft}
                placeholder={translate('drive.newFolderName')}
                onChange={(e) => {
                  setCreateDraft(e.target.value)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleCommitCreate()
                  if (e.key === 'Escape') handleCancelCreate()
                }}
                className="flex-1"
              />
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  size="xs"
                  tooltip={translate('common.save')}
                  onClick={() => void handleCommitCreate()}
                  disabled={busy || !createDraft.trim()}
                >
                  <Check className="h-3.5 w-3.5" />
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="secondary"
                  tooltip={translate('common.cancel')}
                  onClick={handleCancelCreate}
                  disabled={busy}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          </Card>
        )}

        {searchActive ? (
          <Card padding="none" className="overflow-hidden">
            <div className="border-b border-border/60 bg-surface/40 px-3 py-2 text-xs text-textMuted">
              {searchResults.isLoading ? (
                <span>{translate('drive.searching')}</span>
              ) : searchResults.data ? (
                <span>
                  <Trans
                    i18nKey="drive.searchResults"
                    count={searchResults.data.folders.length + searchResults.data.files.length}
                    components={{
                      query: <span className="text-textPrimary">{searchQuery}</span>,
                    }}
                  />
                </span>
              ) : (
                <span>{translate('drive.noResults')}</span>
              )}
            </div>
            {searchResults.data?.folders.map((f) => (
              <SearchFolderRow key={`f-${f.id}`} folder={f} onOpen={handleOpenFolder} />
            ))}
            {searchResults.data?.files.map((f) => (
              <SearchFileRow
                key={`x-${f.id}`}
                file={f}
                onOpen={(id) => {
                  router.push(fileHref(id))
                }}
              />
            ))}
            {searchResults.data &&
              searchResults.data.folders.length + searchResults.data.files.length === 0 && (
                <div className="px-3 py-3 text-center text-sm text-textMuted">
                  {translate('drive.nothingMatchedTryFewerDifferentWords')}
                </div>
              )}
          </Card>
        ) : loading ? (
          <div className="text-sm text-textMuted">{translate('common.loading')}</div>
        ) : empty && !creating ? (
          <EmptyState
            title={
              folder.id === 'root'
                ? translate('drive.yourDriveIsEmpty')
                : translate('drive.emptyFolder')
            }
            description={translate('drive.dropFilesHereOrUseTheUploadButton')}
            action={
              <div className="flex justify-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={handleStartCreate}
                  disabled={busy || creating}
                >
                  <FolderPlus className="mr-1 h-4 w-4" /> {translate('common.folder')}
                </Button>
                <Button type="button" onClick={pickFiles} disabled={busy}>
                  <Upload className="mr-1 h-4 w-4" /> {translate('common.upload')}
                </Button>
              </div>
            }
          />
        ) : empty ? null : viewMode === 'cards' ? (
          <div
            className="grid gap-3"
            style={{
              gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
            }}
          >
            {folders.map((f) => (
              <DriveFolderCard
                key={f.id}
                folder={f}
                onOpen={handleOpenFolder}
                onRename={(target, newName) => void renameItem('folder', target.id, newName)}
                onMove={handleMoveFolder}
                onDelete={(target) => void handleDeleteFolder(target)}
                busy={busy}
                selected={selectedFolderIds.has(f.id)}
                selectionActive={selectionActive}
                onToggleSelect={(target) => {
                  toggleFolderSelection(target.id)
                }}
              />
            ))}
            {files.map((f) => (
              <DriveCard
                key={f.id}
                file={f}
                fallbackIcon={surfaceIcon(f.surface)}
                onOpen={(id) => {
                  router.push(fileHref(id))
                }}
                onRename={(target, newName) => void renameItem('file', target.id, newName)}
                onMove={handleMoveFile}
                onDelete={(target) => void handleDeleteFile(target)}
                busy={busy}
                selected={selectedFileIds.has(f.id)}
                selectionActive={selectionActive}
                onToggleSelect={(target) => {
                  toggleFileSelection(target.id)
                }}
              />
            ))}
          </div>
        ) : (
          <Card padding="none" className="overflow-hidden">
            {folders.map((f) => (
              <FolderRow
                key={f.id}
                folder={f}
                onOpen={handleOpenFolder}
                onRename={(target) => {
                  handleStartRename({
                    kind: 'folder',
                    id: target.id,
                    name: target.name,
                  })
                }}
                onMove={handleMoveFolder}
                onDelete={(target) => void handleDeleteFolder(target)}
                renaming={renaming}
                draft={draft}
                setDraft={setDraft}
                commitRename={() => void commitRename()}
                cancelRename={cancelRename}
                busy={busy}
                selected={selectedFolderIds.has(f.id)}
                selectionActive={selectionActive}
                onToggleSelect={(target) => {
                  toggleFolderSelection(target.id)
                }}
              />
            ))}
            {files.map((f) => (
              <FileRow
                key={f.id}
                file={f}
                onOpen={(id) => {
                  router.push(fileHref(id))
                }}
                onRename={(target) => {
                  handleStartRename({
                    kind: 'file',
                    id: target.id,
                    name: target.name,
                  })
                }}
                onMove={handleMoveFile}
                onDelete={(target) => void handleDeleteFile(target)}
                renaming={renaming}
                draft={draft}
                setDraft={setDraft}
                commitRename={() => void commitRename()}
                cancelRename={cancelRename}
                busy={busy}
                selected={selectedFileIds.has(f.id)}
                selectionActive={selectionActive}
                onToggleSelect={(target) => {
                  toggleFileSelection(target.id)
                }}
              />
            ))}
          </Card>
        )}
      </div>

      {moveTarget && (
        <MoveDialog
          sources={moveTarget.sources}
          currentParentId={moveTarget.currentParentId}
          busy={busy}
          onCancel={handleCancelMove}
          onConfirm={(destinationId) => void handleConfirmMove(destinationId)}
        />
      )}

      {dragActive && (
        <div className="pointer-events-none fixed inset-0 z-40 flex items-center justify-center bg-background/80 backdrop-blur-sm">
          <div className="rounded-lg border-2 border-dashed border-primary/60 bg-surface/90 px-3 py-3 text-center shadow-2xl">
            <Upload className="mx-auto h-10 w-10 text-primary" />
            <div className="mt-3 text-sm font-medium text-textPrimary">
              <Trans
                i18nKey="drive.dropToFolder"
                components={{
                  folder: (
                    <span className="text-primary">
                      {folder.id === 'root' ? translate('common.drive') : folder.name}
                    </span>
                  ),
                }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default Drive
