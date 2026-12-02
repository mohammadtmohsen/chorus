import type { ComponentPropsWithoutRef, ElementType } from 'react'
import { cx } from '../utils/cx'

export type CardTone = 'surface' | 'background' | 'danger'
export type CardPadding = 'none' | 'sm' | 'md' | 'lg'
export type CardBorderStyle = 'solid' | 'dashed'

interface SharedCardProps<T extends ElementType> {
  as?: T
  tone?: CardTone
  padding?: CardPadding
  borderStyle?: CardBorderStyle
}

export type CardProps<T extends ElementType = 'div'> = SharedCardProps<T> &
  Omit<ComponentPropsWithoutRef<T>, keyof SharedCardProps<T>>

const toneClasses: Record<CardTone, string> = {
  surface: 'bg-surface/90',
  background: 'bg-background/45',
  danger: 'border-danger/40 bg-danger/10',
}

const paddingClasses: Record<CardPadding, string> = {
  none: '',
  sm: 'p-3',
  md: 'p-3',
  lg: 'p-3',
}

const borderClasses: Record<CardBorderStyle, string> = {
  solid: 'border-solid',
  dashed: 'border-dashed',
}

export const Card = <T extends ElementType = 'div'>({
  as,
  borderStyle = 'solid',
  className,
  padding = 'md',
  tone = 'surface',
  ...props
}: CardProps<T>) => {
  const Comp = as ?? 'div'
  return (
    <Comp
      className={cx(
        'rounded-card border border-border shadow-[inset_0_1px_0_var(--color-surfaceLight)]',
        toneClasses[tone],
        borderClasses[borderStyle],
        paddingClasses[padding],
        className
      )}
      {...props}
    />
  )
}
