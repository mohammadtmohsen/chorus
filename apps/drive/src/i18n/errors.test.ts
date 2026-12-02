import { describe, expect, it } from 'vitest'
import i18n from './index'
import { errorMessage, jsonErrorMessage, TranslatedError } from './errors'

describe('Drive error messages', () => {
  it('keeps translated messages and hides unknown exception details', () => {
    const message = i18n.t('errors.saveFailed')
    expect(errorMessage(new TranslatedError(message))).toBe(message)
    expect(errorMessage(new Error('private internal parser detail'))).toBe(
      i18n.t('errors.operationFailed')
    )
    expect(errorMessage('private internal parser detail', i18n.t('errors.reloadFailed'))).toBe(
      i18n.t('errors.reloadFailed')
    )
  })

  it('shows only numeric JSON error locations from parser details', () => {
    expect(jsonErrorMessage(new SyntaxError('private contents at position 3'))).toBe(
      i18n.t('errors.invalidJsonAtPosition', { position: 4 })
    )
    expect(jsonErrorMessage(new SyntaxError('private contents at line 2 column 4'))).toBe(
      i18n.t('errors.invalidJsonAtLineColumn', { line: 2, column: 4 })
    )
    expect(jsonErrorMessage(new SyntaxError('private contents'))).toBe(
      i18n.t('errors.invalidJsonSyntax')
    )
  })
})
