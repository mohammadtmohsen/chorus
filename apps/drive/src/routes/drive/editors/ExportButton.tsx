import { errorMessage } from '@/i18n/errors'
import { useTranslation } from 'react-i18next'
import { useState } from 'react'
import { Download } from 'lucide-react'
import type { DriveFileFull } from '@/types/drive'
import { Tooltip } from '@/components/ui'
import { downloadBlob } from '@/utils/blobUrl'
import { exportFile } from './export'

interface Props {
  file: DriveFileFull
}

export const ExportButton = ({ file }: Props) => {
  const { t: translate } = useTranslation()
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const click = async (): Promise<void> => {
    if (busy) return undefined
    setBusy(true)
    setErr(null)
    try {
      const result = await exportFile(file)
      downloadBlob(result.blob, result.filename)
    } catch (e) {
      setErr(errorMessage(e, translate('errors.exportFailed')))
    } finally {
      setBusy(false)
    }
  }

  const label = err ?? (busy ? translate('editor.exporting') : translate('common.export'))

  return (
    <Tooltip label={label}>
      <button
        type="button"
        onClick={() => void click()}
        disabled={busy}
        aria-label={label}
        className={[
          'flex h-9 w-9 shrink-0 items-center justify-center rounded-md border transition',
          err
            ? 'border-danger/30 bg-danger/10 text-danger'
            : 'border-border bg-surfaceLight text-textSecondary hover:text-textPrimary',
          busy ? 'opacity-50' : '',
        ].join(' ')}
      >
        <Download className="h-5 w-5" />
      </button>
    </Tooltip>
  )
}

export default ExportButton
