import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { copyIncludedFiles } from './worktree-files.js'

let base: string
let main: string
let worktree: string

function write(path: string, text: string): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, text)
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'chorus-worktree-files-')))
  main = join(base, 'web')
  worktree = join(base, 'web--x')
  mkdirSync(main)
  mkdirSync(worktree)
  execFileSync('git', ['init', '-b', 'main', main], { stdio: ['ignore', 'pipe', 'pipe'] })
  write(join(main, '.gitignore'), '.env*\nnotes.log\nnode_modules/\n.worktreeinclude\n')
})

describe('copying the files a worktree needs', () => {
  it('copies only what .worktreeinclude lists and git ignores, never over an existing file', async () => {
    write(join(main, '.worktreeinclude'), '.env*\ntracked.txt\nnode_modules/\n')
    write(join(main, '.env'), 'API=main\n')
    write(join(main, '.env.local'), 'LOCAL=main\n')
    write(join(main, 'tracked.txt'), 'not ignored\n')
    write(join(main, 'notes.log'), 'ignored, not listed\n')
    write(join(main, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1\n')
    symlinkSync(join(main, '.env'), join(main, '.env.link'))
    write(join(worktree, '.env.local'), 'LOCAL=worktree\n')

    const copied = await copyIncludedFiles(main, worktree)

    expect(readFileSync(join(worktree, '.env'), 'utf8')).toBe('API=main\n')
    expect(readFileSync(join(worktree, '.env.local'), 'utf8')).toBe('LOCAL=worktree\n')
    expect(existsSync(join(worktree, 'tracked.txt'))).toBe(false)
    expect(existsSync(join(worktree, 'notes.log'))).toBe(false)
    expect(existsSync(join(worktree, 'node_modules'))).toBe(false)
    expect(existsSync(join(worktree, '.env.link'))).toBe(false)
    expect(copied.copied).toBe(1)
  })

  it('copies nothing without a .worktreeinclude', async () => {
    write(join(main, '.env'), 'API=main\n')
    expect(await copyIncludedFiles(main, worktree)).toEqual({ listed: 0, copied: 0 })
    expect(existsSync(join(worktree, '.env'))).toBe(false)
  })
})
