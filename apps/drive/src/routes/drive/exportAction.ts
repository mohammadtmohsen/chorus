import { errorMessage } from '@/i18n/errors'
import i18n from '@/i18n'
import { downloadBlob } from '@/utils/blobUrl'
import { toast } from '@/utils/toast/toast'
import { exportFileById } from './editors/export'

export const EXPORTABLE_SURFACES = new Set(['word', 'excel', 'md', 'json', 'diagram', 'notebook'])

export const runExport = async (id: string): Promise<void> => {
  try {
    const result = await exportFileById(id)
    downloadBlob(result.blob, result.filename)
  } catch (e) {
    toast.error(errorMessage(e, i18n.t('errors.exportFailed')))
  }
}
