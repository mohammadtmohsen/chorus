import i18n from '@/i18n'
import type { NotebookContent } from '@chorus/drive-protocol'

export const INVALID_NOTEBOOK_MESSAGE = i18n.t('errors.invalidNotebookDraft')

export class NotebookDrafts {
  private readonly invalidTabs = new Set<string>()

  mark(tabId: string, content: unknown): void {
    if (content === undefined) this.invalidTabs.add(tabId)
    else this.invalidTabs.delete(tabId)
  }

  canSave(): boolean {
    return this.invalidTabs.size === 0
  }
  canLeave(): boolean {
    return this.invalidTabs.size === 0
  }
  value(content: NotebookContent): NotebookContent | undefined {
    return this.canSave() ? content : undefined
  }
}
