import { errorMessage } from '@/i18n/errors'
import i18n from '@/i18n'
import { useTranslation } from 'react-i18next'
import { useEffect, useId, useRef, useState } from 'react'
import type { IWorkbookData } from '@univerjs/presets'
import './HubSheet.css'

export interface HubSheetProps {
  snapshot?: IWorkbookData | null
  onSnapshotChange?: ((snapshot: IWorkbookData) => void) | undefined
  onDirty?: ((snapshot: IWorkbookData) => void) | undefined
  height?: number | undefined
  bare?: boolean
  fill?: boolean
}

const MIN_VISIBLE_ROWS = 8
const PADDING_ROWS = 4
const MIN_HEIGHT_PX = 360
const HEADER_HEIGHT_PX = 30
const FOOTER_HEIGHT_PX = 30
const TOOLBAR_HEIGHT_PX = 84
const FORMULA_BAR_HEIGHT_PX = 30
const SCROLLBAR_HEIGHT_PX = 12

const SAVE_DEBOUNCE_MS = 1000

export const HubSheet = ({
  snapshot,
  onSnapshotChange,
  onDirty,
  height,
  bare = false,
  fill = false,
}: HubSheetProps) => {
  const { t: translate } = useTranslation()
  const containerId = useId().replace(/[:_]/g, '-')
  const containerRef = useRef<HTMLDivElement>(null)
  const disposeRef = useRef<(() => void) | null>(null)
  const saveTimerRef = useRef<number | null>(null)
  const fitTimerRef = useRef<number | null>(null)
  const onSnapshotChangeRef = useRef(onSnapshotChange)
  const onDirtyRef = useRef(onDirty)
  onDirtyRef.current = onDirty
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [autoHeight, setAutoHeight] = useState<number | null>(null)

  useEffect(() => {
    onSnapshotChangeRef.current = onSnapshotChange
  }, [onSnapshotChange])

  useEffect(() => {
    const work = new AbortController()
    const isCancelled = (): boolean => work.signal.aborted
    setLoading(true)
    setError(null)

    void (async () => {
      try {
        const [presetsModule, sheetsCoreModule, localeModule] = await Promise.all([
          import('@univerjs/presets'),
          import('@univerjs/preset-sheets-core'),
          import('@univerjs/preset-sheets-core/locales/en-US'),
        ])
        await import('@univerjs/preset-sheets-core/lib/index.css')

        if (isCancelled() || !containerRef.current) return undefined

        const { createUniver, LocaleType, mergeLocales } = presetsModule
        const { UniverSheetsCorePreset } = sheetsCoreModule
        const { hubTheme } = await import('./hubTheme')
        const enUS = localeModule.default as Record<string, unknown>

        const presetConfig: Parameters<typeof UniverSheetsCorePreset>[0] = {
          container: containerRef.current,
          disableAutoFocus: true,
          ribbonType: 'simple',
        }
        if (bare) {
          presetConfig.header = false
          presetConfig.formulaBar = false
          presetConfig.footer = false
        }

        const { univerAPI, univer } = createUniver({
          locale: LocaleType.EN_US,
          locales: { [LocaleType.EN_US]: mergeLocales(enUS) },
          theme: hubTheme,
          presets: [UniverSheetsCorePreset(presetConfig)],
        })

        ;(univerAPI as unknown as { toggleDarkMode?: (on: boolean) => void }).toggleDarkMode?.(true)

        const initial = snapshot
          ? univerAPI.createWorkbook(snapshot)
          : univerAPI.createWorkbook({
              id: 'wb-' + containerId,
              name: i18n.t('fileTypes.sheet'),
            })
        void initial

        const scheduleSave = (): void => {
          if (saveTimerRef.current !== null) {
            window.clearTimeout(saveTimerRef.current)
          }
          saveTimerRef.current = window.setTimeout(() => {
            saveTimerRef.current = null
            const cb = onSnapshotChangeRef.current
            if (!cb) return undefined
            const active = univerAPI.getActiveWorkbook()
            if (!active) return undefined
            const next = active.save()
            cb(next)
          }, SAVE_DEBOUNCE_MS)
        }

        const scheduleFit = (): void => {
          if (fitTimerRef.current !== null) {
            window.clearTimeout(fitTimerRef.current)
          }
          fitTimerRef.current = window.setTimeout(() => {
            fitTimerRef.current = null
            const wb = univerAPI.getActiveWorkbook()
            if (!wb) return
            const sheet = wb.getActiveSheet()
            const lastRow = sheet.getLastRow()
            const usedRows = Math.max(
              MIN_VISIBLE_ROWS,
              (lastRow >= 0 ? lastRow + 1 : 0) + PADDING_ROWS
            )
            let rowsHeight = 0
            for (let i = 0; i < usedRows; i++) {
              const h = sheet.getRowHeight(i)
              rowsHeight += typeof h === 'number' && h > 0 ? h : 24
            }
            const chrome =
              HEADER_HEIGHT_PX +
              (bare ? 0 : TOOLBAR_HEIGHT_PX + FORMULA_BAR_HEIGHT_PX + FOOTER_HEIGHT_PX) +
              SCROLLBAR_HEIGHT_PX +
              8
            const totalNeeded = rowsHeight + chrome
            const max = Math.floor(window.innerHeight * 0.8)
            setAutoHeight(Math.max(MIN_HEIGHT_PX, Math.min(totalNeeded, max)))
          }, 250)
        }

        const commandListener = univerAPI.addEvent(
          univerAPI.Event.CommandExecuted,
          (params: { type?: number }) => {
            if (params.type === 2) {
              const draft = univerAPI.getActiveWorkbook()?.save()
              if (draft) onDirtyRef.current?.(draft)
              scheduleSave()
              scheduleFit()
            }
          }
        )

        scheduleFit()

        disposeRef.current = () => {
          commandListener.dispose()
          if (saveTimerRef.current !== null) {
            window.clearTimeout(saveTimerRef.current)
            saveTimerRef.current = null
          }
          if (fitTimerRef.current !== null) {
            window.clearTimeout(fitTimerRef.current)
            fitTimerRef.current = null
          }
          try {
            univer.dispose()
          } catch {
            return undefined
          }
        }

        setLoading(false)
      } catch (err) {
        if (isCancelled()) return undefined
        setError(errorMessage(err, i18n.t('errors.sheetEngineFailed')))
        setLoading(false)
      }
    })()

    return () => {
      work.abort()
      if (disposeRef.current) {
        disposeRef.current()
        disposeRef.current = null
      }
    }
  }, [])

  const fillsParent = fill && typeof height !== 'number'
  const resolvedHeight = typeof height === 'number' ? height : (autoHeight ?? MIN_HEIGHT_PX)

  return (
    <div
      className="hub-sheet-root"
      style={{
        position: 'relative',
        width: '100%',
        height: fillsParent ? '100%' : `${String(resolvedHeight)}px`,
      }}
    >
      <div
        ref={containerRef}
        id={`hub-sheet-${containerId}`}
        style={{ position: 'absolute', inset: 0 }}
      />
      {loading && (
        <div className="absolute inset-0 flex items-center justify-center bg-background/40 text-sm text-textMuted">
          {translate('sheet.loadingSheetEngine')}
        </div>
      )}
      {error && (
        <div className="absolute inset-0 flex items-center justify-center bg-background/80 px-3 text-center text-sm text-danger">
          {error}
        </div>
      )}
    </div>
  )
}

export default HubSheet
