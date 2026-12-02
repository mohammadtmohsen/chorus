import type { DriveFileFull } from '@chorus/drive-protocol'

const CONVERTIBLE = new Set(['word', 'excel', 'diagram', 'md', 'json'])

export const conversionAttemptKey = (file: DriveFileFull | undefined): string | null =>
  file && !file.hasInlineContent && CONVERTIBLE.has(file.surface)
    ? JSON.stringify([file.id, file.contentRevision, file.name, file.surface])
    : null

export interface ConversionTicket {
  readonly key: string
  readonly sequence: number
}

export class FileConversionAttempt {
  private currentKey: string | null = null
  private attemptedKey: string | null = null
  private sequence = 0
  private error: string | null = null

  begin(key: string | null): ConversionTicket | null {
    if (key !== this.currentKey) {
      this.currentKey = key
      this.error = null
      this.sequence += 1
    }
    if (key === null) {
      this.attemptedKey = null
      return null
    }
    if (key === this.attemptedKey) return null
    this.attemptedKey = key
    return { key, sequence: this.sequence }
  }

  fail(ticket: ConversionTicket, error: string): boolean {
    if (ticket.key !== this.currentKey || ticket.sequence !== this.sequence) return false
    this.error = error
    return true
  }

  cancel(ticket: ConversionTicket): void {
    if (ticket.key !== this.currentKey || ticket.sequence !== this.sequence) return
    this.sequence += 1
    this.attemptedKey = null
  }

  errorFor(key: string | null): string | null {
    return key !== null && key === this.currentKey ? this.error : null
  }
}
