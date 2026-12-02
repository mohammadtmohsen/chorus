import { errorMessage, TranslatedError } from '@/i18n/errors'
import { useTranslation } from 'react-i18next'
import { useEffect, useState } from 'react'
import { Download, X } from 'lucide-react'

export interface TextViewerProps {
  url: string
  downloadUrl?: string
  name: string
  ext: string
  onClose: () => void
}

const SIZE_LIMIT = 2 * 1024 * 1024

const prettyJson = (raw: string): string => {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2)
  } catch {
    return raw
  }
}

export const TextViewer = ({ url, downloadUrl, name, ext, onClose }: TextViewerProps) => {
  const { t: translate } = useTranslation()
  const [content, setContent] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [truncated, setTruncated] = useState(false)

  useEffect(() => {
    const ab = new AbortController()
    setLoading(true)
    setError(null)
    setContent(null)
    setTruncated(false)

    void (async () => {
      try {
        const res = await fetch(url, { signal: ab.signal })
        if (!res.ok)
          throw new TranslatedError(translate('errors.fileHttpFailure', { status: res.status }))

        const tooLarge = (): void => {
          if (ab.signal.aborted) return undefined
          setTruncated(true)
          setContent(null)
          setError(translate('preview.inlineTooLarge'))
        }

        const length = Number(res.headers.get('content-length') ?? '0')
        if (length > SIZE_LIMIT) {
          tooLarge()
          return undefined
        }

        const text = await res.text()
        if (ab.signal.aborted) return undefined
        if (text.length > SIZE_LIMIT) {
          tooLarge()
          return undefined
        }
        setContent(ext === '.json' ? prettyJson(text) : text)
      } catch (e: unknown) {
        if (!ab.signal.aborted && (!(e instanceof Error) || e.name !== 'AbortError')) {
          setError(errorMessage(e, translate('errors.fileLoadFailed')))
        }
      } finally {
        if (!ab.signal.aborted) setLoading(false)
      }
    })()

    return () => {
      ab.abort()
    }
  }, [url, ext, translate])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  const dl = downloadUrl ?? url

  return (
    <div className="absolute inset-0 z-50 flex flex-col bg-background">
      <div className="flex h-[50px] shrink-0 items-center gap-2 border-b border-border px-3">
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1.5 text-textSecondary transition-colors hover:bg-surfaceLight hover:text-textPrimary"
          aria-label={translate('common.close')}
        >
          <X className="h-4 w-4" />
        </button>

        <span className="min-w-0 flex-1 truncate text-sm text-textPrimary">{name}</span>

        {truncated && (
          <span className="text-xs text-accent">{translate('preview.tooLargeToPreview')}</span>
        )}

        <a
          href={dl}
          download={name}
          className="rounded p-1.5 text-textSecondary transition-colors hover:bg-surfaceLight hover:text-textPrimary"
          aria-label={translate('common.download')}
        >
          <Download className="h-4 w-4" />
        </a>
      </div>

      <div className="flex-1 overflow-y-auto overflow-x-hidden p-3">
        {loading && <p className="text-sm text-textMuted">{translate('common.loading')}</p>}
        {error && <p className="text-sm text-danger">{error}</p>}
        {content !== null && (
          <pre className="whitespace-pre-wrap wrap-break-word font-mono text-xs leading-relaxed text-textPrimary">
            {content}
          </pre>
        )}
      </div>
    </div>
  )
}
