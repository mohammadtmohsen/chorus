import i18n from '@/i18n'
import type { DriveFolder } from '@/types/drive'

export const ROOT_FOLDER_STUB: DriveFolder = {
  id: 'root',
  parentId: null,
  name: i18n.t('common.drive'),
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
}
