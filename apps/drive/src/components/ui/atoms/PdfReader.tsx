import { useTranslation } from 'react-i18next'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, X, ZoomIn, ZoomOut } from 'lucide-react'
import { PdfViewer } from './PdfViewer'

export interface PdfReaderProps {
  url: string
  downloadUrl?: string
  name: string
  onClose: () => void
  embedded?: boolean | undefined
}

const MIN_SCALE = 0.5
const MAX_SCALE = 3

export const PdfReader = ({
  url,
  downloadUrl,
  name,
  onClose,
  embedded = false,
}: PdfReaderProps) => {
  const { t: translate } = useTranslation()
  const containerRef = useRef<HTMLDivElement>(null)
  const [page, setPage] = useState(1)
  const [total, setTotal] = useState(0)
  const [scale, setScale] = useState(1)
  const [viewportWidth, setViewportWidth] = useState<number | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    setLoaded(false)
    setError(null)
    setPage(1)
    setTotal(0)
  }, [url])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        if (!embedded) onClose()
        return undefined
      }
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        setPage((p) => Math.min(total || 1, p + 1))
      }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        setPage((p) => Math.max(1, p - 1))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose, total, embedded])

  useLayoutEffect(() => {
    const el = containerRef.current
    if (!el) return undefined
    const update = (): void => {
      setViewportWidth(el.clientWidth)
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => {
      ro.disconnect()
    }
  }, [])

  const dl = downloadUrl ?? url
  const pageWidth =
    viewportWidth !== undefined
      ? Math.max(120, Math.floor(viewportWidth * scale * 0.96))
      : undefined

  return (
    <div
      className={
        embedded
          ? 'relative flex h-full w-full flex-col bg-background'
          : 'absolute inset-0 z-50 flex flex-col bg-background'
      }
    >
      <div className="flex h-[50px] shrink-0 items-center gap-2 border-b border-border px-3">
        {!embedded && (
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1.5 text-textSecondary transition-colors hover:bg-surfaceLight hover:text-textPrimary"
            aria-label={translate('common.close')}
          >
            <X className="h-4 w-4" />
          </button>
        )}

        <span className="min-w-0 flex-1 truncate text-sm text-textPrimary">{name}</span>

        {total > 0 && (
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                setPage((p) => Math.max(1, p - 1))
              }}
              disabled={page <= 1}
              className="rounded p-1.5 text-textSecondary transition-colors hover:bg-surfaceLight disabled:opacity-30"
              aria-label={translate('preview.previousPage')}
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="w-20 text-center text-xs text-textSecondary">
              {page} / {total}
            </span>
            <button
              type="button"
              onClick={() => {
                setPage((p) => Math.min(total, p + 1))
              }}
              disabled={page >= total}
              className="rounded p-1.5 text-textSecondary transition-colors hover:bg-surfaceLight disabled:opacity-30"
              aria-label={translate('preview.nextPage')}
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={() => {
            setScale((s) => Math.max(MIN_SCALE, parseFloat((s - 0.25).toFixed(2))))
          }}
          className="rounded p-1.5 text-textSecondary transition-colors hover:bg-surfaceLight"
          aria-label={translate('preview.zoomOut')}
        >
          <ZoomOut className="h-4 w-4" />
        </button>
        <span className="w-10 text-center text-xs text-textMuted">{Math.round(scale * 100)}%</span>
        <button
          type="button"
          onClick={() => {
            setScale((s) => Math.min(MAX_SCALE, parseFloat((s + 0.25).toFixed(2))))
          }}
          className="rounded p-1.5 text-textSecondary transition-colors hover:bg-surfaceLight"
          aria-label={translate('preview.zoomIn')}
        >
          <ZoomIn className="h-4 w-4" />
        </button>

        <a
          href={dl}
          download={name}
          className="rounded p-1.5 text-textSecondary transition-colors hover:bg-surfaceLight hover:text-textPrimary"
          aria-label={translate('common.download')}
        >
          <Download className="h-4 w-4" />
        </a>
      </div>

      <div ref={containerRef} className="relative flex-1 overflow-hidden bg-zinc-900">
        {!loaded && !error && (
          <div className="absolute inset-0 flex items-center justify-center">
            <p className="text-sm text-textMuted">{translate('preview.loadingPdf')}</p>
          </div>
        )}
        {error && (
          <div className="absolute inset-0 flex items-center justify-center">
            <p className="text-sm text-danger">{error}</p>
          </div>
        )}
        <PdfViewer
          url={url}
          renderMode="continuous"
          page={page}
          width={pageWidth}
          spacing={8}
          backgroundColor="#ffffff"
          onLoadComplete={(numberOfPages) => {
            setTotal(numberOfPages)
            setLoaded(true)
          }}
          onPageChanged={(p) => {
            setPage(p)
          }}
          onError={() => {
            setError(translate('errors.pdfLoadFailed'))
          }}
          className="h-full w-full"
        />
      </div>
    </div>
  )
}
