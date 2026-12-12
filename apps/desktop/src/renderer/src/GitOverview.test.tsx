/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import type { GitBoxState } from '../../shared/git-ipc.js'
import type { RunState } from '../../shared/run-ipc.js'
import { RepositoryPanel } from './RepositoryPanel.js'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { readonly count?: number }) =>
      options?.count === undefined ? key : `${key}:${String(options.count)}`,
  }),
}))

afterEach(() => {
  cleanup()
})

afterAll(() => {
  vi.unstubAllGlobals()
})

const state = (over: Partial<GitBoxState> = {}): GitBoxState => ({
  available: true,
  failure: null,
  branch: 'develop',
  track: { kind: 'tracking', ahead: 0, behind: 2 },
  dirty: [],
  dirtyCount: 0,
  branches: [],
  provider: { kind: 'other', host: null },
  readAt: 1,
  syncedAt: null,
  syncNote: null,
  error: null,
  ...over,
})

type Chorus = typeof window.chorus

const units = [
  { id: '/tpa/mobile', repo: '/tpa/mobile', name: 'mobile', branch: 'main', changed: 0 },
  { id: '/tpa/web', repo: '/tpa/web', name: 'web', branch: 'develop', changed: 0 },
]

function setup(
  selectable = true,
  checkoutAtRoot = false,
  runs: ReadonlyMap<string | undefined, RunState | null> = new Map()
) {
  const read = vi.fn<Chorus['readGitState']>(({ repo }) =>
    Promise.resolve(state({ dirtyCount: repo === '/tpa/web' ? 3 : 0 }))
  )
  const fetchGit = vi.fn<Chorus['fetchGit']>(() => Promise.resolve(state({ syncNote: 'fetched' })))
  const syncGit = vi.fn<Chorus['syncGit']>(({ repo }) =>
    repo === '/tpa/web'
      ? Promise.reject(new Error('unavailable'))
      : Promise.resolve(state({ syncNote: 'dirty' }))
  )
  vi.stubGlobal('chorus', { readGitState: read, fetchGit, syncGit })
  const select = vi.fn()
  const updated = vi.fn()
  const openAddress = vi.fn()
  const settings = vi.fn()
  const view = render(
    <RepositoryPanel
      projectId="tpa"
      units={
        checkoutAtRoot
          ? units.map((unit, i) => (i === 0 ? { ...unit, repo: undefined } : unit))
          : units
      }
      selected={undefined}
      scopeName="TPA"
      width={500}
      selectable={selectable}
      ready
      runs={runs}
      savingSelected={false}
      onSettings={settings}
      onSelect={select}
      onGitUpdated={updated}
      onOpenAddress={openAddress}
      onLogs={vi.fn()}
    />
  )
  return { view, read, fetchGit, syncGit, select, updated, openAddress, settings }
}

describe('the Repositories box', () => {
  it('shows each repository’s Git line in its row and runs bulk actions from the header', async () => {
    const { view, fetchGit, syncGit, select, updated } = setup()
    const web = await view.findByText('project.repos.changed:3')
    expect(web.closest('li')?.textContent).toContain('git.behind:2')
    expect(view.queryByRole('combobox')).toBeNull()
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: 'git.overview.fetchAll:2' }))
      await Promise.resolve()
    })
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: 'git.overview.syncAll:2' }))
      await Promise.resolve()
    })
    const expected = [
      [{ projectId: 'tpa', repo: '/tpa/mobile' }],
      [{ projectId: 'tpa', repo: '/tpa/web' }],
    ]
    expect(fetchGit.mock.calls).toEqual(expected)
    expect(syncGit.mock.calls).toEqual(expected)
    expect(updated).toHaveBeenCalledTimes(2)
    const mobile = view.getByRole('listitem', { name: 'mobile' })
    expect(within(mobile).getByText('git.syncNote.dirty')).toBeTruthy()
    expect(
      within(view.getByRole('listitem', { name: 'web' })).getByText('git.overview.unreadable')
    ).toBeTruthy()
    fireEvent.click(within(mobile).getByRole('button', { name: /^mobile/ }))
    expect(select).toHaveBeenCalledWith('/tpa/mobile')
  })

  it('sends an unnamed request for the root checkout and counts it only once', async () => {
    const { view, fetchGit } = setup(true, true)
    expect(view.getAllByRole('listitem')).toHaveLength(2)
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: 'git.overview.fetchAll:2' }))
      await Promise.resolve()
    })
    expect(fetchGit.mock.calls).toEqual([
      [{ projectId: 'tpa' }],
      [{ projectId: 'tpa', repo: '/tpa/web' }],
    ])
  })

  it('lists the repositories read-only on an older engine without Git requests', () => {
    const { view, read, select } = setup(false)
    expect(view.getByText('project.repos.readOnly')).toBeTruthy()
    const row = within(view.getByRole('listitem', { name: 'web' })).getByRole('button', {
      name: /^web/,
    })
    expect(row.hasAttribute('disabled')).toBe(true)
    fireEvent.click(row)
    expect(read).not.toHaveBeenCalled()
    expect(select).not.toHaveBeenCalled()
    expect(view.queryByRole('button', { name: 'git.overview.fetchAll:2' })).toBeNull()
  })

  const command = { id: 'dev', label: 'dev', command: 'npm run dev' }
  const origin = 'http://88.99.104.107:30081'

  it('shows a live service inside its card and the remote backend above the cards', () => {
    const web: RunState = {
      process: { kind: 'running', token: 1, active: command, pgid: 9, ready: true },
      cleanupPending: false,
      commands: null,
      available: true,
      devPort: 32_001,
      app: { kind: 'web', deviceUrl: null },
      origin,
    }
    const mobile: RunState = {
      process: { kind: 'idle' },
      cleanupPending: false,
      commands: null,
      available: true,
      devPort: null,
      origin,
    }
    const { view, openAddress } = setup(
      true,
      false,
      new Map([
        ['/tpa/web', web],
        ['/tpa/mobile', mobile],
      ])
    )
    const [remote] = view.getAllByRole('listitem')
    if (remote === undefined) throw new Error('rows missing')
    expect(remote.getAttribute('data-phase')).toBe('remote')
    const webCard = view.getByRole('listitem', { name: 'web' })
    const mobileCard = view.getByRole('listitem', { name: 'mobile' })
    expect(webCard.querySelector('.repository-service')?.getAttribute('data-phase')).toBe('ready')
    expect(mobileCard.querySelector('.repository-service')).toBeNull()
    fireEvent.click(within(webCard).getByRole('button', { name: 'project.repos.open' }))
    expect(openAddress).toHaveBeenCalledWith('http://localhost:32001')
    fireEvent.click(within(remote).getByRole('button', { name: 'project.repos.open' }))
    expect(openAddress).toHaveBeenLastCalledWith(origin)
  })

  it('asks for a port instead of calling a run without one ready', () => {
    const running: RunState = {
      process: { kind: 'running', token: 1, active: command, pgid: 9, ready: true },
      cleanupPending: false,
      commands: null,
      available: true,
      devPort: null,
      app: { kind: 'web', deviceUrl: null },
    }
    const { view, settings } = setup(true, false, new Map([['/tpa/web', running]]))
    const card = view.getByRole('listitem', { name: 'web' })
    expect(card.querySelector('.repository-service')?.getAttribute('data-phase')).toBe('noPort')
    expect(within(card).queryByRole('button', { name: 'project.repos.open' })).toBeNull()
    fireEvent.click(within(card).getByRole('button', { name: 'project.repos.setPort' }))
    expect(settings).toHaveBeenCalledWith('/tpa/web', 'command')
  })
})
