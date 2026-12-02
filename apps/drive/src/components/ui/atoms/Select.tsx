'use client'

import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { cx } from '../utils/cx'

export interface SelectOption<T extends string> {
  value: T
  label: string
}

export interface SelectProps<T extends string> {
  value: T
  options: readonly SelectOption<T>[]
  onChange: (value: T) => void
  disabled?: boolean | undefined
  ariaLabel: string
  className?: string | undefined
}

export const Select = <T extends string>({
  value,
  options,
  onChange,
  disabled,
  ariaLabel,
  className,
}: SelectProps<T>) => {
  const [open, setOpen] = useState(false)
  const selectedIndex = Math.max(
    0,
    options.findIndex((o) => o.value === value)
  )
  const [active, setActive] = useState(selectedIndex)
  const rootRef = useRef<HTMLDivElement>(null)
  const listId = useId()

  const close = useCallback((): void => {
    setOpen(false)
    setActive(selectedIndex)
  }, [selectedIndex])

  useEffect(() => {
    if (!open) return undefined
    const onPointer = (event: MouseEvent): void => {
      if (!rootRef.current?.contains(event.target as Node)) close()
    }
    document.addEventListener('mousedown', onPointer)
    window.addEventListener('scroll', close, true)
    return () => {
      document.removeEventListener('mousedown', onPointer)
      window.removeEventListener('scroll', close, true)
    }
  }, [open, close])

  const choose = (index: number): void => {
    const option = options[index]
    if (option) onChange(option.value)
    setOpen(false)
  }

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (disabled) return undefined
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        event.preventDefault()
        if (!open) {
          setOpen(true)
          return undefined
        }
        const delta = event.key === 'ArrowDown' ? 1 : -1
        setActive((i) => Math.min(options.length - 1, Math.max(0, i + delta)))
        return undefined
      }
      case 'Home':
        if (open) {
          event.preventDefault()
          setActive(0)
        }
        return undefined
      case 'End':
        if (open) {
          event.preventDefault()
          setActive(options.length - 1)
        }
        return undefined
      case 'Enter':
      case ' ':
        event.preventDefault()
        if (open) choose(active)
        else setOpen(true)
        return undefined
      case 'Escape':
        if (open) {
          event.preventDefault()
          close()
        }
        return undefined
      case 'Tab':
        if (open) close()
        return undefined
      default:
    }
  }

  const selected = options[selectedIndex]

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          if (open) close()
          else {
            setActive(selectedIndex)
            setOpen(true)
          }
        }}
        onKeyDown={onKeyDown}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        {...(open ? { 'aria-controls': listId } : {})}
        className={cx(
          'flex w-full items-center justify-between gap-2 rounded-md border border-border',
          'bg-background/70 pl-3 pr-2 text-left text-textPrimary transition',
          'hover:border-primary/60 focus:border-primary focus:bg-background focus:outline-none',
          'disabled:cursor-not-allowed disabled:opacity-50',
          open && 'border-primary bg-background',
          className
        )}
      >
        <span className="truncate">{selected?.label ?? ''}</span>
        <ChevronDown
          className={cx(
            'h-3.5 w-3.5 shrink-0 text-textMuted transition-transform',
            open && 'rotate-180'
          )}
        />
      </button>

      {open && (
        <ul
          id={listId}
          role="listbox"
          aria-label={ariaLabel}
          aria-activedescendant={`${listId}-${String(active)}`}
          className="absolute right-0 z-50 mt-1 min-w-full overflow-hidden rounded-md border border-border bg-surface py-1 shadow-lg shadow-black/30"
        >
          {options.map((option, index) => {
            const isSelected = option.value === value
            return (
              <li
                key={option.value}
                id={`${listId}-${String(index)}`}
                role="option"
                aria-selected={isSelected}
                onMouseDown={(event) => {
                  event.preventDefault()
                  choose(index)
                }}
                onMouseEnter={() => {
                  setActive(index)
                }}
                className={cx(
                  'flex cursor-pointer items-center gap-2 whitespace-nowrap px-2.5 py-1.5 text-sm transition-colors',
                  index === active ? 'bg-primary/15 text-textPrimary' : 'text-textSecondary'
                )}
              >
                <Check
                  className={cx('h-3.5 w-3.5 shrink-0', isSelected ? 'text-primary' : 'invisible')}
                />
                {option.label}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
