import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  PASSAGES_MESSAGE_BUDGET,
  PASSAGES_PER_MESSAGE,
  type PassageHead,
} from '../../shared/ipc.js'

interface PassageState {
  readonly heads: readonly PassageHead[]
  readonly ids: readonly string[]
}

const EMPTY: PassageState = { heads: [], ids: [] }

function selectedLength({ heads, ids }: PassageState): number {
  return heads.reduce((sum, head) => sum + (ids.includes(head.passageId) ? head.length : 0), 0)
}

function fits(count: number, length: number, head: PassageHead): boolean {
  return count < PASSAGES_PER_MESSAGE && length + head.length <= PASSAGES_MESSAGE_BUDGET
}

function reconcile(previous: PassageState, heads: readonly PassageHead[]): PassageState {
  const ids = heads.map((head) => head.passageId).filter((id) => previous.ids.includes(id))
  const known = new Set(previous.heads.map((head) => head.passageId))
  let length = selectedLength({ heads, ids })
  for (const head of heads) {
    if (known.has(head.passageId) || !fits(ids.length, length, head)) continue
    ids.push(head.passageId)
    length += head.length
  }
  return { heads, ids }
}

export function usePassages(
  conversationId: string,
  enabled: boolean,
  onError: (error: unknown) => void
) {
  const [state, setState] = useState<PassageState>(EMPTY)
  const version = useRef(0)
  const refresh = useCallback(() => {
    if (!enabled) return
    const read = ++version.current
    void window.chorus
      .readPassages({ conversationId })
      .then(({ passages }) => {
        if (read === version.current) setState((previous) => reconcile(previous, passages))
      })
      .catch((error: unknown) => {
        if (read === version.current) onError(error)
      })
  }, [conversationId, enabled, onError])

  useEffect(() => {
    setState(EMPTY)
    if (!enabled) return
    const stop = window.chorus.onPassagesChanged((push) => {
      if (push.conversationId === conversationId) refresh()
    })
    refresh()
    return () => {
      version.current += 1
      stop()
    }
  }, [conversationId, enabled, refresh])

  return useMemo(() => {
    function toggle(id: string): void {
      setState((previous) => {
        if (previous.ids.includes(id))
          return { ...previous, ids: previous.ids.filter((item) => item !== id) }
        const head = previous.heads.find((item) => item.passageId === id)
        if (head === undefined || !fits(previous.ids.length, selectedLength(previous), head))
          return previous
        return { ...previous, ids: [...previous.ids, id] }
      })
    }

    function dismiss(passageId: string): void {
      void window.chorus.dismissPassage({ conversationId, passageId }).catch(onError)
    }

    return { ...state, length: selectedLength(state), refresh, toggle, dismiss }
  }, [state, refresh, conversationId, onError])
}
