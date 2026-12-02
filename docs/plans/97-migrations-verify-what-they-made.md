# Migrations verify what they made, so a skipped one is run

## Status

| Unit                                       | Result                                                                                                |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `migrate()` checks each recorded footprint | Implemented after review; repair tests fail without the check, guard tests fail under the unsafe rule |

Decided with the user on 2026-12-02: its own branch `fix/migration-adoption` off
`main`; the check runs on every startup; event-store tests and `pnpm check` are
authorised.

## Current / Issue

Plan 94 made the ledger name-based, and deliberately did not repair what a
database skipped before it had a ledger: the baseline records every migration
numbered at or below `user_version` as applied. On 2026-12-02 the
`desktop-dev` database met the ledger at `user_version` 26, set on 2026-11-20 by
another branch whose 23–26 were different migrations. `main`'s 26,
`a-name-you-typed-stays`, was recorded without running, `title_pinned` never
existed, and the dev engine crashed on every start with
`no such column: title_pinned` — the same failure plan 94 was written for.

```mermaid
flowchart LR
  A[DB at user_version 26, no ledger] --> B[Baseline: every migration ≤ 26 recorded]
  B --> S[main's 26 recorded, never ran]
  S --> F[no such column → engine never starts → empty app]
```

A ledger written that way stays wrong forever: nothing reads it against the
schema again.

## Proposed

- **Each migration has a footprint**: the tables, columns and indexes it made
  (`made`), and which of those still exist once every later migration has run
  (`kept`). It is learned by replaying `MIGRATIONS` once on an in-memory
  database and diffing the schema after each one, so nobody maintains it by hand.
- **A recorded migration is rebuilt only when that is exactly a reconstruction**:
  its SQL only creates (`CREATE TABLE`, `CREATE INDEX`, `CREATE VIRTUAL TABLE`,
  `ALTER TABLE … ADD COLUMN`), everything it made survives to the end, and _all_
  of it is missing. Then it runs in the existing savepoint, after the snapshot,
  and is reported in `MigrationResult.repaired`.
- **The classifier reads SQL the way SQLite does.** Quotes, `--` and `/* */` are
  honoured while splitting statements, an unterminated quote or comment fails
  closed, and `CREATE TABLE … AS SELECT` is refused — so a literal such as
  `DEFAULT '--'` cannot hide a `DELETE` behind it (Codex's second review).
- **The whole batch is rehearsed first, in order, inside a savepoint that is
  always rolled back** — the unrecorded migrations this startup will run and the
  repair candidates together, so a repair whose prerequisite runs earlier in the
  same startup is rehearsed after it. A repair counts only if, right after its
  step, everything it makes exists: `CREATE TABLE IF NOT EXISTS` against a view
  of that name succeeds and makes nothing, and is refused. A refused repair joins
  `unrepaired` before any snapshot, so nothing fails after a backup and nothing
  retries on the next open (Codex's third review).
- **Anything else that is missing is reported, never touched**:
  `MigrationResult.unrepaired`. No snapshot, no retry, the same answer on every
  open. The runtime keeps only the store from `EventStore.open` and logs no
  migration result today, so nothing new is logged.
- The check runs on every startup, so a ledger written wrongly before this
  change is corrected too.

### Deliberately not doing

- **Replaying a migration that drops, renames, deletes, updates or inserts.**
  Codex's review found that re-running `project-as-domain` (`DROP TABLE
projects` first) for a missing index would delete every project. Such a
  migration is only ever reported.
- **Repairing part of a migration.** One whose objects partly exist is reported,
  not split into statements.
- **Migrations that change only data** have an empty footprint and stay trusted.
- **Objects another branch added are ignored.** Only what `MIGRATIONS` makes is
  checked.
- **No change to how migrations are written.**

## Final Flow

```mermaid
flowchart TD
  O[EventStore.open] --> L{ledger exists?}
  L -- No --> BL[Baseline: known migrations ≤ user_version]
  L -- Yes --> R[Read recorded names]
  BL --> V[Footprints from an in-memory replay, once per process]
  R --> V
  V --> M{recorded, something it kept is missing?}
  M -- No --> K[Stays recorded]
  M -- Yes --> C{only creates, all of it missing, all of it kept?}
  C -- Yes --> P[Pending: snapshot, savepoint, repaired]
  C -- No --> U[unrepaired: reported, untouched]
```
