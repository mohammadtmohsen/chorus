import { useTranslation } from 'react-i18next'
import type { TranscriptAssignment } from '../../shared/ipc.js'

export function PassageActions(props: {
  className: string
  parent: TranscriptAssignment['parent']
  onPass: ((target?: string) => void) | undefined
  part?: 'back' | 'send' | undefined
  icons?: boolean | undefined
}): React.JSX.Element | null {
  const { t } = useTranslation()
  const { onPass, parent, part } = props
  const icons = props.icons === true
  if (onPass === undefined) return null
  const backLabel =
    parent === undefined
      ? null
      : parent.title === null
        ? t('conversation.backToOrigin')
        : t('conversation.backTo', { title: parent.title })
  return (
    <>
      {parent !== undefined && backLabel !== null && part !== 'send' && (
        <button
          type="button"
          className={props.className}
          title={backLabel}
          onClick={() => {
            onPass(parent.conversationId)
          }}
        >
          {icons && (
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M9 14 4 9l5-5M20 20v-7a4 4 0 0 0-4-4H4" />
            </svg>
          )}
          {icons ? <span>{backLabel}</span> : backLabel}
        </button>
      )}
      {part !== 'back' && (
        <button
          type="button"
          className={props.className}
          aria-haspopup="dialog"
          onClick={() => {
            onPass()
          }}
        >
          {t('conversation.sendTo')}
          {icons && (
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M22 2 11 13M22 2l-7 20-4-9-9-4 20-7z" />
            </svg>
          )}
        </button>
      )}
    </>
  )
}
