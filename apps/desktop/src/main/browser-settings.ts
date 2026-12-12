import { randomUUID } from 'node:crypto'
import { type FileHandle, mkdir, open, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { z } from 'zod'
import {
  BROWSER_FAVORITES_MAX,
  BROWSER_FOLDER_MAX,
  BROWSER_TITLE_MAX,
  BROWSER_URL_MAX,
  BrowserFavorite,
  BrowserFolder,
  BrowserIcon,
  BrowserProjectId,
  BrowserTabId,
  BrowserTitle,
  BrowserUrl,
  BrowserWebTabId,
  browserScrubUrl,
  isBrowserNavigable,
  type BrowserFailure,
  type BrowserSettingsStatus,
} from '../shared/browser-ipc.js'
import { WEB_TABS_MAX } from '../shared/workspace-layout.js'

export const BROWSER_SETTINGS_FILE = 'settings.json'
export const BROWSER_SETTINGS_ENTRIES_MAX = 512
export const BROWSER_SETTINGS_WEB_TABS_MAX = WEB_TABS_MAX * 2
export const BROWSER_SETTINGS_TABS_MAX = 1024
export const BROWSER_SETTINGS_MAX_BYTES = 16 * 1024 * 1024
export const BROWSER_SETTINGS_FAVORITES_BUDGET =
  BROWSER_SETTINGS_MAX_BYTES -
  BROWSER_SETTINGS_ENTRIES_MAX * (BROWSER_URL_MAX + BROWSER_FOLDER_MAX + 256)
const LAST_URL_DELAY_MS = 1500
const FILE_MODE = 0o600
const READ_CHUNK_BYTES = 64 * 1024
const SETTINGS_ENVELOPE_BYTES = Buffer.byteLength(
  `${JSON.stringify({ version: 3, projects: [], folders: [], webTabs: [], tabs: [] })}\n`,
  'utf8'
)

export function browserDataPath(userDataPath: string): string {
  return join(userDataPath, 'browser')
}

export function browserSettingsPath(userDataPath: string): string {
  return join(browserDataPath(userDataPath), BROWSER_SETTINGS_FILE)
}

export type BoundedRead =
  | { readonly kind: 'missing' }
  | { readonly kind: 'data'; readonly bytes: Buffer }
  | { readonly kind: 'too-large' }
  | { readonly kind: 'error' }

function errorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) return null
  return typeof error.code === 'string' ? error.code : null
}

export async function readBounded(path: string, maxBytes: number): Promise<BoundedRead> {
  let handle: FileHandle
  try {
    handle = await open(path, 'r')
  } catch (error) {
    return errorCode(error) === 'ENOENT' ? { kind: 'missing' } : { kind: 'error' }
  }
  try {
    const { size } = await handle.stat()
    if (size > maxBytes) return { kind: 'too-large' }
    const chunks: Buffer[] = []
    let total = 0
    while (total <= maxBytes) {
      const chunk = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, maxBytes + 1 - total))
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null)
      if (bytesRead === 0) return { kind: 'data', bytes: Buffer.concat(chunks, total) }
      chunks.push(chunk.subarray(0, bytesRead))
      total += bytesRead
    }
    return { kind: 'too-large' }
  } catch {
    return { kind: 'error' }
  } finally {
    await handle.close().catch(() => undefined)
  }
}

export async function writeAtomically(
  target: string,
  data: string | Uint8Array,
  mode: number
): Promise<void> {
  const directory = dirname(target)
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = join(directory, `.${basename(target)}.${randomUUID()}.tmp`)
  try {
    await writeFile(temporary, data, { mode, flag: 'wx' })
    await rename(temporary, target)
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

function unique(values: readonly string[]): boolean {
  return new Set(values).size === values.length
}

function favoriteIdsUnique(project: { readonly favorites: readonly BrowserFavorite[] }): boolean {
  return unique(project.favorites.map((favorite) => favorite.id))
}

const StoredUrl = BrowserUrl.refine(isBrowserNavigable)

const StoredFavorite = BrowserFavorite.refine((favorite) => isBrowserNavigable(favorite.url))

const StoredProject = z
  .object({
    projectId: BrowserProjectId,
    lastUrl: StoredUrl.nullable(),
    favorites: z.array(StoredFavorite).max(BROWSER_FAVORITES_MAX),
  })
  .strict()

const StoredWebTab = z
  .object({
    id: BrowserWebTabId,
    url: StoredUrl.nullable(),
    title: BrowserTitle,
    icon: BrowserIcon.nullable(),
  })
  .strict()

const StoredFolder = z
  .object({
    key: BrowserFolder,
    lastUrl: StoredUrl.nullable(),
    favorites: z.array(StoredFavorite).max(BROWSER_FAVORITES_MAX),
  })
  .strict()

const StoredTab = z
  .object({ projectId: BrowserProjectId, tab: BrowserTabId, url: StoredUrl })
  .strict()

const StoredSettings = z
  .object({
    version: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    projects: z.array(StoredProject).max(BROWSER_SETTINGS_ENTRIES_MAX),
    folders: z.array(StoredFolder).max(BROWSER_SETTINGS_ENTRIES_MAX).default([]),
    webTabs: z.array(StoredWebTab).max(BROWSER_SETTINGS_WEB_TABS_MAX).default([]),
    tabs: z.array(StoredTab).max(BROWSER_SETTINGS_TABS_MAX).default([]),
  })
  .strict()
  .refine((settings) => settings.version !== 1 || settings.folders.length === 0)
  .refine((settings) => settings.version === 3 || settings.tabs.length === 0)
  .refine((settings) => unique(settings.tabs.map((entry) => tabKey(entry.projectId, entry.tab))))
  .refine(
    (settings) => settings.projects.length + settings.folders.length <= BROWSER_SETTINGS_ENTRIES_MAX
  )
  .refine((settings) => unique(settings.projects.map((project) => project.projectId)))
  .refine((settings) => settings.projects.every(favoriteIdsUnique))
  .refine((settings) => unique(settings.folders.map((folder) => folder.key)))
  .refine((settings) => settings.folders.every(favoriteIdsUnique))
  .refine((settings) => unique(settings.webTabs.map((tab) => tab.id)))

export interface BrowserProjectSettings {
  readonly lastUrl: string | null
  readonly favorites: readonly BrowserFavorite[]
}

export interface BrowserFolderPlace {
  readonly folder: string
  readonly adopt: string | null
  readonly gather?: readonly string[]
}

export interface BrowserTabPlace {
  readonly projectId: string
  readonly tab: string
  readonly folder: string | null
}

export interface BrowserTabRead {
  readonly status: BrowserSettingsStatus
  readonly url: string | null
}

export interface BrowserFavoriteInput {
  readonly url: string
  readonly title: string
  readonly icon: string | null
}

export interface BrowserProjectRead {
  readonly status: BrowserSettingsStatus
  readonly settings: BrowserProjectSettings
}

export interface BrowserWebTabPage {
  readonly url: string | null
  readonly title: string
  readonly icon: string | null
}

export interface BrowserWebTabRead {
  readonly status: BrowserSettingsStatus
  readonly page: BrowserWebTabPage
}

export interface BrowserFavoritesOutcome {
  readonly favorites: readonly BrowserFavorite[]
  readonly failure: BrowserFailure | null
}

const EMPTY: BrowserProjectSettings = { lastUrl: null, favorites: [] }
const EMPTY_WEB_PAGE: BrowserWebTabPage = Object.freeze({ url: null, title: '', icon: null })

type Table = 'projects' | 'folders'

interface Slot {
  readonly table: Table
  readonly key: string
}

interface SettingsBytes {
  readonly projects: Map<string, number>
  readonly folders: Map<string, number>
  readonly webTabs: Map<string, number>
  readonly tabs: Map<string, number>
  total: number
}

interface Tables {
  readonly projects: Map<string, BrowserProjectSettings>
  readonly folders: Map<string, BrowserProjectSettings>
  readonly webTabs: Map<string, BrowserWebTabPage>
  readonly tabs: Map<string, string>
}

type Loaded =
  | {
      readonly kind: 'ready'
      projects: Map<string, BrowserProjectSettings>
      folders: Map<string, BrowserProjectSettings>
      webTabs: Map<string, BrowserWebTabPage>
      tabs: Map<string, string>
      bytes: SettingsBytes
    }
  | { readonly kind: 'corrupt' }
  | { readonly kind: 'unreadable' }

type Ready = Extract<Loaded, { kind: 'ready' }>

function emptyTables(): Tables {
  return { projects: new Map(), folders: new Map(), webTabs: new Map(), tabs: new Map() }
}

function tablesOf(loaded: Ready): Tables {
  return {
    projects: loaded.projects,
    folders: loaded.folders,
    webTabs: loaded.webTabs,
    tabs: loaded.tabs,
  }
}

function tabKey(projectId: string, tab: string): string {
  return `${projectId}\u0000${tab}`
}

function tabEntry(key: string, url: string): { projectId: string; tab: string; url: string } {
  const cut = key.indexOf('\u0000')
  return { projectId: key.slice(0, cut), tab: key.slice(cut + 1), url }
}

function decode(read: BoundedRead): Loaded {
  if (read.kind === 'missing') return readySettings(emptyTables())
  if (read.kind === 'error') return { kind: 'unreadable' }
  if (read.kind === 'too-large') return { kind: 'corrupt' }
  let raw: unknown
  try {
    raw = JSON.parse(read.bytes.toString('utf8'))
  } catch {
    return { kind: 'corrupt' }
  }
  const parsed = StoredSettings.safeParse(raw)
  if (!parsed.success) return { kind: 'corrupt' }
  return readySettings({
    projects: new Map(
      parsed.data.projects.map((project): [string, BrowserProjectSettings] => [
        project.projectId,
        { lastUrl: project.lastUrl, favorites: project.favorites },
      ])
    ),
    folders: new Map(
      parsed.data.folders.map((folder): [string, BrowserProjectSettings] => [
        folder.key,
        { lastUrl: folder.lastUrl, favorites: folder.favorites },
      ])
    ),
    webTabs: new Map(
      parsed.data.webTabs.map((tab): [string, BrowserWebTabPage] => [
        tab.id,
        { url: tab.url, title: tab.title, icon: tab.icon },
      ])
    ),
    tabs: new Map(
      parsed.data.tabs.map((entry): [string, string] => [
        tabKey(entry.projectId, entry.tab),
        entry.url,
      ])
    ),
  })
}

function settingsBytes(table: Table, key: string, settings: BrowserProjectSettings): number {
  if (settings.lastUrl === null && settings.favorites.length === 0) return 0
  const entry =
    table === 'projects'
      ? { projectId: key, lastUrl: settings.lastUrl, favorites: settings.favorites }
      : { key, lastUrl: settings.lastUrl, favorites: settings.favorites }
  return Buffer.byteLength(JSON.stringify(entry), 'utf8')
}

function webTabBytes(id: string, page: BrowserWebTabPage): number {
  return Buffer.byteLength(JSON.stringify({ id, ...page }), 'utf8')
}

function tabBytes(key: string, url: string): number {
  return Buffer.byteLength(JSON.stringify(tabEntry(key, url)), 'utf8')
}

function entryBytes(bytes: number): number {
  return bytes === 0 ? 0 : bytes + 1
}

function measureBytes(tables: Tables, previous?: Ready): SettingsBytes {
  const sizes: SettingsBytes = {
    projects: new Map(),
    folders: new Map(),
    webTabs: new Map(),
    tabs: new Map(),
    total: SETTINGS_ENVELOPE_BYTES,
  }
  for (const table of ['projects', 'folders'] as const) {
    for (const [key, settings] of tables[table]) {
      const cached =
        previous?.[table].get(key) === settings ? previous.bytes[table].get(key) : undefined
      const bytes = cached ?? settingsBytes(table, key, settings)
      sizes[table].set(key, bytes)
      sizes.total += entryBytes(bytes)
    }
  }
  for (const [id, page] of tables.webTabs) {
    const cached = previous?.webTabs.get(id) === page ? previous.bytes.webTabs.get(id) : undefined
    const bytes = cached ?? webTabBytes(id, page)
    sizes.webTabs.set(id, bytes)
    sizes.total += entryBytes(bytes)
  }
  for (const [key, url] of tables.tabs) {
    const cached = previous?.tabs.get(key) === url ? previous.bytes.tabs.get(key) : undefined
    const bytes = cached ?? tabBytes(key, url)
    sizes.tabs.set(key, bytes)
    sizes.total += entryBytes(bytes)
  }
  return sizes
}

function readySettings(tables: Tables): Ready {
  return { kind: 'ready', ...tables, bytes: measureBytes(tables) }
}

function kept(settings: BrowserProjectSettings): boolean {
  return settings.lastUrl !== null || settings.favorites.length > 0
}

function encode(tables: Tables): string {
  const stored = StoredSettings.parse({
    version: 3,
    projects: [...tables.projects]
      .filter(([, settings]) => kept(settings))
      .map(([projectId, settings]) => ({
        projectId,
        lastUrl: settings.lastUrl,
        favorites: [...settings.favorites],
      })),
    folders: [...tables.folders]
      .filter(([, settings]) => kept(settings))
      .map(([key, settings]) => ({
        key,
        lastUrl: settings.lastUrl,
        favorites: [...settings.favorites],
      })),
    webTabs: [...tables.webTabs].map(([id, page]) => ({ id, ...page })),
    tabs: [...tables.tabs].map(([key, url]) => tabEntry(key, url)),
  })
  return `${JSON.stringify(stored)}\n`
}

function failureOf(kind: 'corrupt' | 'unreadable'): BrowserFailure {
  return kind === 'corrupt' ? 'settings-corrupt' : 'settings-unreadable'
}

function validSlot(slot: Slot): boolean {
  return slot.table === 'projects'
    ? BrowserProjectId.safeParse(slot.key).success
    : BrowserFolder.safeParse(slot.key).success
}

function full(loaded: Ready): boolean {
  return loaded.projects.size + loaded.folders.size >= BROWSER_SETTINGS_ENTRIES_MAX
}

function admissibleIcon(icon: string | null): string | null {
  return icon !== null && BrowserIcon.safeParse(icon).success ? icon : null
}

function separatorsOf(folder: string): readonly string[] {
  return folder.slice(folder.indexOf('\u0000') + 1).startsWith('/') ? ['/'] : ['/', '\\']
}

function within(own: string, folder: string): string | null {
  if (folder === own) return ''
  for (const separator of separatorsOf(own)) {
    const prefix = own.endsWith(separator) ? own : `${own}${separator}`
    if (folder.startsWith(prefix)) return `${separator}${folder.slice(prefix.length)}`
  }
  return null
}

export function containsFolder(own: string, folder: string): boolean {
  return within(own, folder) !== null
}

export function movedFolder(from: string, to: string, folder: string): string | null {
  const rest = within(from, folder)
  if (rest === null) return null
  if (rest === '') return to
  const separator = rest.slice(0, 1)
  return to.endsWith(separator) ? `${to}${rest.slice(1)}` : `${to}${rest}`
}

function merged(
  kept: BrowserProjectSettings,
  joining: BrowserProjectSettings
): BrowserProjectSettings | null {
  const urls = new Set(kept.favorites.map((favorite) => favorite.url))
  const ids = new Set(kept.favorites.map((favorite) => favorite.id))
  const added = joining.favorites.filter(
    (favorite) => !urls.has(favorite.url) && !ids.has(favorite.id)
  )
  if (kept.favorites.length + added.length > BROWSER_FAVORITES_MAX) return null
  return { lastUrl: kept.lastUrl ?? joining.lastUrl, favorites: [...kept.favorites, ...added] }
}

export class BrowserSettingsStore {
  private readonly path: string
  private readonly delayMs: number
  private tail: Promise<void> = Promise.resolve()
  private loaded: Loaded | null = null
  private dirty = false
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(userDataPath: string, options: { readonly lastUrlDelayMs?: number } = {}) {
    this.path = browserSettingsPath(userDataPath)
    this.delayMs = options.lastUrlDelayMs ?? LAST_URL_DELAY_MS
  }

  status(): Promise<BrowserSettingsStatus> {
    return this.run(async () => (await this.load()).kind)
  }

  project(projectId: string): Promise<BrowserProjectRead> {
    return this.run(async () => {
      const loaded = await this.load()
      if (loaded.kind !== 'ready') return { status: loaded.kind, settings: EMPTY }
      return { status: 'ready', settings: loaded.projects.get(projectId) ?? EMPTY }
    })
  }

  folder(place: BrowserFolderPlace): Promise<BrowserProjectRead> {
    return this.run(async () => {
      const loaded = await this.load()
      if (loaded.kind !== 'ready') return { status: loaded.kind, settings: EMPTY }
      this.adopt(loaded, place)
      if (place.gather !== undefined) this.gather(loaded, place.folder, place.gather)
      return { status: 'ready', settings: loaded.folders.get(place.folder) ?? EMPTY }
    })
  }

  projectTab(place: BrowserTabPlace): Promise<BrowserTabRead> {
    return this.run(async () => {
      const loaded = await this.load()
      if (loaded.kind !== 'ready') return { status: loaded.kind, url: null }
      const stored = loaded.tabs.get(tabKey(place.projectId, place.tab))
      if (stored !== undefined) return { status: 'ready', url: stored }
      return { status: 'ready', url: this.firstTab(loaded, place) }
    })
  }

  setProjectTabUrl(
    projectId: string,
    tab: string,
    url: string | null
  ): Promise<BrowserFailure | null> {
    return this.run(async () => {
      const loaded = await this.load()
      if (loaded.kind !== 'ready') return failureOf(loaded.kind)
      if (!BrowserProjectId.safeParse(projectId).success || !BrowserTabId.safeParse(tab).success) {
        return 'unknown-browser'
      }
      const key = tabKey(projectId, tab)
      const next = url === null ? null : browserScrubUrl(url)
      const current = loaded.tabs.get(key) ?? null
      if (current === next) return null
      const previousBytes = loaded.bytes.tabs.get(key) ?? 0
      if (next === null) {
        loaded.tabs.delete(key)
        loaded.bytes.tabs.delete(key)
        loaded.bytes.total -= entryBytes(previousBytes)
        this.schedule()
        return null
      }
      if (current === null && loaded.tabs.size >= BROWSER_SETTINGS_TABS_MAX) return 'limit'
      const nextBytes = tabBytes(key, next)
      const total = loaded.bytes.total - entryBytes(previousBytes) + entryBytes(nextBytes)
      if (total > BROWSER_SETTINGS_MAX_BYTES) return 'limit'
      loaded.tabs.set(key, next)
      loaded.bytes.tabs.set(key, nextBytes)
      loaded.bytes.total = total
      this.schedule()
      return null
    })
  }

  removeProjectTab(projectId: string, tab: string): Promise<BrowserFailure | null> {
    return this.run(async () => {
      const loaded = await this.load()
      if (loaded.kind !== 'ready') return failureOf(loaded.kind)
      const key = tabKey(projectId, tab)
      if (!loaded.tabs.has(key)) return null
      const tabs = new Map(loaded.tabs)
      tabs.delete(key)
      return this.write(loaded, { ...tablesOf(loaded), tabs })
    })
  }

  webTab(webTabId: string): Promise<BrowserWebTabRead> {
    return this.run(async () => {
      const loaded = await this.load()
      if (loaded.kind !== 'ready') return { status: loaded.kind, page: EMPTY_WEB_PAGE }
      return { status: 'ready', page: loaded.webTabs.get(webTabId) ?? EMPTY_WEB_PAGE }
    })
  }

  favorite(projectId: string, favoriteId: string): Promise<BrowserFavorite | null> {
    return this.favoriteIn({ table: 'projects', key: projectId }, favoriteId)
  }

  folderFavorite(folder: string, favoriteId: string): Promise<BrowserFavorite | null> {
    return this.favoriteIn({ table: 'folders', key: folder }, favoriteId)
  }

  setLastUrl(projectId: string, url: string | null): Promise<BrowserFailure | null> {
    return this.lastUrlIn({ table: 'projects', key: projectId }, url)
  }

  setFolderLastUrl(folder: string, url: string | null): Promise<BrowserFailure | null> {
    return this.lastUrlIn({ table: 'folders', key: folder }, url)
  }

  setWebTabPage(webTabId: string, page: BrowserWebTabPage): Promise<BrowserFailure | null> {
    return this.run(async () => {
      const loaded = await this.load()
      if (loaded.kind !== 'ready') return failureOf(loaded.kind)
      if (!BrowserWebTabId.safeParse(webTabId).success) return 'unknown-browser'
      const next: BrowserWebTabPage = {
        url: page.url === null ? null : browserScrubUrl(page.url),
        title: page.title.slice(0, BROWSER_TITLE_MAX),
        icon: admissibleIcon(page.icon),
      }
      const current = loaded.webTabs.get(webTabId)
      const previous = current ?? EMPTY_WEB_PAGE
      if (
        previous.url === next.url &&
        previous.title === next.title &&
        previous.icon === next.icon
      ) {
        return null
      }
      if (current === undefined && loaded.webTabs.size >= BROWSER_SETTINGS_WEB_TABS_MAX) {
        return 'limit'
      }
      const previousBytes = loaded.bytes.webTabs.get(webTabId) ?? 0
      const nextBytes = webTabBytes(webTabId, next)
      const total = loaded.bytes.total - entryBytes(previousBytes) + entryBytes(nextBytes)
      if (total > BROWSER_SETTINGS_MAX_BYTES) return 'limit'
      loaded.webTabs.set(webTabId, next)
      loaded.bytes.webTabs.set(webTabId, nextBytes)
      loaded.bytes.total = total
      this.schedule()
      return null
    })
  }

  removeWebTab(webTabId: string): Promise<BrowserFailure | null> {
    return this.run(async () => {
      const loaded = await this.load()
      if (loaded.kind !== 'ready') return failureOf(loaded.kind)
      if (!BrowserWebTabId.safeParse(webTabId).success) return 'unknown-browser'
      if (!loaded.webTabs.has(webTabId)) return null
      const webTabs = new Map(loaded.webTabs)
      webTabs.delete(webTabId)
      return this.write(loaded, { ...tablesOf(loaded), webTabs })
    })
  }

  addFavorite(projectId: string, input: BrowserFavoriteInput): Promise<BrowserFavoritesOutcome> {
    return this.addFavoriteIn({ table: 'projects', key: projectId }, input)
  }

  addFolderFavorite(folder: string, input: BrowserFavoriteInput): Promise<BrowserFavoritesOutcome> {
    return this.addFavoriteIn({ table: 'folders', key: folder }, input)
  }

  removeFavorite(projectId: string, favoriteId: string): Promise<BrowserFavoritesOutcome> {
    return this.removeFavoriteIn({ table: 'projects', key: projectId }, favoriteId)
  }

  removeFolderFavorite(folder: string, favoriteId: string): Promise<BrowserFavoritesOutcome> {
    return this.removeFavoriteIn({ table: 'folders', key: folder }, favoriteId)
  }

  prune(
    knownProjects: ReadonlySet<string>,
    knownWebTabs: ReadonlySet<string>,
    ownFolders: readonly string[] | null = null
  ): Promise<BrowserFailure | null> {
    return this.run(async () => {
      const loaded = await this.load()
      if (loaded.kind !== 'ready') return failureOf(loaded.kind)
      const projects = new Map(
        [...loaded.projects].filter(([projectId]) => knownProjects.has(projectId))
      )
      const folders =
        ownFolders === null
          ? loaded.folders
          : new Map(
              [...loaded.folders].filter(([key]) =>
                ownFolders.some((own) => containsFolder(own, key))
              )
            )
      const webTabs = new Map([...loaded.webTabs].filter(([id]) => knownWebTabs.has(id)))
      const tabs = new Map(
        [...loaded.tabs].filter(([key]) => knownProjects.has(tabEntry(key, '').projectId))
      )
      if (
        projects.size === loaded.projects.size &&
        folders.size === loaded.folders.size &&
        webTabs.size === loaded.webTabs.size &&
        tabs.size === loaded.tabs.size
      ) {
        return null
      }
      return this.write(loaded, { projects, folders, webTabs, tabs })
    })
  }

  relocate(
    from: string,
    to: string,
    keep: (folder: string) => boolean
  ): Promise<BrowserFailure | null> {
    return this.run(async () => {
      const loaded = await this.load()
      if (loaded.kind !== 'ready') return failureOf(loaded.kind)
      const moves = [...loaded.folders].flatMap(([key, settings]) => {
        const target = movedFolder(from, to, key)
        return target === null || target === key ? [] : [{ key, target, settings }]
      })
      if (moves.length === 0) return null
      const folders = new Map(loaded.folders)
      for (const move of moves) if (!keep(move.key)) folders.delete(move.key)
      for (const move of moves) {
        if (!BrowserFolder.safeParse(move.target).success) return 'limit'
        const existing = folders.get(move.target)
        const next = existing === undefined ? move.settings : merged(existing, move.settings)
        if (next === null) return 'limit'
        folders.set(move.target, next)
      }
      if (folders.size + loaded.projects.size > BROWSER_SETTINGS_ENTRIES_MAX) return 'limit'
      return this.write(loaded, { ...tablesOf(loaded), folders })
    })
  }

  flush(): Promise<BrowserFailure | null> {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    return this.run(() => this.persist())
  }

  private adopt(loaded: Ready, place: BrowserFolderPlace): void {
    if (place.adopt === null || !BrowserFolder.safeParse(place.folder).success) return
    const legacy = loaded.projects.get(place.adopt)
    if (legacy === undefined) return
    const projects = new Map(loaded.projects)
    projects.delete(place.adopt)
    const folders = new Map(loaded.folders)
    const existing = loaded.folders.get(place.folder)
    const next = existing === undefined ? legacy : merged(existing, legacy)
    if (next === null) return
    folders.set(place.folder, next)
    const tables = { ...tablesOf(loaded), projects, folders }
    const bytes = measureBytes(tables, loaded)
    if (bytes.total > BROWSER_SETTINGS_MAX_BYTES) return
    loaded.projects = projects
    loaded.folders = folders
    loaded.bytes = bytes
    this.schedule()
  }

  private firstTab(loaded: Ready, place: BrowserTabPlace): string | null {
    if (!BrowserTabId.safeParse(place.tab).success) return null
    const slot: Slot =
      place.folder === null
        ? { table: 'projects', key: place.projectId }
        : { table: 'folders', key: place.folder }
    const current = loaded[slot.table].get(slot.key)
    const url = current?.lastUrl ?? null
    if (current === undefined || url === null) return null
    const table = new Map(loaded[slot.table])
    table.set(slot.key, { lastUrl: null, favorites: current.favorites })
    const tabs = new Map(loaded.tabs)
    tabs.set(tabKey(place.projectId, place.tab), url)
    const tables =
      slot.table === 'projects'
        ? { ...tablesOf(loaded), projects: table, tabs }
        : { ...tablesOf(loaded), folders: table, tabs }
    const bytes = measureBytes(tables, loaded)
    if (bytes.total > BROWSER_SETTINGS_MAX_BYTES) return url
    loaded.projects = tables.projects
    loaded.folders = tables.folders
    loaded.tabs = tabs
    loaded.bytes = bytes
    this.schedule()
    return url
  }

  private gather(loaded: Ready, own: string, others: readonly string[]): void {
    if (!BrowserFolder.safeParse(own).success) return
    const children = [...loaded.folders].filter(
      ([key, settings]) =>
        key !== own &&
        containsFolder(own, key) &&
        settings.favorites.length > 0 &&
        !others.some((other) => other !== own && containsFolder(other, key))
    )
    if (children.length === 0) return
    if (!loaded.folders.has(own) && full(loaded)) return
    const folders = new Map(loaded.folders)
    let gathered = folders.get(own) ?? EMPTY
    for (const [key, settings] of children) {
      const urls = new Set(gathered.favorites.map((favorite) => favorite.url))
      const ids = new Set(gathered.favorites.map((favorite) => favorite.id))
      const moving: BrowserFavorite[] = []
      const staying: BrowserFavorite[] = []
      for (const favorite of settings.favorites) {
        if (urls.has(favorite.url)) continue
        if (
          ids.has(favorite.id) ||
          gathered.favorites.length + moving.length >= BROWSER_FAVORITES_MAX
        ) {
          staying.push(favorite)
          continue
        }
        moving.push(favorite)
        urls.add(favorite.url)
      }
      gathered = { lastUrl: gathered.lastUrl, favorites: [...gathered.favorites, ...moving] }
      folders.set(key, { lastUrl: settings.lastUrl, favorites: staying })
    }
    folders.set(own, gathered)
    const tables = { ...tablesOf(loaded), folders }
    const bytes = measureBytes(tables, loaded)
    if (bytes.total > BROWSER_SETTINGS_MAX_BYTES) return
    loaded.folders = folders
    loaded.bytes = bytes
    this.schedule()
  }

  private favoriteIn(slot: Slot, favoriteId: string): Promise<BrowserFavorite | null> {
    return this.run(async () => {
      const loaded = await this.load()
      if (loaded.kind !== 'ready') return null
      const favorites = loaded[slot.table].get(slot.key)?.favorites ?? []
      return favorites.find((favorite) => favorite.id === favoriteId) ?? null
    })
  }

  private lastUrlIn(slot: Slot, url: string | null): Promise<BrowserFailure | null> {
    return this.run(async () => {
      const loaded = await this.load()
      if (loaded.kind !== 'ready') return failureOf(loaded.kind)
      if (!validSlot(slot)) return 'unknown-project'
      const table = loaded[slot.table]
      const lastUrl = url === null ? null : browserScrubUrl(url)
      const current = table.get(slot.key)
      if ((current?.lastUrl ?? null) === lastUrl) return null
      if (current === undefined && full(loaded)) return 'limit'
      const next = { lastUrl, favorites: current?.favorites ?? [] }
      const previousBytes = loaded.bytes[slot.table].get(slot.key) ?? 0
      const nextBytes =
        previousBytes === 0
          ? settingsBytes(slot.table, slot.key, next)
          : lastUrl === null && next.favorites.length === 0
            ? 0
            : previousBytes +
              Buffer.byteLength(JSON.stringify(lastUrl), 'utf8') -
              Buffer.byteLength(JSON.stringify(current?.lastUrl ?? null), 'utf8')
      const total = loaded.bytes.total - entryBytes(previousBytes) + entryBytes(nextBytes)
      if (total > BROWSER_SETTINGS_MAX_BYTES) return 'limit'
      table.set(slot.key, next)
      loaded.bytes[slot.table].set(slot.key, nextBytes)
      loaded.bytes.total = total
      this.schedule()
      return null
    })
  }

  private addFavoriteIn(slot: Slot, input: BrowserFavoriteInput): Promise<BrowserFavoritesOutcome> {
    return this.run(async () => {
      const loaded = await this.load()
      if (loaded.kind !== 'ready') return { favorites: [], failure: failureOf(loaded.kind) }
      if (!validSlot(slot)) return { favorites: [], failure: 'unknown-project' }
      const table = loaded[slot.table]
      const current = table.get(slot.key) ?? EMPTY
      const url = browserScrubUrl(input.url)
      if (url === null) return { favorites: current.favorites, failure: 'not-eligible' }
      if (current.favorites.some((favorite) => favorite.url === url)) {
        return { favorites: current.favorites, failure: null }
      }
      if (current.favorites.length >= BROWSER_FAVORITES_MAX) {
        return { favorites: current.favorites, failure: 'limit' }
      }
      if (!table.has(slot.key) && full(loaded)) {
        return { favorites: current.favorites, failure: 'limit' }
      }
      const favorite = BrowserFavorite.safeParse({
        id: randomUUID(),
        url,
        title: input.title.slice(0, BROWSER_TITLE_MAX),
        icon: admissibleIcon(input.icon),
      })
      if (!favorite.success) return { favorites: current.favorites, failure: 'failed' }
      return this.commit(loaded, slot, {
        lastUrl: current.lastUrl,
        favorites: [...current.favorites, favorite.data],
      })
    })
  }

  private removeFavoriteIn(slot: Slot, favoriteId: string): Promise<BrowserFavoritesOutcome> {
    return this.run(async () => {
      const loaded = await this.load()
      if (loaded.kind !== 'ready') return { favorites: [], failure: failureOf(loaded.kind) }
      const current = loaded[slot.table].get(slot.key) ?? EMPTY
      const favorites = current.favorites.filter((favorite) => favorite.id !== favoriteId)
      if (favorites.length === current.favorites.length) {
        return { favorites: current.favorites, failure: 'not-found' }
      }
      return this.commit(loaded, slot, { lastUrl: current.lastUrl, favorites })
    })
  }

  private run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task)
    this.tail = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  private async load(): Promise<Loaded> {
    if (this.loaded !== null && this.loaded.kind !== 'unreadable') return this.loaded
    this.loaded = decode(await readBounded(this.path, BROWSER_SETTINGS_MAX_BYTES))
    return this.loaded
  }

  private async commit(
    loaded: Ready,
    slot: Slot,
    next: BrowserProjectSettings
  ): Promise<BrowserFavoritesOutcome> {
    const previous = loaded[slot.table].get(slot.key)?.favorites ?? []
    const table = new Map(loaded[slot.table])
    table.set(slot.key, next)
    const tables =
      slot.table === 'projects'
        ? { ...tablesOf(loaded), projects: table }
        : { ...tablesOf(loaded), folders: table }
    const failure = await this.write(loaded, tables, BROWSER_SETTINGS_FAVORITES_BUDGET)
    return failure === null
      ? { favorites: next.favorites, failure: null }
      : { favorites: previous, failure }
  }

  private async write(
    loaded: Ready,
    tables: Tables,
    budget = BROWSER_SETTINGS_MAX_BYTES
  ): Promise<BrowserFailure | null> {
    let text: string
    try {
      text = encode(tables)
    } catch {
      return 'failed'
    }
    const bytes = Buffer.byteLength(text, 'utf8')
    if (bytes > BROWSER_SETTINGS_MAX_BYTES) return 'limit'
    const sizes = measureBytes(tables, loaded)
    if (budget < BROWSER_SETTINGS_MAX_BYTES) {
      const pageBytes =
        [...sizes.webTabs.values(), ...sizes.tabs.values()].reduce(
          (total, size) => total + entryBytes(size),
          0
        ) -
        (tables.webTabs.size === 0 ? 0 : 1) -
        (tables.tabs.size === 0 ? 0 : 1)
      if (bytes - pageBytes > budget && bytes > loaded.bytes.total) return 'limit'
    }
    try {
      await writeAtomically(this.path, text, FILE_MODE)
    } catch {
      return 'failed'
    }
    loaded.projects = tables.projects
    loaded.folders = tables.folders
    loaded.webTabs = tables.webTabs
    loaded.tabs = tables.tabs
    loaded.bytes = sizes
    this.dirty = false
    return null
  }

  private schedule(): void {
    this.dirty = true
    if (this.timer !== null) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.run(() => this.persist())
    }, this.delayMs)
  }

  private async persist(): Promise<BrowserFailure | null> {
    const loaded = this.loaded
    if (!this.dirty || loaded?.kind !== 'ready') return null
    return this.write(loaded, tablesOf(loaded))
  }
}
