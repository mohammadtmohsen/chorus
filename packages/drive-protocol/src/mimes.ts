import type { DriveSurface } from './drive.js'

const SURFACE_BY_EXT: Record<string, DriveSurface> = {
  '.pdf': 'pdf',
  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.gif': 'image',
  '.webp': 'image',
  '.bmp': 'image',
  '.svg': 'image',
  '.heic': 'image',
  '.txt': 'text',
  '.log': 'text',

  '.md': 'md',
  '.markdown': 'md',
  '.json': 'json',
  '.docx': 'word',
  '.xlsx': 'excel',
  '.csv': 'excel',
  '.excalidraw': 'diagram',
}

const SURFACE_BY_MIME: Record<string, DriveSurface> = {
  'application/pdf': 'pdf',
  'image/png': 'image',
  'image/jpeg': 'image',
  'image/gif': 'image',
  'image/webp': 'image',
  'image/bmp': 'image',
  'image/svg+xml': 'image',
  'image/heic': 'image',
  'text/plain': 'text',
  'text/markdown': 'md',
  'application/json': 'json',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'word',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'excel',
  'text/csv': 'excel',
  'application/vnd.hub.notebook+json': 'notebook',
}

export const extOf = (name: string): string => {
  const i = name.lastIndexOf('.')
  if (i < 0 || i === name.length - 1) return ''
  return name.slice(i).toLowerCase()
}

export const mimeToSurface = (mime: string, name: string): DriveSurface => {
  const byExt = SURFACE_BY_EXT[extOf(name)]
  if (byExt) return byExt
  const byMime = SURFACE_BY_MIME[mime.toLowerCase()]
  if (byMime) return byMime
  return 'other'
}
