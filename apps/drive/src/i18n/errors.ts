import i18n from './index'

export class TranslatedError extends Error {}

export const errorMessage = (
  error: unknown,
  fallback = i18n.t('errors.operationFailed')
): string => (error instanceof TranslatedError ? error.message : fallback)

export const jsonErrorMessage = (error: unknown): string => {
  const message = error instanceof SyntaxError ? error.message : ''
  const location = /line (\d+) column (\d+)/i.exec(message)
  if (location)
    return i18n.t('errors.invalidJsonAtLineColumn', {
      line: Number(location[1]),
      column: Number(location[2]),
    })
  const position = /position (\d+)/i.exec(message)
  if (position) return i18n.t('errors.invalidJsonAtPosition', { position: Number(position[1]) + 1 })
  return i18n.t('errors.invalidJsonSyntax')
}
