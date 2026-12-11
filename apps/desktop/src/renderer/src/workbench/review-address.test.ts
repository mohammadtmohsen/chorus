import { describe, expect, it } from 'vitest'
import {
  inProject,
  isReviewRepoPath,
  parseReviewAuthority,
  repoPrefix,
  reviewAuthority,
} from './review-address.js'

const hex = (text: string): string =>
  [...new TextEncoder().encode(text)].map((byte) => byte.toString(16).padStart(2, '0')).join('')

describe('reviewAuthority', () => {
  it('keeps the project’s own repository in the shape tabs were saved with', () => {
    expect(reviewAuthority('original', 12, 3)).toBe('original-12-3')
    expect(reviewAuthority('modified', 12, 3, '')).toBe('modified-12-3')
    expect(parseReviewAuthority('all-12-3')).toEqual({
      side: 'all',
      iid: 12,
      versionId: 3,
      repoPath: '',
    })
  })

  it.each(['tpa-mobile', 'apps/web', 'تطبيق', '﻿web'])(
    'carries the place %s and reads it back',
    (place) => {
      const authority = reviewAuthority('modified', 12, 3, place)
      expect(authority).toMatch(/^[a-z0-9-]+$/)
      expect(parseReviewAuthority(authority)).toEqual({
        side: 'modified',
        iid: 12,
        versionId: 3,
        repoPath: place,
      })
    }
  )

  it.each([
    'other-12-3',
    'modified-0-3',
    'modified-12-0',
    'modified-12-3-abc',
    'modified-12-3-ff',
    `modified-12-3-${hex('..')}`,
    `modified-12-3-${hex('mobile/../web')}`,
    `modified-12-3-${hex('/tpa/mobile')}`,
    `modified-12-3-${hex('mobile\\src')}`,
    `modified-12-3-${hex('mobile/')}`,
  ])('refuses %s', (authority) => {
    expect(parseReviewAuthority(authority)).toBeNull()
  })
})

describe('isReviewRepoPath', () => {
  it('accepts a relative place and refuses the empty one', () => {
    expect(isReviewRepoPath('tpa-mobile')).toBe(true)
    expect(isReviewRepoPath('apps/web')).toBe(true)
    expect(isReviewRepoPath('')).toBe(false)
    expect(isReviewRepoPath('./web')).toBe(false)
  })

  it('refuses a Windows drive path, and keeps a folder name that only contains a colon', () => {
    expect(isReviewRepoPath('D:/repos/mobile')).toBe(false)
    expect(isReviewRepoPath('d:')).toBe(false)
    expect(isReviewRepoPath('a:tools')).toBe(true)
  })
})

describe('repoPrefix', () => {
  it('collapses repeated slashes the way joining a workspace path does', () => {
    expect(repoPrefix('//server/share/project', 'mobile')).toBe('/server/share/project/mobile/')
    expect(repoPrefix('/work/', 'mobile')).toBe('/work/mobile/')
    expect(repoPrefix('/', 'mobile')).toBe('/mobile/')
  })
})

describe('inProject', () => {
  it('places a repository path inside the project, and leaves the project’s own unchanged', () => {
    expect(inProject('src/a.ts', 'mobile')).toBe('mobile/src/a.ts')
    expect(inProject('src/a.ts', '')).toBe('src/a.ts')
  })
})
