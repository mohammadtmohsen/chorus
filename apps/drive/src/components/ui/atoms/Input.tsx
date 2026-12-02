import { forwardRef, type InputHTMLAttributes, type WheelEvent } from 'react'
import { cx } from '../utils/cx'

export type InputProps = InputHTMLAttributes<HTMLInputElement>

export const Input = forwardRef<HTMLInputElement, InputProps>(
  ({ className, onWheel, type, ...props }, ref) => {
    const handleWheel = (event: WheelEvent<HTMLInputElement>): void => {
      if (type === 'number' && document.activeElement === event.currentTarget) {
        event.currentTarget.blur()
      }

      onWheel?.(event)
    }

    return (
      <input
        ref={ref}
        type={type}
        onWheel={handleWheel}
        className={cx(
          'w-full rounded-md border border-border bg-background/70 px-3 py-1.5 text-sm text-textPrimary placeholder:text-textMuted transition focus:border-primary focus:bg-background focus:outline-none',
          className
        )}
        {...props}
      />
    )
  }
)

Input.displayName = 'Input'
