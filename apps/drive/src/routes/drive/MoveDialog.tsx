import { useTranslation } from 'react-i18next'
import { useEffect, useMemo, useState } from 'react'
import { ArrowRight, Folder, FolderOpen, X } from 'lucide-react'
import type { DriveFolder } from '@/types/drive'
import { Button, Card } from '@/components/ui'
import { useAllDriveFolders } from '@/queries/driveQueries/driveQueries'

const buildPaths = (folders: DriveFolder[]): Map<string, string> => {
  const byId = new Map(folders.map((f) => [f.id, f]))
  const resolved = new Map<string, string>()
  const resolve = (id: string): string => {
    const cached = resolved.get(id)
    if (cached !== undefined) return cached
    const f = byId.get(id)
    if (!f) return ''
    const parent = f.parentId ? resolve(f.parentId) : ''
    const path = `${parent}/${f.name}`
    resolved.set(id, path)
    return path
  }
  for (const f of folders) resolve(f.id)
  return resolved
}

const collectDescendants = (folders: DriveFolder[], rootId: string): Set<string> => {
  const childrenByParent = new Map<string, string[]>()
  for (const f of folders) {
    const pid = f.parentId ?? ''
    if (!pid) continue
    const arr = childrenByParent.get(pid) ?? []
    arr.push(f.id)
    childrenByParent.set(pid, arr)
  }
  const out = new Set<string>([rootId])
  const queue = [rootId]
  while (queue.length > 0) {
    const next = queue.shift()
    if (next === undefined) break
    const kids = childrenByParent.get(next) ?? []
    for (const k of kids) {
      if (!out.has(k)) {
        out.add(k)
        queue.push(k)
      }
    }
  }
  return out
}

export interface MoveSource {
  kind: 'folder' | 'file'
  id: string
  name: string
}

export interface MoveDialogProps {
  sources: MoveSource[]
  currentParentId: string | null
  busy?: boolean
  onCancel: () => void
  onConfirm: (destinationId: string | null) => void
}

export const MoveDialog = ({
  sources,
  currentParentId,
  busy,
  onCancel,
  onConfirm,
}: MoveDialogProps) => {
  const { t: translate } = useTranslation()
  const foldersQuery = useAllDriveFolders()
  const [selected, setSelected] = useState<string | null>(currentParentId)

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [onCancel])

  const { rows, blockedIds, title } = useMemo(() => {
    const folders = foldersQuery.data ?? []
    const paths = buildPaths(folders)
    const blocked = new Set<string>()
    for (const s of sources) {
      if (s.kind !== 'folder') continue
      for (const id of collectDescendants(folders, s.id)) blocked.add(id)
    }
    const rowsOut = folders
      .map((f) => ({ folder: f, path: paths.get(f.id) ?? `/${f.name}` }))
      .sort((a, b) => a.path.localeCompare(b.path))
    const t =
      sources.length === 1
        ? (sources[0]?.name ?? '')
        : translate('common.itemCount', { count: sources.length })
    return { rows: rowsOut, blockedIds: blocked, title: t }
  }, [foldersQuery.data, sources, translate])

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm p-3">
      <Card padding="none" className="flex max-h-[80vh] w-full max-w-md flex-col overflow-hidden">
        <div className="flex items-center justify-between border-b border-border px-3 py-3">
          <div className="min-w-0">
            <div className="text-xs uppercase tracking-[0.24em] text-primary">
              {translate('common.move')}
            </div>
            <div className="mt-0.5 truncate text-sm text-textPrimary">{title}</div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="rounded p-1.5 text-textSecondary transition-colors hover:bg-surfaceLight hover:text-textPrimary disabled:opacity-40"
            aria-label={translate('common.close')}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto">
          <button
            type="button"
            onClick={() => {
              setSelected(null)
            }}
            disabled={busy}
            className={[
              'flex w-full items-center gap-3 border-b border-border/40 px-3 py-3 text-left transition',
              selected === null
                ? 'bg-primary/10 text-primary'
                : 'hover:bg-surface/50 text-textPrimary',
            ].join(' ')}
          >
            <FolderOpen className="h-4 w-4 shrink-0" />
            <span className="text-sm">{translate('move.driveRoot')}</span>
          </button>

          {foldersQuery.isLoading && (
            <div className="px-3 py-3 text-center text-sm text-textMuted">
              {translate('move.loadingFolders')}
            </div>
          )}

          {rows.length === 0 && !foldersQuery.isLoading && (
            <div className="px-3 py-3 text-center text-xs text-textMuted">
              {translate('move.noSubfoldersMoveToRootOrCreateOneFirst')}
            </div>
          )}

          {rows.map(({ folder, path }) => {
            const blocked = blockedIds.has(folder.id)
            const isSelected = selected === folder.id
            return (
              <button
                key={folder.id}
                type="button"
                onClick={() => {
                  if (!blocked) setSelected(folder.id)
                }}
                disabled={(busy ?? false) || blocked}
                className={[
                  'flex w-full items-center gap-3 border-b border-border/40 px-3 py-2.5 text-left transition',
                  blocked
                    ? 'cursor-not-allowed opacity-40'
                    : isSelected
                      ? 'bg-primary/10 text-primary'
                      : 'hover:bg-surface/50 text-textPrimary',
                ].join(' ')}
              >
                <Folder className="h-4 w-4 shrink-0 text-accent" />
                <span className="flex-1 truncate text-sm">{path}</span>
                {blocked && (
                  <span className="text-[10px] uppercase tracking-wider text-textMuted">
                    {translate('move.selfDescendant')}
                  </span>
                )}
              </button>
            )
          })}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-border px-3 py-3">
          <Button type="button" variant="secondary" onClick={onCancel} disabled={busy}>
            {translate('common.cancel')}
          </Button>
          <Button
            type="button"
            onClick={() => {
              onConfirm(selected)
            }}
            disabled={(busy ?? false) || selected === currentParentId}
          >
            {translate('common.move')}
            <ArrowRight className="ml-1 h-4 w-4" />
          </Button>
        </div>
      </Card>
    </div>
  )
}
