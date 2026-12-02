import { errorMessage } from '@/i18n/errors'
import { useTranslation } from 'react-i18next'
import type { ReactNode } from 'react'
import { Button } from '@/components/ui'
import { toast } from '@/utils/toast/toast'
import { useConflictHold, type EditorContentProps, type EditorProps } from './useConflictHold'

interface Props extends EditorProps {
  children: (props: EditorContentProps) => ReactNode
}

export const EditorSession = ({ children, ...props }: Props) => {
  const { t: translate } = useTranslation()
  const hold = useConflictHold(props)
  return (
    <div className="flex h-full w-full flex-col">
      {hold.stale && (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-2 border-b border-danger/40 bg-danger/10 px-3 py-2 text-xs text-textPrimary"
        >
          <span className="flex-1">
            {hold.error ??
              translate('editor.thisFileChangedWhileYouWereEditingChooseWhichVersionToKeep')}
          </span>
          <Button type="button" size="xs" disabled={hold.busy} onClick={() => void hold.reload()}>
            {translate('editor.reloadTheirs')}
          </Button>
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={hold.busy || !hold.canOverwrite}
            onClick={() => {
              void hold
                .overwrite()
                .catch((error: unknown) =>
                  toast.error(errorMessage(error, translate('errors.overwriteFailed')))
                )
            }}
          >
            {translate('editor.overwriteWithMine')}
          </Button>
        </div>
      )}
      <div
        key={hold.reloadKey}
        inert={hold.busy}
        className={`relative min-h-0 flex-1 ${hold.busy ? 'pointer-events-none' : ''}`}
      >
        {children({
          file: hold.file,
          onSave: hold.save,
          onDirty: hold.markDirty,
          embedded: props.embedded,
        })}
      </div>
    </div>
  )
}
