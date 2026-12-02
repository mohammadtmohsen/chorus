export const fileHref = (id: string): string => `/drive/${id}`

export const driveHref = (folderId?: string | null): string =>
  folderId && folderId !== 'root' ? `/drive?folder=${folderId}` : '/drive'

export const parseQ = (sp: URLSearchParams): string | undefined => {
  const q = sp.get('q')
  if (q === null) return undefined
  const trimmed = q.trim()
  return trimmed.length > 0 ? trimmed.slice(0, 200) : undefined
}

export const parseFolder = (sp: URLSearchParams): string | undefined => {
  const folder = sp.get('folder')
  return folder !== null && /^[a-f0-9]{24}$/i.test(folder) ? folder : undefined
}

export const hrefWithQ = (pathname: string, current: URLSearchParams, next: string): string => {
  const params = new URLSearchParams(current)
  if (next) params.set('q', next)
  else params.delete('q')
  const qs = params.toString()
  return qs ? `${pathname}?${qs}` : pathname
}
