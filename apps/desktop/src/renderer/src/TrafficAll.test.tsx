/** @vitest-environment jsdom */
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TrafficRowShape } from '../../shared/ipc.js'
import type { TrafficState } from '../../shared/traffic-ipc.js'
import { TrafficAll } from './TrafficAll.js'
import type { TrafficStream } from './traffic-stream.js'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}))

vi.mock('./host-actions.js', () => ({ onHostReconnected: () => () => undefined }))

vi.mock('./TrafficRequestInspector.js', () => ({
  TrafficRequestInspector: (inspector: {
    readonly repo?: string
    readonly subscriptionId: string
    readonly captureId: string
  }) => (
    <div
      data-inspector={`${inspector.repo ?? ''}|${inspector.subscriptionId}|${inspector.captureId}`}
    />
  ),
}))

afterEach(() => {
  cleanup()
})

const row = (seq: number, path: string): TrafficRowShape => ({
  source: 'http',
  seq,
  requestId: `r${String(seq)}`,
  m: 'GET',
  u: `http://127.0.0.1:9000${path}`,
  dpop: false,
  status: 200,
  aborted: false,
  parsed: true,
  code: null,
  nextAction: null,
  transport: null,
})

const STATE: TrafficState = {
  capturing: true,
  port: 30_101,
  wantedPort: 30_101,
  address: '127.0.0.1:30101',
  origin: 'http://127.0.0.1:9000',
  access: 'lan',
  envVar: null,
  source: { kind: 'off' },
  failure: null,
  forwardedDevices: 0,
}

type Chorus = typeof window.chorus

describe('every repository’s requests together', () => {
  it('lists the shown repository’s rows with the others’ and opens one where it was captured', async () => {
    const attach = vi.fn<Chorus['attachTraffic']>(() =>
      Promise.resolve({
        subscriptionId: 'sub-web',
        captureId: 'cap-web',
        rows: [row(1, '/web/one')],
        seq: 1,
        state: STATE,
      })
    )
    const detach = vi.fn<Chorus['detachTraffic']>(() => Promise.resolve({ ok: true as const }))
    Object.assign(window, {
      chorus: {
        onTraffic: () => () => undefined,
        attachTraffic: attach,
        detachTraffic: detach,
        ackTraffic: () => Promise.resolve({ ok: true as const }),
      },
    })
    const shown: TrafficStream = {
      projectId: 'tpa',
      subscriptionId: 'sub-mobile',
      captureId: 'cap-mobile',
      seq: 1,
      rows: [row(1, '/mobile/one')],
      needsSnapshot: false,
    }
    const view = render(
      <TrafficAll
        projectId="tpa"
        units={[
          { repo: '/code/tpa/mobile', name: 'mobile' },
          { repo: '/code/tpa/web', name: 'web' },
        ]}
        shownRepo="/code/tpa/mobile"
        shown={{ repo: '/code/tpa/mobile', stream: shown }}
      />
    )
    await act(() => Promise.resolve())
    expect(attach).toHaveBeenCalledTimes(1)
    expect(attach).toHaveBeenCalledWith({ projectId: 'tpa', repo: '/code/tpa/web' })
    const listed = [...view.container.querySelectorAll('.traffic-all-row')]
    expect(
      listed.map((each) => each.querySelector('.traffic-all-repo')?.textContent).sort()
    ).toEqual(['mobile', 'web'])
    const web = listed.find((each) => each.textContent.includes('/web/one'))
    act(() => {
      web?.querySelector('button')?.click()
    })
    expect(view.container.querySelector('[data-inspector]')?.getAttribute('data-inspector')).toBe(
      '/code/tpa/web|sub-web|cap-web'
    )
    view.rerender(
      <TrafficAll
        projectId="tpa"
        units={[
          { repo: '/code/tpa/mobile', name: 'mobile' },
          { repo: '/code/tpa/web', name: 'web' },
        ]}
        shownRepo="/code/tpa/mobile"
        shown={{ repo: '/code/tpa/online', stream: shown }}
      />
    )
    expect(
      [...view.container.querySelectorAll('.traffic-all-repo')].map((each) => each.textContent)
    ).toEqual(['web'])
    view.unmount()
    expect(detach).toHaveBeenCalledWith({ projectId: 'tpa', subscriptionId: 'sub-web' })
  })
})
