import { TranslatedError } from '@/i18n/errors'
import i18n from '@/i18n'
import { useEffect, useRef, useState } from 'react'
import { FileType } from 'lucide-react'
import { getCachedThumbnail, setCachedThumbnail } from '@/utils/pdf/thumbnailCache'

interface PdfThumbnailProps {
  url: string
  cacheId: string
  revision?: number
}

const THUMB_WIDTH = 480

export const PdfThumbnail = ({ url, cacheId, revision = 0 }: PdfThumbnailProps) => {
  const [imgUrl, setImgUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const objectUrlRef = useRef<string | null>(null)

  useEffect(() => {
    const work = new AbortController()
    const isCancelled = (): boolean => work.signal.aborted
    setImgUrl(null)
    setFailed(false)

    const adoptBlob = (blob: Blob): void => {
      if (isCancelled()) return undefined
      const objUrl = URL.createObjectURL(blob)
      objectUrlRef.current = objUrl
      setImgUrl(objUrl)
    }

    const render = async (): Promise<void> => {
      const cached = await getCachedThumbnail('pdf', cacheId, revision)
      if (isCancelled()) return undefined
      if (cached) {
        adoptBlob(cached)
        return undefined
      }

      try {
        const { pdfjsLib, PDF_DOCUMENT_OPTIONS } = await import('@/utils/pdf/pdfjs')
        if (isCancelled()) return undefined

        const task = pdfjsLib.getDocument({ ...PDF_DOCUMENT_OPTIONS, url })
        const doc = await task.promise
        if (isCancelled()) {
          await doc.destroy()
          return undefined
        }
        const page = await doc.getPage(1)
        if (isCancelled()) {
          await doc.destroy()
          return undefined
        }
        const baseViewport = page.getViewport({ scale: 1 })
        const scale = THUMB_WIDTH / baseViewport.width
        const viewport = page.getViewport({ scale })
        const canvas = document.createElement('canvas')
        canvas.width = Math.ceil(viewport.width)
        canvas.height = Math.ceil(viewport.height)
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          await doc.destroy()
          throw new TranslatedError(i18n.t('errors.canvasUnavailable'))
        }
        await page.render({ canvasContext: ctx, viewport, canvas }).promise
        if (isCancelled()) {
          await doc.destroy()
          return undefined
        }
        const blob = await new Promise<Blob | null>((resolve) => {
          canvas.toBlob(
            (b) => {
              resolve(b)
            },
            'image/jpeg',
            0.7
          )
        })
        await doc.destroy()
        if (isCancelled() || !blob) return undefined
        void setCachedThumbnail('pdf', cacheId, revision, blob)
        adoptBlob(blob)
      } catch {
        if (!isCancelled()) setFailed(true)
      }
    }

    void render()

    return () => {
      work.abort()
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current)
        objectUrlRef.current = null
      }
    }
  }, [url, cacheId, revision])

  if (failed) {
    return (
      <div className="flex flex-1 items-center justify-center text-textMuted">
        <FileType className="h-10 w-10 text-danger/70" />
      </div>
    )
  }

  if (!imgUrl) {
    return (
      <div className="flex flex-1 items-center justify-center text-textMuted">
        <FileType className="h-10 w-10 animate-pulse opacity-60" />
      </div>
    )
  }

  return (
    <div className="flex flex-1 overflow-hidden bg-background/60">
      <img src={imgUrl} alt="" className="h-full w-full object-cover object-top" loading="lazy" />
    </div>
  )
}
