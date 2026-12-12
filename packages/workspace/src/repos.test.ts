import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { discoverRepos } from './repos.js'

const keyOf = (path: string): string => path.replace(/[/\\]+$/, '')

let base: string
let env: NodeJS.ProcessEnv

function init(path: string): void {
  mkdirSync(path, { recursive: true })
  execFileSync('git', ['init', '-b', 'main', path], { env, stdio: ['ignore', 'pipe', 'pipe'] })
}

function commit(path: string): void {
  execFileSync('git', ['commit', '--allow-empty', '-m', 'first'], {
    cwd: path,
    env: {
      ...env,
      GIT_AUTHOR_NAME: 'Fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_NAME: 'Fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function worktree(main: string, path: string, branch: string): void {
  execFileSync('git', ['worktree', 'add', '-b', branch, path], {
    cwd: main,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'chorus-repos-')))
  const configPath = join(base, 'gitconfig')
  writeFileSync(configPath, '')
  env = { ...process.env, GIT_CONFIG_GLOBAL: configPath, GIT_CONFIG_SYSTEM: configPath }
})

describe('discoverRepos', () => {
  it('treats a root that is a checkout as single, even with checkouts inside it', async () => {
    const root = join(base, 'web')
    init(root)
    init(join(root, 'nested-a'))
    init(join(root, 'nested-b'))
    const found = await discoverRepos(root, keyOf)
    expect(found.shape).toBe('single')
    expect(found.rootInWorkTree).toBe(true)
    expect(found.repos.map((repo) => repo.root)).toEqual([root])
  })

  it('treats a folder inside an ancestor checkout as single', async () => {
    const root = join(base, 'web', 'packages')
    init(join(base, 'web'))
    init(join(root, 'one'))
    init(join(root, 'two'))
    const found = await discoverRepos(root, keyOf)
    expect(found.shape).toBe('single')
    expect(found.rootInWorkTree).toBe(true)
  })

  it('keeps a folder with no checkouts, or one, single at its root', async () => {
    const empty = join(base, 'empty')
    mkdirSync(join(empty, 'plain'), { recursive: true })
    expect((await discoverRepos(empty, keyOf)).repos.map((repo) => repo.root)).toEqual([empty])

    const one = join(base, 'one')
    init(join(one, 'web'))
    const found = await discoverRepos(one, keyOf)
    expect(found.shape).toBe('single')
    expect(found.rootInWorkTree).toBe(false)
    expect(found.repos.map((repo) => repo.root)).toEqual([one])
    expect(found.checkouts.map((repo) => repo.name)).toEqual(['web'])
  })

  it('reports a missing root with no repos', async () => {
    const found = await discoverRepos(join(base, 'gone'), keyOf)
    expect(found).toEqual({
      shape: 'single',
      rootInWorkTree: false,
      root: null,
      checkouts: [],
      worktrees: [],
      repos: [],
    })
  })

  it('keeps a checkout name with trailing whitespace', async () => {
    const root = join(base, 'spaces')
    init(join(root, 'web '))
    init(join(root, 'mobile'))
    const found = await discoverRepos(root, keyOf)
    expect(found.repos.map((repo) => repo.name)).toEqual(['mobile', 'web '])
  })

  it('finds two or more direct checkouts as multi, sorted by name, ignoring plain folders', async () => {
    const root = join(base, 'tpa')
    init(join(root, 'web'))
    init(join(root, 'mobile'))
    init(join(root, 'online'))
    mkdirSync(join(root, 'docs'))
    const found = await discoverRepos(root, keyOf)
    expect(found.shape).toBe('multi')
    expect(found.repos.map((repo) => repo.name)).toEqual(['mobile', 'online', 'web'])
    expect(found.repos.every((repo) => repo.worktreeOf === null)).toBe(true)
  })

  it('does not look two levels down', async () => {
    const root = join(base, 'deep')
    init(join(root, 'group', 'web'))
    init(join(root, 'group', 'mobile'))
    expect((await discoverRepos(root, keyOf)).shape).toBe('single')
  })

  it('counts a symlinked alias of a checkout once', async () => {
    const root = join(base, 'alias')
    init(join(root, 'web'))
    init(join(root, 'mobile'))
    symlinkSync(join(root, 'web'), join(root, 'web-link'))
    const found = await discoverRepos(root, keyOf)
    expect(found.repos.map((repo) => repo.name)).toEqual(['mobile', 'web'])
  })

  it('ignores a symlink to a checkout outside the root', async () => {
    const root = join(base, 'outside')
    init(join(root, 'web'))
    init(join(base, 'elsewhere'))
    symlinkSync(join(base, 'elsewhere'), join(root, 'elsewhere'))
    expect((await discoverRepos(root, keyOf)).shape).toBe('single')
  })

  it('ignores a child whose .git does not make it a checkout of its own', async () => {
    const root = join(base, 'fake')
    init(join(root, 'web'))
    mkdirSync(join(root, 'broken', '.git'), { recursive: true })
    expect((await discoverRepos(root, keyOf)).shape).toBe('single')
  })

  it('counts a linked worktree beside its checkout as a second checkout', async () => {
    const root = join(base, 'worktrees')
    const web = join(root, 'web')
    init(web)
    execFileSync('git', ['commit', '--allow-empty', '-m', 'first'], {
      cwd: web,
      env: {
        ...env,
        GIT_AUTHOR_NAME: 'Fixture',
        GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
        GIT_COMMITTER_NAME: 'Fixture',
        GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    execFileSync('git', ['worktree', 'add', '-b', 'x', join(root, 'web--x')], {
      cwd: web,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const found = await discoverRepos(root, keyOf)
    expect(found.shape).toBe('multi')
    expect(found.repos.map((repo) => repo.name)).toEqual(['web', 'web--x'])
    expect(found.repos.map((repo) => repo.worktreeOf)).toEqual([null, web])
  })

  it('lists a single checkout’s worktrees under its root, after it, and nothing outside', async () => {
    const root = join(base, 'single')
    init(root)
    commit(root)
    worktree(root, join(root, '.claude', 'worktrees', 'feature'), 'feature')
    worktree(root, join(base, 'outside-tree'), 'outside')
    const found = await discoverRepos(root, keyOf)
    expect(found.shape).toBe('single')
    expect(found.repos.map((repo) => [repo.name, repo.worktreeOf])).toEqual([
      ['single', null],
      ['feature', root],
    ])
  })

  it('drops a worktree git reports as prunable', async () => {
    const root = join(base, 'pruned')
    init(root)
    commit(root)
    const gone = join(root, 'gone')
    worktree(root, gone, 'gone')
    rmSync(gone, { recursive: true, force: true })
    const found = await discoverRepos(root, keyOf)
    expect(found.repos.map((repo) => repo.name)).toEqual(['pruned'])
  })
})
