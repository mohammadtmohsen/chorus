import { TranslatedError } from '@/i18n/errors'
import i18n from '@/i18n'
import { useEffect, useRef, useState } from 'react'
import { FileImage } from 'lucide-react'
import { getCachedThumbnail, setCachedThumbnail } from '@/utils/pdf/thumbnailCache'

interface ImageThumbnailProps {
  url: string
  cacheId: string
  revision?: number
}

const THUMB_WIDTH = 480

export const ImageThumbnail = ({ url, cacheId, revision = 0 }: ImageThumbnailProps) => {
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
      const cached = await getCachedThumbnail('image', cacheId, revision)
      if (isCancelled()) return undefined
      if (cached) {
        adoptBlob(cached)
        return undefined
      }

      try {
        const img = new Image()
        img.decoding = 'async'
        await new Promise<void>((resolve, reject) => {
          img.onload = () => {
            resolve()
          }
          img.onerror = () => {
            reject(new TranslatedError(i18n.t('errors.imageDecodeFailed')))
          }
          img.src = url
        })
        if (isCancelled()) return undefined

        const scale = Math.min(1, THUMB_WIDTH / img.naturalWidth)
        const w = Math.max(1, Math.round(img.naturalWidth * scale))
        const h = Math.max(1, Math.round(img.naturalHeight * scale))
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new TranslatedError(i18n.t('errors.canvasUnavailable'))
        ctx.drawImage(img, 0, 0, w, h)
        const blob = await new Promise<Blob | null>((resolve) => {
          canvas.toBlob(
            (b) => {
              resolve(b)
            },
            'image/jpeg',
            0.85
          )
        })
        if (isCancelled() || !blob) return undefined
        void setCachedThumbnail('image', cacheId, revision, blob)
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
        <FileImage className="h-10 w-10 text-primary/70" />
      </div>
    )
  }

  if (!imgUrl) {
    return (
      <div className="flex flex-1 items-center justify-center text-textMuted">
        <FileImage className="h-10 w-10 animate-pulse opacity-60" />
      </div>
    )
  }

  return (
    <div className="flex flex-1 overflow-hidden bg-background/60">
      <img
        src={imgUrl}
        alt=""
        className="h-full w-full object-cover object-top"
        loading="lazy"
        decoding="async"
      />
    </div>
  )
}
