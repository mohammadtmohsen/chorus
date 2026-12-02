import { TranslatedError } from '@/i18n/errors'
import { useTranslation } from 'react-i18next'
import {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  useRef,
  type ReactNode,
} from 'react'
import { CheckCircle2, AlertCircle, Info, X } from 'lucide-react'
import { createPortal } from 'react-dom'

type ToastKind = 'success' | 'error' | 'info'

interface ToastItem {
  id: number
  kind: ToastKind
  message: string
  ttl: number
}

type Listener = (toasts: ToastItem[]) => void

let toastSeq = 1

let currentToasts: ToastItem[] = []

const listeners = new Set<Listener>()

const emit = (): void => {
  for (const fn of listeners) fn(currentToasts)
}

const dismiss = (id: number): void => {
  currentToasts = currentToasts.filter((t) => t.id !== id)
  emit()
}

const push = (kind: ToastKind, message: string, ttl: number): number => {
  const id = toastSeq++
  currentToasts = [...currentToasts, { id, kind, message, ttl }]
  emit()
  if (ttl > 0) {
    window.setTimeout(() => {
      dismiss(id)
    }, ttl)
  }
  return id
}

export const toast = {
  success: (message: string, ttl = 3500) => push('success', message, ttl),
  error: (message: string, ttl = 5500) => push('error', message, ttl),
  info: (message: string, ttl = 3500) => push('info', message, ttl),
  dismiss,
}

const KIND_ICON: Record<ToastKind, typeof CheckCircle2> = {
  success: CheckCircle2,
  error: AlertCircle,
  info: Info,
}

const KIND_CLASSES: Record<ToastKind, string> = {
  success: 'border-success/55 bg-success/10 text-success',
  error: 'border-danger/55 bg-danger/10 text-danger',
  info: 'border-primary/55 bg-primary/10 text-primary',
}

export const ToastContainer = () => {
  const { t: translate } = useTranslation()
  const [items, setItems] = useState<ToastItem[]>(currentToasts)
  useEffect(() => {
    listeners.add(setItems)
    return () => {
      listeners.delete(setItems)
    }
  }, [])
  if (typeof document === 'undefined') return null
  return createPortal(
    <div className="pointer-events-none fixed bottom-4 right-4 z-100 flex max-w-sm flex-col gap-2">
      {items.map((t) => {
        const Icon = KIND_ICON[t.kind]
        return (
          <div
            key={t.id}
            role="alert"
            className={`pointer-events-auto flex items-start gap-2 rounded-md border bg-surface shadow-lg px-3 py-2 ${KIND_CLASSES[t.kind]}`}
          >
            <Icon className="mt-0.5 h-4 w-4 shrink-0" />
            <span className="min-w-0 flex-1 text-sm leading-snug text-textPrimary whitespace-pre-wrap wrap-break-word">
              {t.message}
            </span>
            <button
              type="button"
              onClick={() => {
                dismiss(t.id)
              }}
              aria-label={translate('dialog.dismiss')}
              className="ml-1 shrink-0 rounded p-0.5 text-textMuted hover:bg-surfaceLight hover:text-textPrimary"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )
      })}
    </div>,
    document.body
  )
}

interface ConfirmOptions {
  title?: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  variant?: 'default' | 'danger'
}

interface PendingConfirm extends ConfirmOptions {
  resolve: (value: boolean) => void
}

interface ConfirmContextValue {
  request: (opts: ConfirmOptions) => Promise<boolean>
}

const ConfirmContext = createContext<ConfirmContextValue | null>(null)

export const ConfirmProvider = ({ children }: { children: ReactNode }) => {
  const { t: translate } = useTranslation()
  const [pending, setPending] = useState<PendingConfirm | null>(null)
  const pendingRef = useRef<PendingConfirm | null>(null)
  pendingRef.current = pending

  const request = useCallback(
    (opts: ConfirmOptions): Promise<boolean> =>
      new Promise((resolve) => {
        pendingRef.current?.resolve(false)
        setPending({ ...opts, resolve })
      }),
    []
  )

  const close = useCallback(
    (value: boolean) => {
      if (!pending) return undefined
      pending.resolve(value)
      setPending(null)
    },
    [pending]
  )

  useEffect(() => {
    if (!pending) return undefined
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close(false)
      if (e.key === 'Enter') close(true)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [pending, close])

  return (
    <ConfirmContext.Provider value={{ request }}>
      {children}
      {pending &&
        typeof document !== 'undefined' &&
        createPortal(
          <div className="fixed inset-0 z-110 flex items-center justify-center bg-background/80 backdrop-blur-sm p-3">
            <div className="w-full max-w-sm overflow-hidden rounded-lg border border-border bg-surface shadow-2xl">
              <div className="px-3 py-3">
                {pending.title && (
                  <div className="mb-1 text-sm font-semibold text-textPrimary">{pending.title}</div>
                )}
                <div className="text-sm text-textSecondary">{pending.message}</div>
              </div>
              <div className="flex items-center justify-end gap-2 border-t border-border px-3 py-2">
                <button
                  type="button"
                  onClick={() => {
                    close(false)
                  }}
                  className="rounded-md px-3 py-1.5 text-sm text-textSecondary hover:bg-surfaceLight hover:text-textPrimary"
                >
                  {pending.cancelLabel ?? translate('common.cancel')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    close(true)
                  }}
                  autoFocus
                  className={
                    pending.variant === 'danger'
                      ? 'rounded-md border border-danger/55 bg-danger/15 px-3 py-1.5 text-sm text-danger hover:bg-danger/20 hover:text-textPrimary'
                      : 'rounded-md border border-primary/55 bg-primary/15 px-3 py-1.5 text-sm text-primary hover:bg-primary/20 hover:text-textPrimary'
                  }
                >
                  {pending.confirmLabel ?? translate('common.ok')}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </ConfirmContext.Provider>
  )
}

export const useConfirm = (): ((opts: ConfirmOptions) => Promise<boolean>) => {
  const { t: translate } = useTranslation()
  const ctx = useContext(ConfirmContext)
  if (!ctx) {
    throw new TranslatedError(translate('errors.confirmProviderMissing'))
  }
  return ctx.request
}
