import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { NoteEditor, type NoteEditorHandle } from './NoteEditor.js'
import { NoteGrips } from './NoteGrips.js'
import { useNoteSize, type NoteSize } from './noteSize.js'
import { primaryOnly } from './shortcuts.js'
import { useFocusedConversationId } from './workspace/hooks.js'
import { useShellOverlay } from './workspace/overlay.js'

export interface GlobalNotesProps {
  readonly notes: string | null
  readonly size: NoteSize
  readonly onSave: (notes: string) => void
  readonly onSaveSize: (size: NoteSize) => void
  readonly onSendSelection: (conversationId: string, text: string) => void
}

export function GlobalNotes(props: GlobalNotesProps): React.JSX.Element {
  const { t } = useTranslation()
  const conversationId = useFocusedConversationId()

  const [focused, setFocused] = useState(false)
  const [empty, setEmpty] = useState(true)

  const host = useRef<HTMLDivElement | null>(null)
  const handle = useRef<NoteEditorHandle | null>(null)

  const resize = useNoteSize({ stored: props.size, host, onSave: props.onSaveSize })
  const open = focused || resize.holding

  useShellOverlay(open)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!primaryOnly(event) || event.key.toLowerCase() !== 'n') return
      const note = handle.current
      if (note === null) return
      event.preventDefault()
      note.toggle()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  return (
    <div
      ref={host}
      className="global-note"
      data-focused={open}
      data-filled={!empty}
      data-sized={resize.sized}
      style={resize.style}
    >
      <NoteEditor
        notes={props.notes}
        conversationId={conversationId}
        placeholder={t('app.notePlaceholder')}
        label={t('app.note')}
        handle={handle}
        grips={<NoteGrips resize={resize} />}
        onSave={props.onSave}
        onSendSelection={props.onSendSelection}
        onFocusedChange={setFocused}
        onEmptyChange={setEmpty}
      />
    </div>
  )
}
