import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import { useCallback, useEffect, useRef, useState } from 'react'
import { pdfjsLib, PDF_DOCUMENT_OPTIONS } from '@/utils/pdf/pdfjs'

export interface PdfViewerProps {
  url: string
  renderMode?: 'single' | 'continuous' | undefined
  page?: number | undefined
  scale?: number | undefined
  width?: number | undefined
  spacing?: number | undefined
  backgroundColor?: string | undefined
  onLoadComplete?: ((numberOfPages: number, doc: PDFDocumentProxy) => void) | undefined
  onPageChanged?: ((page: number) => void) | undefined
  onPageRendered?: ((page: number) => void) | undefined
  onError?: ((error: unknown) => void) | undefined
  className?: string | undefined
}

export const PdfViewer = (props: PdfViewerProps) => {
  if (props.renderMode === 'continuous') {
    return <PdfContinuousViewer {...props} />
  }
  return <PdfSingleViewer {...props} />
}

const PdfSingleViewer = ({
  url,
  page = 1,
  scale = 1,
  width,
  backgroundColor,
  onLoadComplete,
  onPageRendered,
  onError,
  className,
}: PdfViewerProps) => {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null)
  const renderTaskRef = useRef<RenderTask | null>(null)

  useEffect(() => {
    const work = new AbortController()
    const isCancelled = (): boolean => work.signal.aborted
    setPdf(null)
    const task = pdfjsLib.getDocument({ ...PDF_DOCUMENT_OPTIONS, url })
    task.promise
      .then((doc) => {
        if (isCancelled()) {
          void doc.destroy()
          return undefined
        }
        setPdf(doc)
        onLoadComplete?.(doc.numPages, doc)
      })
      .catch((e: unknown) => {
        if (!isCancelled()) onError?.(e)
      })
    return () => {
      work.abort()
      void task.destroy()
    }
  }, [url])

  const renderPage = useCallback(
    async (
      doc: PDFDocumentProxy,
      pageNum: number,
      sc: number,
      pinnedWidth: number | undefined,
      bg: string | undefined
    ) => {
      const canvas = canvasRef.current
      if (!canvas) return undefined
      if (renderTaskRef.current) {
        renderTaskRef.current.cancel()
        renderTaskRef.current = null
      }
      try {
        const pdfPage = await doc.getPage(pageNum)
        const effectiveScale =
          pinnedWidth && pinnedWidth > 0
            ? pinnedWidth / pdfPage.getViewport({ scale: 1 }).width
            : sc
        const vp = pdfPage.getViewport({ scale: effectiveScale })
        canvas.width = Math.round(vp.width)
        canvas.height = Math.round(vp.height)
        const ctx = canvas.getContext('2d')
        if (!ctx) return undefined
        const task = pdfPage.render({ canvas, canvasContext: ctx, viewport: vp })
        renderTaskRef.current = task
        await task.promise
        if (bg) {
          ctx.save()
          ctx.globalCompositeOperation = 'destination-over'
          ctx.fillStyle = bg
          ctx.fillRect(0, 0, canvas.width, canvas.height)
          ctx.restore()
        }
        onPageRendered?.(pageNum)
      } catch (e: unknown) {
        if (!(e instanceof Error) || e.name !== 'RenderingCancelledException') onError?.(e)
      } finally {
        renderTaskRef.current = null
      }
    },
    []
  )

  useEffect(() => {
    if (pdf) void renderPage(pdf, page, scale, width, backgroundColor)
  }, [pdf, page, scale, width, backgroundColor, renderPage])

  return <canvas ref={canvasRef} className={className} />
}

const PdfContinuousViewer = ({
  url,
  page,
  scale = 1,
  width,
  spacing = 0,
  backgroundColor,
  onLoadComplete,
  onPageChanged,
  onPageRendered,
  onError,
  className,
}: PdfViewerProps) => {
  const containerRef = useRef<HTMLDivElement>(null)
  const pageEls = useRef<(HTMLDivElement | null)[]>([])
  const lastReportedRef = useRef<number | null>(null)
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null)
  const [pageSizes, setPageSizes] = useState<{ w: number; h: number }[] | null>(null)

  useEffect(() => {
    const work = new AbortController()
    const isCancelled = (): boolean => work.signal.aborted
    setPdf(null)
    setPageSizes(null)
    pageEls.current = []
    lastReportedRef.current = null
    const task = pdfjsLib.getDocument({ ...PDF_DOCUMENT_OPTIONS, url })
    task.promise
      .then(async (doc) => {
        if (isCancelled()) {
          void doc.destroy()
          return undefined
        }
        setPdf(doc)
        onLoadComplete?.(doc.numPages, doc)
        const pages = await Promise.all(
          Array.from({ length: doc.numPages }, (_, i) => doc.getPage(i + 1))
        )
        if (isCancelled()) return undefined
        const sizes = pages.map((p) => {
          const vp = p.getViewport({ scale: 1 })
          return { w: vp.width, h: vp.height }
        })
        setPageSizes(sizes)
      })
      .catch((e: unknown) => {
        if (!isCancelled()) onError?.(e)
      })
    return () => {
      work.abort()
      void task.destroy()
    }
  }, [url])

  useEffect(() => {
    const root = containerRef.current
    if (!root || !pageSizes || !onPageChanged) return undefined
    let rafId: number | null = null
    const handle = (): void => {
      if (rafId !== null) return undefined
      rafId = requestAnimationFrame(() => {
        rafId = null
        const mid = root.scrollTop + root.clientHeight / 2
        let current = 1
        for (let i = 0; i < pageEls.current.length; i++) {
          const el = pageEls.current[i]
          if (!el) continue
          if (el.offsetTop <= mid) current = i + 1
          else break
        }
        if (current !== lastReportedRef.current) {
          lastReportedRef.current = current
          onPageChanged(current)
        }
      })
    }
    root.addEventListener('scroll', handle, { passive: true })
    handle()
    return () => {
      root.removeEventListener('scroll', handle)
      if (rafId !== null) cancelAnimationFrame(rafId)
    }
  }, [pageSizes, onPageChanged])

  useEffect(() => {
    if (!pageSizes || !page) return undefined
    if (lastReportedRef.current === page) return undefined
    const root = containerRef.current
    const el = pageEls.current[page - 1]
    if (!root || !el) return undefined
    lastReportedRef.current = page
    root.scrollTo({ top: el.offsetTop, behavior: 'auto' })
  }, [pageSizes, page, scale, width])

  useEffect(() => {
    if (!pageSizes) return undefined
    const root = containerRef.current
    if (!root) return undefined
    const overflow = root.scrollWidth - root.clientWidth
    if (overflow > 0) root.scrollLeft = overflow / 2
  }, [pageSizes, scale, width])

  const prevWidthRef = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (!pageSizes) return undefined
    const prev = prevWidthRef.current
    prevWidthRef.current = width
    if (prev === undefined || prev === width) return undefined
    const root = containerRef.current
    if (!root) return undefined
    const currentPage = lastReportedRef.current ?? page ?? 1
    const el = pageEls.current[currentPage - 1]
    if (!el) return undefined
    root.scrollTop = el.offsetTop
  }, [pageSizes, width, page])

  return (
    <div
      ref={containerRef}
      className={className}
      style={{ overflow: 'auto', height: '100%', width: '100%' }}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: spacing,
          paddingBottom: spacing,
          minWidth: '100%',
          width: 'max-content',
        }}
      >
        {pdf && pageSizes
          ? pageSizes.map((size, i) => (
              <PdfPageItem
                key={`${url}#p${String(i + 1)}`}
                doc={pdf}
                pageNum={i + 1}
                naturalSize={size}
                scale={scale}
                width={width}
                backgroundColor={backgroundColor}
                scrollRoot={containerRef.current}
                onRendered={onPageRendered}
                onError={onError}
                attachRef={(el) => {
                  pageEls.current[i] = el
                }}
              />
            ))
          : null}
      </div>
    </div>
  )
}

interface PdfPageItemProps {
  doc: PDFDocumentProxy
  pageNum: number
  naturalSize: { w: number; h: number }
  scale: number
  width: number | undefined
  backgroundColor: string | undefined
  scrollRoot: HTMLElement | null
  onRendered?: ((page: number) => void) | undefined
  onError?: ((error: unknown) => void) | undefined
  attachRef: (el: HTMLDivElement | null) => void
}

const PdfPageItem = ({
  doc,
  pageNum,
  naturalSize,
  scale,
  width,
  backgroundColor,
  scrollRoot,
  onRendered,
  onError,
  attachRef,
}: PdfPageItemProps) => {
  const wrapperRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const renderTaskRef = useRef<RenderTask | null>(null)
  const renderedAtRef = useRef<{ scale: number; width: number | undefined } | null>(null)
  const [shouldRender, setShouldRender] = useState(false)

  useEffect(() => {
    const el = wrapperRef.current
    if (!el) return undefined
    const obs = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setShouldRender(true)
      },
      { root: scrollRoot, rootMargin: '500px' }
    )
    obs.observe(el)
    return () => {
      obs.disconnect()
    }
  }, [scrollRoot])

  useEffect(() => {
    if (!shouldRender) return undefined
    const canvas = canvasRef.current
    if (!canvas) return undefined
    const renderedAt = renderedAtRef.current
    if (renderedAt?.scale === scale && renderedAt.width === width) return undefined

    const work = new AbortController()
    const isCancelled = (): boolean => work.signal.aborted
    const run = async (): Promise<void> => {
      if (renderTaskRef.current) {
        renderTaskRef.current.cancel()
        renderTaskRef.current = null
      }
      try {
        const pdfPage = await doc.getPage(pageNum)
        if (isCancelled()) return undefined
        const effectiveScale =
          width && width > 0 ? width / pdfPage.getViewport({ scale: 1 }).width : scale
        const vp = pdfPage.getViewport({ scale: effectiveScale })
        canvas.width = Math.round(vp.width)
        canvas.height = Math.round(vp.height)
        const ctx = canvas.getContext('2d')
        if (!ctx) return undefined
        const task = pdfPage.render({ canvas, canvasContext: ctx, viewport: vp })
        renderTaskRef.current = task
        await task.promise
        if (isCancelled()) return undefined
        if (backgroundColor) {
          ctx.save()
          ctx.globalCompositeOperation = 'destination-over'
          ctx.fillStyle = backgroundColor
          ctx.fillRect(0, 0, canvas.width, canvas.height)
          ctx.restore()
        }
        renderedAtRef.current = { scale, width }
        onRendered?.(pageNum)
      } catch (e: unknown) {
        if (!(e instanceof Error) || e.name !== 'RenderingCancelledException') onError?.(e)
      } finally {
        renderTaskRef.current = null
      }
    }
    void run()
    return () => {
      work.abort()
    }
  }, [shouldRender, scale, width, backgroundColor, doc, pageNum])

  const targetWidth = width && width > 0 ? width : naturalSize.w * scale
  const targetHeight = naturalSize.h * (targetWidth / naturalSize.w)

  return (
    <div
      ref={(el) => {
        wrapperRef.current = el
        attachRef(el)
      }}
      style={{
        width: targetWidth,
        height: targetHeight,
        backgroundColor: backgroundColor ?? 'transparent',
      }}
    >
      <canvas ref={canvasRef} style={{ display: 'block', width: '100%', height: '100%' }} />
    </div>
  )
}
