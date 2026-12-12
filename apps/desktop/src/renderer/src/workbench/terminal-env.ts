import { TERMINAL_ENV_RECORD, TRAFFIC_ENV_NAME } from '../../../shared/traffic-ipc.js'
import {
  TERMINAL_ENV_CWDS_MAX,
  TERMINAL_ENV_DEADLINE_MS,
  type WorkbenchTerminalEnv,
} from '../../../shared/workbench-ipc.js'

export type TerminalEnvLists = readonly (readonly WorkbenchTerminalEnv[])[]

export type TerminalEnvironment = Readonly<Record<string, string | null | undefined>>

const MARKER_VERSION = 1

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isList = (value: unknown): value is readonly unknown[] => Array.isArray(value)

const isString = (value: unknown): value is string => typeof value === 'string'

const isStringOrNull = (value: unknown): value is string | null =>
  value === null || typeof value === 'string'

const parseJson = (raw: string): unknown => {
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed
  } catch {
    return undefined
  }
}

const sameEntries = (a: Record<string, unknown>, b: Record<string, unknown>): boolean => {
  const names = Object.keys(a)
  return (
    names.length === Object.keys(b).length &&
    names.every((name) => Object.hasOwn(b, name) && b[name] === a[name])
  )
}

const ISSUED_VERSION = 1

const wasIssued = (
  issued: readonly WorkbenchTerminalEnv[],
  name: string,
  value: unknown
): boolean => issued.some((pair) => pair.name === name && pair.value === value)

export function issueTerminalEnv(
  issued: readonly WorkbenchTerminalEnv[],
  env: WorkbenchTerminalEnv
): readonly WorkbenchTerminalEnv[] {
  if (wasIssued(issued, env.name, env.value)) return issued
  return [...issued, { name: env.name, value: env.value }]
}

export function parseIssuedTerminalEnv(raw: string | undefined): readonly WorkbenchTerminalEnv[] {
  const parsed = raw === undefined ? undefined : parseJson(raw)
  if (!isRecord(parsed) || parsed['version'] !== ISSUED_VERSION) return []
  const pairs = parsed['pairs']
  if (!isList(pairs)) return []
  let issued: readonly WorkbenchTerminalEnv[] = []
  for (const pair of pairs) {
    if (!isRecord(pair)) continue
    const name = pair['name']
    const value = pair['value']
    if (typeof name !== 'string' || typeof value !== 'string') continue
    if (!TRAFFIC_ENV_NAME.test(name)) continue
    issued = issueTerminalEnv(issued, { name, value })
  }
  return issued
}

interface TerminalEnvMarker {
  readonly applied: ReadonlyMap<string, string>
  readonly before: ReadonlyMap<string, string | null>
}

const markerEntries = <T>(
  value: unknown,
  accepts: (item: unknown) => item is T
): ReadonlyMap<string, T> | null => {
  if (!isRecord(value)) return null
  const entries = new Map<string, T>()
  for (const [name, item] of Object.entries(value)) {
    if (!TRAFFIC_ENV_NAME.test(name) || !accepts(item)) return null
    entries.set(name, item)
  }
  return entries
}

const decoded = (raw: string): string | undefined => {
  try {
    return decodeURIComponent(raw)
  } catch {
    return undefined
  }
}

const readMarker = (raw: unknown): TerminalEnvMarker | null => {
  const text = typeof raw === 'string' ? decoded(raw) : undefined
  const parsed = text === undefined ? undefined : parseJson(text)
  if (!isRecord(parsed) || parsed['v'] !== MARKER_VERSION) return null
  const applied = markerEntries(parsed['applied'], isString)
  const before = markerEntries(parsed['before'], isStringOrNull)
  return applied === null || before === null ? null : { applied, before }
}

const writeMarker = (
  applied: readonly WorkbenchTerminalEnv[],
  before: ReadonlyMap<string, string | null>
): string =>
  encodeURIComponent(
    JSON.stringify({
      v: MARKER_VERSION,
      applied: Object.fromEntries(applied.map(({ name, value }) => [name, value])),
      before: Object.fromEntries(before),
    })
  )

const earlierValue = (
  own: string | null | undefined,
  inherited: string | null | undefined
): string | null | undefined => (own !== undefined ? own : (inherited ?? undefined))

export function withTerminalVariables(
  env: TerminalEnvironment | undefined,
  variables: readonly WorkbenchTerminalEnv[],
  inherited?: TerminalEnvironment
): Record<string, string | null | undefined> | undefined {
  const marker = readMarker(env?.[TERMINAL_ENV_RECORD])
  if (variables.length === 0 && marker === null) return undefined
  const next = new Map<string, string | null | undefined>(Object.entries(env ?? {}))
  next.delete(TERMINAL_ENV_RECORD)
  if (marker !== null) {
    for (const [name, value] of marker.applied) {
      if (next.get(name) !== value) continue
      const earlier = marker.before.get(name)
      if (earlier === undefined) next.delete(name)
      else next.set(name, earlier)
    }
  }
  if (variables.length > 0) {
    const before = new Map<string, string | null>()
    for (const { name } of variables) {
      const value = earlierValue(next.get(name), inherited?.[name])
      if (value !== undefined) before.set(name, value)
    }
    for (const { name, value } of variables) next.set(name, value)
    next.set(TERMINAL_ENV_RECORD, writeMarker(variables, before))
  }
  return Object.fromEntries(next)
}

const processEnvironment = (env: TerminalEnvironment): Record<string, string> =>
  Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  )

const isEnvironment = (value: unknown): value is Record<string, string | null> =>
  isRecord(value) && Object.values(value).every(isStringOrNull)

const savedCwd = (terminal: unknown): string | null => {
  const details = isRecord(terminal) ? terminal['processDetails'] : undefined
  const cwd = isRecord(details) ? details['cwd'] : undefined
  return typeof cwd === 'string' && cwd !== '' ? cwd : null
}

export function savedTerminalCwds(raw: string | undefined): readonly (string | null)[] | null {
  const parsed = raw === undefined ? undefined : parseJson(raw)
  if (!isRecord(parsed) || parsed['version'] !== 1) return null
  const state = parsed['state']
  return isList(state) ? state.map(savedCwd) : null
}

export function reviveTerminalEnv(
  raw: string | undefined,
  issued: readonly WorkbenchTerminalEnv[],
  given: TerminalEnvLists
): { readonly raw: string | undefined; readonly cleaned: boolean } {
  if (raw === undefined) return { raw, cleaned: true }
  const parsed = parseJson(raw)
  if (!isRecord(parsed) || parsed['version'] !== 1) return { raw, cleaned: false }
  const revived = parsed['state']
  if (!isList(revived)) return { raw, cleaned: false }
  let complete = true
  let changed = false
  const state: unknown[] = []
  for (const [index, terminal] of revived.entries()) {
    const launch = isRecord(terminal) ? terminal['processLaunchConfig'] : undefined
    const variables = isRecord(launch) ? launch['env'] : undefined
    if (!isRecord(terminal) || !isRecord(launch) || !isEnvironment(variables)) {
      complete = false
      state.push(terminal)
      continue
    }
    const record = variables[TERMINAL_ENV_RECORD]
    if (record !== undefined && readMarker(record) === null) {
      state.push(terminal)
      continue
    }
    const base =
      record === undefined
        ? Object.fromEntries(
            Object.entries(variables).filter(([name, value]) => !wasIssued(issued, name, value))
          )
        : variables
    const next = processEnvironment(withTerminalVariables(base, given[index] ?? []) ?? base)
    if (sameEntries(variables, next)) {
      state.push(terminal)
      continue
    }
    changed = true
    state.push({ ...terminal, processLaunchConfig: { ...launch, env: next } })
  }
  return { raw: changed ? JSON.stringify({ ...parsed, state }) : raw, cleaned: complete }
}

export function cwdPath(cwd: string | { readonly path: string } | undefined): string | null {
  if (cwd === undefined) return null
  const path = typeof cwd === 'string' ? cwd : cwd.path
  return path === '' ? null : path
}

export function configuredCwd(value: unknown, root: string | undefined): string | null {
  if (typeof value !== 'string' || value === '' || value.includes('${')) return null
  if (value.startsWith('/')) return value
  return root === undefined ? null : `${root.replace(/\/+$/, '')}/${value}`
}

const withinDeadline = <T>(work: Promise<T>, deadline: number): Promise<T | null> =>
  new Promise((resolve) => {
    const timer = setTimeout(
      () => {
        resolve(null)
      },
      Math.max(0, deadline - Date.now())
    )
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      () => {
        clearTimeout(timer)
        resolve(null)
      }
    )
  })

export async function terminalEnvAt(
  cwds: readonly (string | null)[]
): Promise<TerminalEnvLists | null> {
  const unique = [...new Set(cwds)]
  const batches: (string | null)[][] = []
  for (let start = 0; start < unique.length; start += TERMINAL_ENV_CWDS_MAX) {
    batches.push(unique.slice(start, start + TERMINAL_ENV_CWDS_MAX))
  }
  if (batches.length === 0) batches.push([])
  const deadline = Date.now() + TERMINAL_ENV_DEADLINE_MS
  const answers = new Map<string | null, readonly WorkbenchTerminalEnv[]>()
  for (const batch of batches) {
    if (Date.now() >= deadline) return null
    const lists = await withinDeadline(
      Promise.resolve().then(() => window.chorusWorkbench.terminalEnv(batch, deadline)),
      deadline
    )
    if (lists === null) return null
    for (const [index, cwd] of batch.entries()) answers.set(cwd, lists[index] ?? [])
  }
  return cwds.map((cwd) => answers.get(cwd) ?? [])
}

export async function prepareTerminalEnv(): Promise<void> {
  await terminalEnvAt([])
}

export async function launchVariables(
  cwd: string | null
): Promise<readonly WorkbenchTerminalEnv[]> {
  return (await terminalEnvAt([cwd]))?.[0] ?? []
}

export function inheritedTerminalEnv(value: unknown): TerminalEnvironment | undefined {
  if (!isRecord(value)) return undefined
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string | null] =>
      isStringOrNull(entry[1])
    )
  )
}
