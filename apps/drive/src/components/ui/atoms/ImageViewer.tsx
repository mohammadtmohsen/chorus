import { useTranslation } from 'react-i18next'
import { useEffect, useRef, useState } from 'react'
import { Download, X, ZoomIn, ZoomOut } from 'lucide-react'

export interface ImageViewerProps {
  url: string
  downloadUrl?: string
  name: string
  onClose: () => void
  embedded?: boolean | undefined
}

export const ImageViewer = ({
  url,
  downloadUrl,
  name,
  onClose,
  embedded = false,
}: ImageViewerProps) => {
  const { t: translate } = useTranslation()
  const [scale, setScale] = useState(1)
  const [failed, setFailed] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !embedded) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose, embedded])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return undefined
    let raf2 = 0
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        el.scrollLeft = Math.max(0, (el.scrollWidth - el.clientWidth) / 2)
        el.scrollTop = Math.max(0, (el.scrollHeight - el.clientHeight) / 2)
      })
    })
    return () => {
      cancelAnimationFrame(raf1)
      cancelAnimationFrame(raf2)
    }
  }, [scale])

  const dl = downloadUrl ?? url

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

        <button
          type="button"
          onClick={() => {
            setScale((s) => Math.max(0.25, parseFloat((s - 0.25).toFixed(2))))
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
            setScale((s) => Math.min(4, parseFloat((s + 0.25).toFixed(2))))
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

      <div
        ref={scrollRef}
        className="flex flex-1 cursor-zoom-in overflow-auto bg-zinc-900 p-3"
        onClick={() => {
          setScale((s) => (s === 1 ? 2 : 1))
        }}
      >
        {failed ? (
          <p className="m-auto text-sm text-danger">{translate('errors.imageLoadFailed')}</p>
        ) : (
          <img
            src={url}
            alt={name}
            onError={() => {
              setFailed(true)
            }}
            style={{
              maxWidth: `${String(scale * 100)}%`,
              maxHeight: `${String(scale * 100)}%`,
            }}
            className="m-auto block object-contain shadow-2xl"
          />
        )}
      </div>
    </div>
  )
}
