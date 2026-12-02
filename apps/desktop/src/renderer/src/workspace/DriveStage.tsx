import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { DRIVE_VIEW_ID } from '../../../shared/drive-ipc.js'
import type { DriveGeometry } from '../../../shared/drive-ipc.js'
import { useWorkbenchStill } from './overlay.js'

let revision = 0

export function DriveStage(): React.JSX.Element {
  const { t } = useTranslation()
  const region = useRef<HTMLElement>(null)
  const still = useWorkbenchStill(DRIVE_VIEW_ID)

  useEffect(() => {
    const element = region.current
    if (element === null) return undefined
    let frame = 0
    let last: DriveGeometry['rect'] | null = null
    let live = true
    const measure = (): void => {
      if (!live) return
      const bounds = element.getBoundingClientRect()
      const coordinate = (value: number): number =>
        Math.min(100_000, Math.max(-100_000, Math.round(value)))
      const rect = {
        x: coordinate(bounds.left),
        y: coordinate(bounds.top),
        width: Math.min(100_000, Math.max(0, Math.round(bounds.width))),
        height: Math.min(100_000, Math.max(0, Math.round(bounds.height))),
      }
      if (
        rect.x !== last?.x ||
        rect.y !== last.y ||
        rect.width !== last.width ||
        rect.height !== last.height
      ) {
        last = rect
        void window.chorus
          .setDriveGeometry({ revision: ++revision, active: true, rect })
          .catch(() => {
            if (last === rect) last = null
          })
      }
      frame = window.requestAnimationFrame(measure)
    }
    measure()
    return () => {
      live = false
      window.cancelAnimationFrame(frame)
      void window.chorus
        .setDriveGeometry({
          revision: ++revision,
          active: false,
          rect: last ?? { x: 0, y: 0, width: 0, height: 0 },
        })
        .catch(() => undefined)
    }
  }, [])

  return (
    <section ref={region} className="drive-stage" aria-label={t('drive.title')}>
      {still !== null && <img className="workbench-still" src={still} alt="" draggable={false} />}
    </section>
  )
}
