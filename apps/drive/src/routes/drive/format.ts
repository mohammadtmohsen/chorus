import i18n from '@/i18n'
export const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return i18n.t('format.bytes', { value: String(bytes) })
  if (bytes < 1024 * 1024) return i18n.t('format.kilobytes', { value: (bytes / 1024).toFixed(1) })
  if (bytes < 1024 * 1024 * 1024)
    return i18n.t('format.megabytes', { value: (bytes / (1024 * 1024)).toFixed(1) })
  return i18n.t('format.gigabytes', { value: (bytes / (1024 * 1024 * 1024)).toFixed(2) })
}
