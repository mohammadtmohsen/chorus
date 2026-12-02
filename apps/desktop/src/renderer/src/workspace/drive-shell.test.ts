import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { EMPTY_WORKSPACE } from './layout.js'
import { useWorkspaceStore, workspaceSnapshot } from './store.js'

const reset = (): void => {
  useWorkspaceStore.setState({ ...EMPTY_WORKSPACE, driveOpen: false, hydrated: true, detached: {} })
}
beforeEach(reset)
afterEach(reset)

describe('Drive and global web tab visibility', () => {
  it('switches from a showing web tab to Drive and back without deleting tabs', () => {
    const state = useWorkspaceStore.getState()
    state.insertWebTab('web-one', 0, true)
    state.showDrive()
    expect(useWorkspaceStore.getState().driveOpen).toBe(true)
    expect(useWorkspaceStore.getState().webTabs).toEqual({
      tabs: [{ id: 'web-one' }],
      activeId: 'web-one',
      showing: false,
    })
    state.activateWebTab('web-one')
    expect(useWorkspaceStore.getState().driveOpen).toBe(false)
    expect(useWorkspaceStore.getState().webTabs.showing).toBe(true)
  })

  it('keeps Drive open when a background web tab is added, and closes it for a foreground tab', () => {
    const state = useWorkspaceStore.getState()
    state.showDrive()
    state.insertWebTab('background', 0, false)
    expect(useWorkspaceStore.getState().driveOpen).toBe(true)
    state.insertWebTab('foreground', 1, true)
    expect(useWorkspaceStore.getState().driveOpen).toBe(false)
  })

  it('stays open when its tab is pressed again, closes on a project reveal, and stays out of snapshots', () => {
    const state = useWorkspaceStore.getState()
    state.showDrive()
    expect(workspaceSnapshot(useWorkspaceStore.getState())).not.toHaveProperty('driveOpen')
    state.showDrive()
    expect(useWorkspaceStore.getState().driveOpen).toBe(true)
    state.showProjects()
    expect(useWorkspaceStore.getState().driveOpen).toBe(false)
  })
})
