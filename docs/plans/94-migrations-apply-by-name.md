# Migrations apply by name, so branches cannot skip each other's

## Status

| Unit                                    | Result                                                                    |
| --------------------------------------- | ------------------------------------------------------------------------- |
| `migrate()` — ledger, baseline, by name | Implemented; four tests in `store.test.ts`, each shown to fail without it |

## Current / Issue

`migrate()` runs every migration whose `version` is above `PRAGMA user_version`.
One database on this Mac is opened by builds from several branches, and each
branch numbers its next migration from what it believes is last. Whichever
build runs second skips its own migration and then fails on the missing column.

On 2026-11-22 the database was at 25 — `chorus-git-box-card`'s own v23
(`review-remembers-the-comments-seen`) plus two more from elsewhere — when a
build with a new v23 (`a-name-you-typed-stays`) started. The v23 was skipped,
the engine failed with `no such column: title_pinned`, and the app came up with
no projects and no chats.

```mermaid
flowchart LR
  A[DB at user_version 25] --> B{migration.version > 25?}
  B -- "v23: no" --> S[Skipped]
  S --> F[no such column → engine never starts → empty app]
```

## Proposed

- **A ledger table, `schema_migrations (name, version, applied_at)`**, created by
  the runner itself. A migration runs when its **name** is not in the ledger.
  The number only orders the list.
- **Baseline on first sight.** A database without the ledger records every known
  migration numbered at or below its `user_version` as applied — the same
  assumption the runner always made — and from then on it is tracked by name.
- **A migration the ledger does not know, whose objects already exist, counts as
  applied.** Each pending migration runs inside a savepoint; if it fails with
  `duplicate column name` or `… already exists`, the savepoint is rolled back
  and the migration is recorded. Any other failure still aborts startup. This
  is what lets `chorus-git-box-card`'s v23, already applied to this database
  before the ledger existed, merge without bricking it.
- **`user_version` keeps moving**, as the highest version applied, so builds
  without the ledger still read a sensible number.

### Deliberately not doing

- **No repair of what was skipped before the ledger.** Nothing records which
  migrations a database missed by number; the baseline trusts `user_version`.
- **No change to how migrations are written.** Still SQL strings, still appended
  to `MIGRATIONS`, names still unique.
- **A partly overlapping migration is not split.** One whose first statement
  already exists and whose second does not is rolled back whole and recorded,
  so its second statement never runs. Pre-ledger history only.

## Code Changes

### `packages/event-store/src/migrations.ts`

```ts
const pending = MIGRATIONS.filter((m) => !recorded.has(m.name))
...
for (const m of pending) {
  db.exec('SAVEPOINT migration')
  try {
    db.exec(m.up)
    db.exec('RELEASE migration')
    applied.push(m.name)
  } catch (error) {
    db.exec('ROLLBACK TO migration')
    db.exec('RELEASE migration')
    if (!(error instanceof Error) || !ALREADY_PRESENT.test(error.message)) throw error
    present.push(m.name)
  }
  record(m)
}
```

`MigrationResult` gains `alreadyPresent`, the migrations recorded without
running.

## Final Flow

```mermaid
flowchart TD
  O[EventStore.open] --> L{ledger exists?}
  L -- No --> BL[Baseline: known migrations ≤ user_version]
  L -- Yes --> R[Read recorded names]
  BL --> P[Pending = names not recorded]
  R --> P
  P --> E[Each in a savepoint]
  E --> OK{ran?}
  OK -- Yes --> REC[Record]
  OK -- "duplicate / already exists" --> REC
  OK -- other error --> X[Abort startup]
  REC --> V[user_version = highest applied]
```
