export type ReviewSide = 'original' | 'modified' | 'all'

export interface ReviewAddress {
  readonly side: ReviewSide
  readonly iid: number
  readonly versionId: number
  readonly repoPath: string
}

const AUTHORITY = /^(original|modified|all)-(\d+)-(\d+)(?:-([0-9a-f]+))?$/

function hexOf(text: string): string {
  return [...new TextEncoder().encode(text)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

function textOf(hex: string): string | null {
  if (hex.length % 2 !== 0) return null
  const bytes = new Uint8Array(hex.length / 2)
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16)
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    return null
  }
}

export function isReviewRepoPath(value: string): boolean {
  return (
    value !== '' &&
    value.length <= 1024 &&
    !value.startsWith('/') &&
    !/^[A-Za-z]:(\/|$)/.test(value) &&
    !value.includes('\\') &&
    !value.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')
  )
}

export function reviewAuthority(
  side: ReviewSide,
  iid: number,
  versionId: number,
  repoPath = ''
): string {
  const base = `${side}-${String(iid)}-${String(versionId)}`
  return repoPath === '' ? base : `${base}-${hexOf(repoPath)}`
}

export function parseReviewAuthority(authority: string): ReviewAddress | null {
  const match = AUTHORITY.exec(authority)
  if (match === null) return null
  const side = match[1] as ReviewSide
  const iid = Number(match[2])
  const versionId = Number(match[3])
  if (
    !Number.isSafeInteger(iid) ||
    iid <= 0 ||
    !Number.isSafeInteger(versionId) ||
    versionId <= 0
  ) {
    return null
  }
  const encoded = match[4]
  if (encoded === undefined) return { side, iid, versionId, repoPath: '' }
  const repoPath = textOf(encoded)
  return repoPath !== null && isReviewRepoPath(repoPath) ? { side, iid, versionId, repoPath } : null
}

export function repoPrefix(root: string, repoPath: string): string {
  return `${root.replace(/\/{2,}/g, '/').replace(/\/+$/, '')}/${repoPath}/`
}

export function inProject(repoRelative: string, repoPath: string): string {
  return repoPath === '' ? repoRelative : `${repoPath}/${repoRelative}`
}
