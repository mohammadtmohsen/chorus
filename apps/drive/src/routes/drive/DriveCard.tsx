import i18n from '@/i18n'
import { useTranslation } from 'react-i18next'
import type { ReactNode } from 'react'
import {
  FileJson,
  FileText,
  FileType,
  Folder,
  Hash,
  Image as ImageIcon,
  Sheet as SheetIcon,
  Shapes,
  MoveRight,
  Trash2,
  NotebookTabs,
  Download,
} from 'lucide-react'
import type { DriveFile, DriveFolder, NotebookTabType, DriveFilePreview } from '@/types/drive'
import { formatRelative, formatTimestamp, formatBytes } from '@/utils/formatters'
import { Button, FilePreviewCard, ImageThumbnail, PdfThumbnail } from '@/components/ui'
import { useFileObjectUrl } from '@/utils/blobUrl'
import { EXPORTABLE_SURFACES, runExport } from '@/routes/drive/exportAction'

const SURFACE_LABEL: Record<string, string> = {
  pdf: i18n.t('fileTypes.pdf'),
  image: i18n.t('fileTypes.image'),
  word: i18n.t('fileTypes.document'),
  excel: i18n.t('fileTypes.sheet'),
  diagram: i18n.t('fileTypes.diagram'),
  md: i18n.t('fileTypes.markdown'),
  json: i18n.t('fileTypes.json'),
  notebook: i18n.t('fileTypes.notebook'),
  text: i18n.t('fileTypes.text'),
  other: i18n.t('fileTypes.file'),
}

const NOTEBOOK_TAB_ICON: Record<NotebookTabType, typeof FileText> = {
  word: FileText,
  excel: SheetIcon,
  diagram: Shapes,
  md: Hash,
  json: FileJson,
  pdf: FileType,
  image: ImageIcon,
  folder: Folder,
}

interface DriveFolderCardProps {
  folder: DriveFolder
  onOpen: (id: string) => void
  onRename: (folder: DriveFolder, newName: string) => void
  onMove: (folder: DriveFolder) => void
  onDelete: (folder: DriveFolder) => void
  busy: boolean
  selected?: boolean
  selectionActive?: boolean
  onToggleSelect?: (folder: DriveFolder) => void
}

const folderItemLabel = (n: number): string => i18n.t('common.itemCount', { count: n })

export const DriveFolderCard = ({
  folder,
  onOpen,
  onRename,
  onMove,
  onDelete,
  busy,
  selected = false,
  selectionActive = false,
  onToggleSelect,
}: DriveFolderCardProps) => {
  const { t: translate } = useTranslation()
  return (
    <FilePreviewCard
      name={folder.name}
      onOpen={() => {
        onOpen(folder.id)
      }}
      onRename={(newName) => {
        onRename(folder, newName)
      }}
      footerIcon={<Folder className="h-3.5 w-3.5 text-primary" />}
      metaTitle={translate('drive.modifiedAt', { time: formatTimestamp(folder.updatedAt) })}
      meta={
        <>
          <span className="truncate">
            {translate('drive.modifiedAt', { time: formatRelative(folder.updatedAt) })}
          </span>
          {folder.childCount !== undefined && (
            <span className="shrink-0">{folderItemLabel(folder.childCount)}</span>
          )}
        </>
      }
      renderPreview={
        <div className="flex flex-1 flex-col items-center justify-center gap-2 text-textPrimary">
          <Folder className="h-10 w-10 text-primary" />
          {folder.childCount !== undefined && folder.childCount > 0 && (
            <span className="text-[10px] uppercase tracking-wide text-textMuted">
              {folderItemLabel(folder.childCount)}
            </span>
          )}
        </div>
      }
      {...(onToggleSelect
        ? {
            selectable: {
              selected,
              selectionActive,
              onToggle: () => {
                onToggleSelect(folder)
              },
            },
          }
        : {})}
      actions={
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
    />
  )
}

interface DriveCardProps {
  file: DriveFile
  fallbackIcon: ReactNode
  onOpen: (id: string) => void
  onRename: (file: DriveFile, newName: string) => void
  onMove: (file: DriveFile) => void
  onDelete: (file: DriveFile) => void
  busy: boolean
  selected?: boolean
  selectionActive?: boolean
  onToggleSelect?: (file: DriveFile) => void
}

const CardBody = ({
  preview,
  fallbackIcon,
}: {
  preview: DriveFilePreview | undefined
  fallbackIcon: ReactNode
}) => {
  const { t: translate } = useTranslation()
  if (!preview) {
    return (
      <div className="flex flex-1 items-center justify-center text-textMuted">
        <span className="scale-[2.5]">{fallbackIcon}</span>
      </div>
    )
  }

  switch (preview.kind) {
    case 'word':
      return (
        <div className="relative flex-1 overflow-hidden px-3 py-2">
          <p className="line-clamp-5 text-[11px] leading-relaxed text-textPrimary">
            {preview.text || (
              <span className="italic text-textMuted">{translate('drive.emptyDocument')}</span>
            )}
          </p>
          {(preview.hasSheet || preview.hasDiagram) && (
            <div className="absolute right-1 top-1 flex gap-1">
              {preview.hasSheet && (
                <span
                  className="flex h-4 w-4 items-center justify-center rounded bg-success/15 text-success"
                  title={translate('drive.containsASheetBlock')}
                >
                  <SheetIcon className="h-2.5 w-2.5" />
                </span>
              )}
              {preview.hasDiagram && (
                <span
                  className="flex h-4 w-4 items-center justify-center rounded bg-accent/15 text-accent"
                  title={translate('drive.containsADiagramBlock')}
                >
                  <Shapes className="h-2.5 w-2.5" />
                </span>
              )}
            </div>
          )}
        </div>
      )

    case 'sheet':
      return (
        <div className="flex flex-1 items-center justify-center bg-background/40 px-2 py-2">
          <div
            className="grid w-full gap-px bg-border"
            style={{ gridTemplateColumns: 'repeat(5, minmax(0, 1fr))' }}
          >
            {preview.cells.flatMap((row, r) =>
              row.map((cell, c) => (
                <div
                  key={`${String(r)}-${String(c)}`}
                  className="truncate bg-surface px-1 py-0.5 text-center font-mono text-[9px] text-textPrimary"
                >
                  {cell || ' '}
                </div>
              ))
            )}
          </div>
        </div>
      )

    case 'diagram': {
      const { bounds, count, elements } = preview
      if (count === 0 || (bounds.w === 0 && bounds.h === 0)) {
        return (
          <div className="flex flex-1 items-center justify-center text-textMuted">
            <Shapes className="h-10 w-10 text-accent/60" />
          </div>
        )
      }
      const vbW = Math.max(1, bounds.w)
      const vbH = Math.max(1, bounds.h)
      const sw = Math.max(vbW, vbH) * 0.005
      return (
        <div className="flex flex-1 items-center justify-center bg-background/40 p-1">
          <svg
            viewBox={`0 0 ${String(vbW)} ${String(vbH)}`}
            preserveAspectRatio="xMidYMid meet"
            width="100%"
            height="100%"
            stroke="currentColor"
            strokeWidth={sw}
            fill="none"
            className="text-textSecondary"
          >
            {elements.length === 0 ? (
              <rect
                x={vbW * 0.25}
                y={vbH * 0.25}
                width={vbW * 0.5}
                height={vbH * 0.5}
                strokeDasharray={`${String(sw * 4)} ${String(sw * 4)}`}
              />
            ) : (
              elements.map((el, i) => {
                const { type, x, y, w, h } = el
                const key = `${String(i)}-${type}`
                if (
                  type === 'rectangle' ||
                  type === 'frame' ||
                  type === 'embeddable' ||
                  type === 'magicframe'
                ) {
                  return <rect key={key} x={x} y={y} width={w} height={h} />
                }
                if (type === 'ellipse') {
                  return <ellipse key={key} cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} />
                }
                if (type === 'diamond') {
                  const centerX = x + w / 2
                  const centerY = y + h / 2
                  return (
                    <polygon
                      key={key}
                      points={`${String(centerX)},${String(y)} ${String(x + w)},${String(centerY)} ${String(centerX)},${String(y + h)} ${String(x)},${String(centerY)}`}
                    />
                  )
                }
                if (type === 'arrow') {
                  return (
                    <line
                      key={key}
                      x1={x}
                      y1={y + h / 2}
                      x2={x + w}
                      y2={y + h / 2}
                      markerEnd="url(#diag-arrow)"
                    />
                  )
                }
                if (type === 'line') {
                  return <line key={key} x1={x} y1={y} x2={x + w} y2={y + h} />
                }
                if (type === 'text') {
                  return (
                    <rect
                      key={key}
                      x={x}
                      y={y + h * 0.3}
                      width={w}
                      height={h * 0.4}
                      fill="currentColor"
                      opacity={0.6}
                      stroke="none"
                    />
                  )
                }
                if (type === 'freedraw') {
                  return (
                    <path
                      key={key}
                      d={`M ${String(x)} ${String(y + h / 2)} q ${String(w * 0.25)} ${String(-h * 0.5)} ${String(w * 0.5)} 0 t ${String(w * 0.5)} 0`}
                    />
                  )
                }
                if (type === 'image') {
                  return (
                    <rect
                      key={key}
                      x={x}
                      y={y}
                      width={w}
                      height={h}
                      strokeDasharray={`${String(sw * 4)} ${String(sw * 4)}`}
                    />
                  )
                }
                return <rect key={key} x={x} y={y} width={w} height={h} opacity={0.6} />
              })
            )}
            <defs>
              <marker
                id="diag-arrow"
                viewBox="0 0 6 6"
                refX="5"
                refY="3"
                markerWidth={Math.max(4, sw * 30)}
                markerHeight={Math.max(4, sw * 30)}
                orient="auto"
              >
                <path d="M 0 0 L 6 3 L 0 6 z" fill="currentColor" />
              </marker>
            </defs>
          </svg>
        </div>
      )
    }

    case 'md':
      return (
        <div className="flex-1 overflow-hidden px-3 py-2">
          <pre className="line-clamp-5 whitespace-pre-wrap font-mono text-[10px] leading-relaxed text-textMuted">
            {preview.text || <span className="italic">{translate('drive.emptyFile')}</span>}
          </pre>
        </div>
      )

    case 'json':
      return (
        <div className="flex-1 overflow-hidden px-3 py-2">
          {preview.keys.length === 0 ? (
            <p className="font-mono text-[10px] italic text-textMuted">{'{}'}</p>
          ) : (
            <ul className="space-y-0.5">
              {preview.keys.slice(0, 5).map((k) => (
                <li key={k} className="truncate font-mono text-[10px] text-textPrimary">
                  <span className="text-accent">&quot;</span>
                  {k}
                  <span className="text-accent">&quot;</span>
                </li>
              ))}
              {preview.keys.length > 5 && (
                <li className="font-mono text-[10px] text-textMuted">
                  {translate('drive.moreKeys', { count: preview.keys.length - 5 })}
                </li>
              )}
            </ul>
          )}
        </div>
      )

    case 'notebook':
      return (
        <div className="relative flex-1 overflow-hidden px-3 py-2">
          <div className="mb-1.5 flex items-center gap-1">
            <NotebookTabs className="h-3 w-3 text-primary" />
            <span className="text-[10px] font-medium text-textMuted">
              {translate('notebook.tabCount', { count: preview.tabCount })}
            </span>
            <span className="ml-auto flex items-center gap-0.5">
              {preview.types.slice(0, 6).map((t, i) => {
                const Icon = NOTEBOOK_TAB_ICON[t]
                return (
                  <span
                    key={i}
                    className="flex h-4 w-4 items-center justify-center rounded bg-surfaceLight text-textSecondary"
                  >
                    <Icon className="h-2.5 w-2.5" />
                  </span>
                )
              })}
            </span>
          </div>
          <p className="line-clamp-4 text-[11px] leading-relaxed text-textPrimary">
            {preview.text || (
              <span className="italic text-textMuted">{translate('drive.emptyNotebook')}</span>
            )}
          </p>
        </div>
      )

    case 'binary':
      return (
        <div className="flex flex-1 items-center justify-center text-textMuted">
          <span className="scale-[2.5]">{fallbackIcon}</span>
        </div>
      )

    default:
      return null
  }
}

export const DriveCard = ({
  file,
  fallbackIcon,
  onOpen,
  onRename,
  onMove,
  onDelete,
  busy,
  selected = false,
  selectionActive = false,
  onToggleSelect,
}: DriveCardProps) => {
  const { t: translate } = useTranslation()
  const needsBlob = file.surface === 'pdf' || file.surface === 'image'
  const objectUrl = useFileObjectUrl(file.id, needsBlob)

  const preview =
    file.surface === 'pdf' && objectUrl ? (
      <PdfThumbnail url={objectUrl} cacheId={file.id} revision={file.revision ?? 1} />
    ) : file.surface === 'image' && objectUrl ? (
      <ImageThumbnail url={objectUrl} cacheId={file.id} revision={file.revision ?? 1} />
    ) : (
      <CardBody preview={file.preview} fallbackIcon={fallbackIcon} />
    )

  return (
    <FilePreviewCard
      name={file.name}
      onOpen={() => {
        onOpen(file.id)
      }}
      onRename={(newName) => {
        onRename(file, newName)
      }}
      renderPreview={preview}
      footerIcon={fallbackIcon}
      metaTitle={translate('drive.modifiedAt', { time: formatTimestamp(file.updatedAt) })}
      meta={
        <>
          <span className="truncate">
            {translate('drive.modifiedAt', { time: formatRelative(file.updatedAt) })}
          </span>
          <span className="shrink-0">
            {file.sizeBytes > 0
              ? formatBytes(file.sizeBytes)
              : (SURFACE_LABEL[file.surface] ?? file.surface)}
          </span>
        </>
      }
      {...(onToggleSelect
        ? {
            selectable: {
              selected,
              selectionActive,
              onToggle: () => {
                onToggleSelect(file)
              },
            },
          }
        : {})}
      actions={
        <>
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
        </>
      }
    />
  )
}
