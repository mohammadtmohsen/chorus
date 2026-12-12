import { memo, useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { IpcRequest, IpcResponse } from '../../shared/ipc.js'
import { useDialog } from './useDialog.js'

export type PassageSelection = Pick<
  IpcRequest<'conversation:passPassage'>,
  'text' | 'sourceEventIds' | 'wholeReply'
>
export type PassageTarget = Pick<
  IpcResponse<'conversation:find'>['conversations'][number],
  'conversationId' | 'projectId' | 'title'
>
export interface PassageDirectory {
  readonly chats: readonly PassageTarget[]
  readonly projects: readonly { id: string; name: string }[]
}

export const PassageTargetDialog = memo(function PassageTargetDialog(props: {
  sourceId: string
  projectId: string
  directory: PassageDirectory
  onChoose: (id: string) => void
  onClose: () => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const dialog = useDialog<HTMLElement>(props.onClose)
  const input = useRef<HTMLInputElement>(null)
  const listId = useId()
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const [attempt, setAttempt] = useState(0)
  const [archive, setArchive] = useState<PassageTarget[]>([])
  const [more, setMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(false)
  const [active, setActive] = useState<string | null>(null)
  const { sourceId, projectId, directory } = props
  useEffect(() => {
    let live = true
    const timer = setTimeout(
      () => {
        void window.chorus
          .findConversations({ query: query.trim(), page, excludeConversationId: sourceId })
          .then((result) => {
            if (!live) return
            setArchive((old) =>
              page === 0 ? result.conversations : [...old, ...result.conversations]
            )
            setMore(result.more)
            setLoading(false)
          })
          .catch(() => {
            if (!live) return
            setError(true)
            setLoading(false)
          })
      },
      page === 0 ? 200 : 0
    )
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [page, query, sourceId, attempt])

  const term = query.trim().toLocaleLowerCase()
  const local = directory.chats.filter(
    (chat) => chat.projectId === projectId && chat.title.toLocaleLowerCase().includes(term)
  )
  const seen = new Set([sourceId])
  const groups = new Map<string, PassageTarget[]>()
  function group(chats: readonly PassageTarget[], section: 'local' | 'archive'): void {
    for (const chat of chats) {
      if (seen.has(chat.conversationId)) continue
      seen.add(chat.conversationId)
      const key = `${section}/${chat.projectId}`
      const rows = groups.get(key)
      if (rows === undefined) groups.set(key, [chat])
      else rows.push(chat)
    }
  }
  group(local, 'local')
  group(archive, 'archive')
  const rows = [...groups.values()].flat()
  const index = Math.max(
    0,
    rows.findIndex((chat) => chat.conversationId === active)
  )
  const current = rows[index]
  const activeId = current === undefined ? undefined : `${listId}-${current.conversationId}`
  useEffect(() => {
    if (activeId === undefined) return
    const option = document.getElementById(activeId)
    if (option !== null && option.offsetParent !== null) option.scrollIntoView({ block: 'nearest' })
  }, [activeId])

  return createPortal(
    <div className="sheet-backdrop" role="presentation">
      <section
        ref={dialog}
        className="sheet passage-picker"
        role="dialog"
        aria-modal="true"
        aria-labelledby={listId + '-title'}
      >
        <h2 className="sheet-head" id={listId + '-title'}>
          {t('conversation.passTargetTitle')}
        </h2>
        <input
          ref={input}
          role="combobox"
          type="search"
          aria-expanded="true"
          aria-autocomplete="list"
          aria-controls={listId}
          aria-activedescendant={activeId}
          aria-label={t('conversation.searchPassageTargets')}
          placeholder={t('conversation.searchPassageTargets')}
          maxLength={200}
          value={query}
          onChange={(event) => {
            setQuery(event.currentTarget.value)
            setPage(0)
            setArchive([])
            setMore(false)
            setLoading(true)
            setError(false)
            setActive(null)
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || current === undefined) return
            if (event.key === 'Enter') {
              event.preventDefault()
              props.onChoose(current.conversationId)
            } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              const next =
                event.key === 'ArrowDown'
                  ? Math.min(index + 1, rows.length - 1)
                  : Math.max(0, index - 1)
              setActive(rows[next]?.conversationId ?? null)
            }
          }}
        />
        <div
          className="passage-picker-list"
          id={listId}
          role="listbox"
          aria-label={t('conversation.passTargetTitle')}
        >
          {[...groups].map(([key, chats]) => {
            const projectId = chats[0]?.projectId
            const project =
              directory.projects.find((item) => item.id === projectId)?.name ?? projectId
            const label = t(
              key.startsWith('local/')
                ? 'conversation.openPassageTargets'
                : 'conversation.otherPassageTargets',
              { project }
            )
            return (
              <div key={key} role="group" aria-label={label}>
                <div className="passage-picker-group" aria-hidden="true">
                  {label}
                </div>
                {chats.map((chat) => (
                  <button
                    key={chat.conversationId}
                    id={`${listId}-${chat.conversationId}`}
                    type="button"
                    role="option"
                    aria-selected={current?.conversationId === chat.conversationId}
                    tabIndex={-1}
                    onMouseDown={(event) => {
                      event.preventDefault()
                    }}
                    onClick={() => {
                      props.onChoose(chat.conversationId)
                    }}
                  >
                    {chat.title}
                  </button>
                ))}
              </div>
            )
          })}
        </div>
        {error ? (
          <p role="alert">{t('conversation.passTargetSearchFailed')}</p>
        ) : (
          rows.length === 0 && (
            <p role="status">
              {t(
                loading ? 'conversation.searchingPassageTargets' : 'conversation.noPassageTargets'
              )}
            </p>
          )
        )}
        <div className="sheet-actions">
          {(more || error) && (
            <button
              type="button"
              className="traffic-action"
              disabled={loading}
              onClick={() => {
                setLoading(true)
                setError(false)
                if (error) setAttempt((old) => old + 1)
                else setPage((old) => old + 1)
                input.current?.focus()
              }}
            >
              {t(error ? 'conversation.retryPassageTargets' : 'conversation.morePassageTargets')}
            </button>
          )}
          <button type="button" className="traffic-action" onClick={props.onClose}>
            {t('conversation.cancel')}
          </button>
        </div>
      </section>
    </div>,
    document.body
  )
})
