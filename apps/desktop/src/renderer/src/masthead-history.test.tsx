/** @vitest-environment jsdom */
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MastheadButtons } from './MastheadButtons.js'

/**
 * The masthead has a door to the history sheet.
 *
 * **This is the guard for a feature that silently disappeared.** `HistoryPanel`
 * was never deleted — it rendered, `.history-row` existed, every row carried
 * `data-history-conversation` — but the control-rail redesign (`debaae0`)
 * dropped `onOpenHistory` when it replaced the drawer with the rail, and
 * `setShowingHistory(true)` was then called from nowhere. The log keeps every
 * conversation forever and the UI had no way to reach any of them. Nothing
 * failed: not typecheck, not lint, not the suite.
 *
 * A rendered test rather than a pure one because the defect *is* the rendered
 * button — there is no pure part to extract. The e2e spec that would have caught
 * it reaches the sheet through the drawer the rail replaced, so it cannot
 * catch anything either; that is exactly why the guard belongs in the fast suite
 * instead.
 */

afterEach(() => {
  cleanup()
})

function buttonsWith(onOpenHistory: () => void): HTMLElement {
  return render(
    <MastheadButtons
      onAddProject={() => Promise.resolve()}
      onAddRemoteProject={() => undefined}
      onOpenHistory={onOpenHistory}
      onOpenSettings={() => undefined}
    />
  ).container
}

describe('the masthead’s history button', () => {
  it('exists', () => {
    const button = buttonsWith(() => undefined).querySelector('[data-rail-history]')
    expect(button).not.toBeNull()
  })

  it('is reachable by name, not only by test hook', () => {
    // The label is what a screen reader and a person both use. A button present
    // in the DOM but unlabelled is not a door.
    const button = buttonsWith(() => undefined).querySelector<HTMLElement>('[data-rail-history]')
    expect(button?.getAttribute('aria-label')).toBeTruthy()
  })

  it('actually opens the sheet when pressed', () => {
    // The failure was a dropped *callback*, not a missing button, so pressing it
    // is the assertion that matters.
    const opened = vi.fn()
    buttonsWith(opened).querySelector<HTMLElement>('[data-rail-history]')?.click()
    expect(opened).toHaveBeenCalledTimes(1)
  })
})
