import { constants } from 'node:fs'
import { copyFile, lstat, mkdir, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, normalize, sep } from 'node:path'
import { readIncludedFiles } from './git.js'

export interface CopiedFiles {
  readonly listed: number
  readonly copied: number
}

const WORKTREE_INCLUDE = '.worktreeinclude'

function within(root: string, path: string): boolean {
  return path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)
}

function relativeSafe(path: string): boolean {
  if (path === '' || isAbsolute(path)) return false
  const parts = normalize(path).split(/[/\\]/)
  return !parts.includes('..') && !parts.includes('node_modules')
}

async function nearestExisting(path: string): Promise<string> {
  let current = path
  for (;;) {
    if (await exists(current)) return realpath(current)
    const parent = dirname(current)
    if (parent === current) return realpath(current)
    current = parent
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch {
    return false
  }
}

export async function copyIncludedFiles(main: string, worktree: string): Promise<CopiedFiles> {
  const mainRoot = await realpath(main)
  const worktreeRoot = await realpath(worktree)
  if (!(await exists(join(mainRoot, WORKTREE_INCLUDE)))) return { listed: 0, copied: 0 }
  const listed = await readIncludedFiles({ cwd: mainRoot })
  if (listed === null) throw new Error(`git could not list the files ${WORKTREE_INCLUDE} names`)
  let copied = 0
  for (const path of listed) {
    if (!relativeSafe(path)) continue
    const source = join(mainRoot, path)
    let stats
    try {
      stats = await lstat(source)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw error
    }
    if (!stats.isFile()) continue
    if (!within(mainRoot, await realpath(dirname(source)))) continue
    const target = join(worktreeRoot, path)
    if (!within(worktreeRoot, await nearestExisting(dirname(target)))) continue
    await mkdir(dirname(target), { recursive: true })
    if (!within(worktreeRoot, await realpath(dirname(target)))) continue
    try {
      await copyFile(source, target, constants.COPYFILE_EXCL)
      copied += 1
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  return { listed: listed.length, copied }
}
