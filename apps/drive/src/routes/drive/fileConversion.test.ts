import { describe, expect, it } from 'vitest'
import type { DriveFileFull } from '@chorus/drive-protocol'
import { conversionAttemptKey, FileConversionAttempt } from './fileConversion'

const file: DriveFileFull = {
  id: 'a'.repeat(24),
  folderId: null,
  name: 'upload.csv',
  surface: 'excel',
  mimeType: 'text/csv',
  sizeBytes: 1,
  createdAt: '',
  updatedAt: '',
  contentRevision: 1,
}

describe('FileConversionAttempt', () => {
  it('attempts conversion again after restoring a raw version or renaming the upload', () => {
    const attempts = new FileConversionAttempt()
    const first = attempts.begin(conversionAttemptKey(file))
    expect(first).not.toBeNull()
    expect(attempts.begin(conversionAttemptKey(file))).toBeNull()
    expect(attempts.begin(conversionAttemptKey({ ...file, contentRevision: 4 }))).not.toBeNull()
    expect(
      attempts.begin(conversionAttemptKey({ ...file, contentRevision: 4, name: 'renamed.xlsx' }))
    ).not.toBeNull()
  })

  it('ignores obsolete failures and clears errors when the next file has inline content', () => {
    const attempts = new FileConversionAttempt()
    const first = attempts.begin(conversionAttemptKey(file))
    if (!first) throw new Error('Missing conversion ticket')
    expect(attempts.fail(first, 'bad upload')).toBe(true)
    expect(attempts.errorFor(conversionAttemptKey(file))).toBe('bad upload')
    const inlineKey = conversionAttemptKey({ ...file, id: 'b'.repeat(24), hasInlineContent: true })
    expect(inlineKey).toBeNull()
    expect(attempts.errorFor(inlineKey)).toBeNull()
    attempts.begin(inlineKey)
    expect(attempts.fail(first, 'late error')).toBe(false)
    expect(attempts.errorFor(inlineKey)).toBeNull()
  })
})
