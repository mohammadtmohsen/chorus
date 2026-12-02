import i18n from '@/i18n'
const RELATIVE_FORMAT = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' })

export const formatRelative = (iso: string): string => {
  const diff = new Date(iso).getTime() - Date.now()
  const abs = Math.abs(diff)
  if (abs < 60_000) return RELATIVE_FORMAT.format(Math.round(diff / 1000), 'second')
  if (abs < 3_600_000) return RELATIVE_FORMAT.format(Math.round(diff / 60_000), 'minute')
  if (abs < 86_400_000) return RELATIVE_FORMAT.format(Math.round(diff / 3_600_000), 'hour')
  if (abs < 604_800_000) return RELATIVE_FORMAT.format(Math.round(diff / 86_400_000), 'day')
  if (abs < 2_629_800_000) return RELATIVE_FORMAT.format(Math.round(diff / 604_800_000), 'week')
  if (abs < 31_557_600_000) return RELATIVE_FORMAT.format(Math.round(diff / 2_629_800_000), 'month')
  return RELATIVE_FORMAT.format(Math.round(diff / 31_557_600_000), 'year')
}

export const formatTimestamp = (iso: string): string =>
  new Date(iso).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  })

const pad2 = (n: number): string => String(n).padStart(2, '0')

export const formatDate = (iso: string): string => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${String(d.getFullYear())}`
}

export const formatDateTime = (iso: string): string => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${formatDate(iso)}, ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

export const formatBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return i18n.t('format.bytes', { value: 0 })
  if (bytes < 1024) return i18n.t('format.bytes', { value: String(bytes) })
  if (bytes < 1024 * 1024) return i18n.t('format.kilobytes', { value: (bytes / 1024).toFixed(1) })
  if (bytes < 1024 * 1024 * 1024)
    return i18n.t('format.megabytes', { value: (bytes / (1024 * 1024)).toFixed(1) })
  return i18n.t('format.gigabytes', { value: (bytes / (1024 * 1024 * 1024)).toFixed(2) })
}

export const formatJson = (value: unknown): string => {
  if (value === undefined || typeof value === 'symbol' || typeof value === 'function') return ''
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return ''
  }
}
