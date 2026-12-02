import i18n from '@/i18n'
import { useTranslation } from 'react-i18next'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, FileText, Image as ImageIcon, Pencil, Trash2, X } from 'lucide-react'
import { cx } from '../utils/cx'
import { Button } from './Button'
import { CardSelectToggle } from './CardSelectToggle'
import { PdfThumbnail } from './PdfThumbnail'
import { ImageThumbnail } from './ImageThumbnail'

export interface FilePreviewCardProps {
  name: string
  onOpen?: () => void

  mimeType?: string
  url?: string
  cacheId?: string
  revision?: number
  renderPreview?: ReactNode

  footerIcon?: ReactNode
  meta?: ReactNode
  metaTitle?: string

  selectable?: {
    selected: boolean
    selectionActive: boolean
    onToggle: () => void
  }
  selected?: boolean

  actions?: ReactNode
  onDelete?: () => void
  deleteLabel?: string

  onRename?: (newName: string) => void
  renameLabel?: string

  className?: string
}

const isPdf = (mime: string): boolean => mime === 'application/pdf'
const isImage = (mime: string): boolean => mime.startsWith('image/')

export const FilePreviewCard = ({
  name,
  onOpen,
  mimeType,
  url,
  cacheId,
  revision = 0,
  renderPreview,
  footerIcon,
  meta,
  metaTitle,
  selectable,
  selected,
  actions,
  onDelete,
  deleteLabel = i18n.t('common.delete'),
  onRename,
  renameLabel = i18n.t('common.rename'),
  className,
}: FilePreviewCardProps) => {
  const { t: translate } = useTranslation()
  const isSelected = selectable?.selected ?? selected ?? false
  const DefaultFooterIcon = mimeType && isImage(mimeType) ? ImageIcon : FileText

  const [renaming, setRenaming] = useState(false)
  const [draft, setDraft] = useState(name)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (renaming) {
      setDraft(name)
      requestAnimationFrame(() => {
        const el = inputRef.current
        if (!el) return undefined
        el.focus()
        const dot = name.lastIndexOf('.')
        el.setSelectionRange(0, dot > 0 ? dot : name.length)
      })
    }
  }, [renaming, name])

  const commitRename = (): void => {
    const next = draft.trim()
    setRenaming(false)
    if (next && next !== name) onRename?.(next)
  }

  const preview =
    renderPreview ??
    (mimeType && url && isPdf(mimeType) ? (
      <PdfThumbnail url={url} cacheId={cacheId ?? name} revision={revision} />
    ) : mimeType && url && isImage(mimeType) ? (
      <ImageThumbnail url={url} cacheId={cacheId ?? name} revision={revision} />
    ) : (
      <div className="flex flex-1 items-center justify-center text-textMuted">
        <FileText className="h-10 w-10 text-primary/70" />
      </div>
    ))

  return (
    <div
      className={cx(
        'group relative flex aspect-square flex-col overflow-hidden rounded-md border bg-surface/60 transition hover:bg-surface/80',
        isSelected ? 'border-primary ring-1 ring-primary/40' : 'border-border',
        className
      )}
    >
      {selectable && (
        <CardSelectToggle
          selected={selectable.selected}
          selectionActive={selectable.selectionActive}
          onToggle={selectable.onToggle}
        />
      )}

      <button
        type="button"
        onClick={onOpen}
        className="flex flex-1 flex-col overflow-hidden text-left"
        aria-label={translate('preview.openFile', { name })}
      >
        {preview}
      </button>

      {(Boolean(actions) || onDelete !== undefined) && (
        <div className="absolute right-1.5 top-1.5 z-10 flex items-center gap-0.5 rounded-md border border-border bg-surface/85 px-1 py-0.5 opacity-0 shadow-sm backdrop-blur transition group-hover:opacity-100">
          {actions ?? (
            <Button
              type="button"
              size="xs"
              variant="ghost-danger"
              tooltip={deleteLabel}
              aria-label={deleteLabel}
              onClick={(e) => {
                e.stopPropagation()
                onDelete?.()
              }}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      )}

      <div className="relative flex items-center gap-1.5 border-t border-border/60 bg-background/40 px-2 py-1.5">
        {meta != null && (
          <div
            className="pointer-events-none absolute inset-x-0 bottom-full flex items-center justify-between gap-2 border-t border-border/60 bg-background/90 px-2 py-1 text-[10px] text-textMuted opacity-0 backdrop-blur transition group-hover:opacity-100"
            title={metaTitle}
          >
            {meta}
          </div>
        )}
        <span className="shrink-0 text-textMuted">
          {footerIcon ?? <DefaultFooterIcon className="h-3.5 w-3.5" />}
        </span>
        {renaming ? (
          <>
            <input
              ref={inputRef}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitRename()
                if (e.key === 'Escape') setRenaming(false)
              }}
              onBlur={commitRename}
              className="min-w-0 flex-1 rounded border border-primary/55 bg-background px-1 py-0.5 text-xs text-textPrimary focus:outline-none"
            />
            <button
              type="button"
              aria-label={translate('preview.confirmRename')}
              title={translate('common.rename')}
              onMouseDown={(e) => {
                e.preventDefault()
                commitRename()
              }}
              className="shrink-0 rounded p-0.5 text-textMuted transition hover:text-success"
            >
              <Check className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label={translate('preview.cancelRename')}
              title={translate('common.cancel')}
              onMouseDown={(e) => {
                e.preventDefault()
                setRenaming(false)
              }}
              className="shrink-0 rounded p-0.5 text-textMuted transition hover:text-danger"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </>
        ) : (
          <>
            <span
              className="min-w-0 flex-1 truncate text-xs text-textPrimary"
              onDoubleClick={
                onRename
                  ? () => {
                      setRenaming(true)
                    }
                  : undefined
              }
              title={onRename ? translate('common.doubleClickToRename', { name }) : name}
            >
              {name}
            </span>
            {onRename && (
              <button
                type="button"
                aria-label={renameLabel}
                title={renameLabel}
                onClick={(e) => {
                  e.stopPropagation()
                  setRenaming(true)
                }}
                className="shrink-0 rounded p-0.5 text-textMuted opacity-0 transition hover:text-primary group-hover:opacity-100"
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
            )}
          </>
        )}
      </div>
    </div>
  )
}
