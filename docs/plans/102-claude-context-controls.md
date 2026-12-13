# Compact and recover Claude in the same conversation

## Status

| Unit | Result |
| --- | --- |
| User experience | Approved for local implementation on 2026-12-13 |
| Design | Independent review complete. Recovery and command-handling corrections incorporated. |
| Compact now placement | Beside the current conversation's Claude context percentage, following the approved proposal. |
| Adapter, supervisor and engine | Implemented and source-reviewed. The command returns its own outcome and context reading. Recovery waits for a new user message. |
| Renderer | Implemented and source-reviewed. The composer shows Claude's reading and the project tile reflects the highest reading. Recover appears on the live overflow notice. |
| Runtime verification | Tests, typecheck, build and live app checks pending separate authorization. |

## Current / Issue

Claude's context can overflow during a tool turn. In the reported incident automatic compaction left 1.37 million tokens and Claude rejected subsequent messages. Closing the individual conversation and reopening it from history let a fresh agent read the saved instructions and continue in the same conversation.

The existing context meter reports usage. Selecting a slash command in the composer goes through normal message delivery, which can prepend Chorus instructions. Claude interprets a built-in slash command when it starts the input. The Claude adapter already records successful compaction through its `PostCompact` hook.

The bottom strip on the TPA project tile and the adjacent context percentage both use the highest reported context usage across the project's conversations and agents (`QuickRail.tsx`, `useProjectWeight`). In the screenshot these read 100%. The adjacent 97% is the automatic compaction threshold and 4.2M is cumulative token usage.

## Proposed

**Recover Claude** appears on the current actionable overflow notice in the live conversation. **Compact now** sits beside a small context meter for that conversation's Claude and works whenever Claude is idle and available. The tile in the project rail updates from the same measured reading.

```mermaid
flowchart TD
    Session[Current conversation's Claude] --> Compact[Compact now]
    Compact --> Native[Send the native /compact command to idle Claude]
    Native --> Event[Report the provider's outcome]
    Event --> Reading[Refresh session usage and project tile]
    Overflow[Claude reports prompt overflow] --> Recover[Recover Claude]
    Recover --> Fresh[Start Claude with fresh context in this conversation]
    Fresh --> Next[Deliver bounded transcript context with the next user message]
```

## Code Changes

1. **Recognize overflow.** In the Claude adapter, recognize a result with `terminal_reason === 'prompt_too_long'`. Also recognize the observed top-level synthetic Claude assistant error with `error === 'invalid_request'`, model `<synthetic>` and exact text `Prompt is too long`. The incident produced an ordinary-looking completed turn. Emit one coded `contextOverflow` notice for the affected turn, even if both signals arrive. Keep it recoverable. A quoted error, a subagent's error, an old notice, or an unrelated failure cannot offer recovery.
2. **Dispatch and finish compaction.** Use Claude's streaming input queue with string content `/compact`, the current session id and a null parent tool id. Bypass chat delivery, catch-up prefixes and replay queues. Pair one turn start with one completion. Correlate the manual `PostCompact` hook or SDK compaction signal with this command. Report actual success, a provider-reported failure, or a no-op/unknown outcome. A successful generic result alone does not establish compaction. A command failure must leave normal sends usable. Preserve automatic compaction reporting.
3. **Refresh the red bar.** Reuse the adapter's existing end-of-result `getContextUsage()` and `context.usage` push when they supply a post-compaction measurement. Refresh after confirmed completion if the normal result path does not supply one. Reject stale readings from an earlier request or retired session. Expose an unavailable measurement as such. The project tile recomputes its existing maximum as soon as fresh usage arrives.
4. **Replace Claude once.** In `SupervisedSession`, reserve the manual action synchronously before any await and retire the old session before closing it. Ignore its late events **and** its end-of-stream crash path. Reuse the existing fresh-start callback and saved preferences. Separate manual recovery from automatic missing-session recovery. Manual recovery requires an empty input queue and never replays prior work. Keep bounded catch-up for the next deliberate user send. An in-flight send or queued handoff cannot slip through the replacement or consume that catch-up. `send()` currently awaits `restarting`, so closing the old inbox alone cannot enforce this.
5. **Bind controls to live state.** The engine checks the active conversation, Claude participant and current session or overflow occurrence again on click. Disable or refuse duplicate, stale, read-only, closing, busy, in-flight delivery and pending-decision actions, with a visible reason. A successful recovery or subsequent successful ordinary turn invalidates its old overflow action. Historical rows remain readable. Route through the typed IPC, shared API, engine handlers and extension parity map. Coded notices need protocol, stored-event schema and translated renderer support.

Claude implements the controls. Codex maintains this plan, reviews the integrated source, and has corrected the supervisor's delivery cutoff and overflow lifetime.

### First implementation review

- **First delivery after recovery.** Both the user-send and handoff paths currently call `service.deliver`, and `sendNow` uses the saved catch-up for either. Keep manual recovery waiting for a deliberate user message addressed to this Claude. Refuse handoffs during that wait, including an earlier handoff delivered late. Keep the catch-up until the user send is accepted. Ordinary automatic recovery keeps its existing delivery semantics.
- **Concurrent compaction.** `compactPending` rejects another click, but `send` still accepts messages and handoffs during the command. Isolate the command from those deliveries. On a crash or interruption, settle the command and balance its turn once. A no-op or failed compact with SDK result subtype `success` currently clears the overflow flag. Preserve the recovery action when the context problem remains unresolved.
- **Action identity and result.** The recovery IPC carries only the conversation and agent. A delayed click on an old notice can replace a later overflowing Claude in the same room. Bind the request to the live overflow occurrence and reject a mismatch in the engine. A close or failed startup currently returns `accepted` after `startFresh` returns early or catches an error. Give the caller an accurate terminal outcome.
- **Adapter outcomes and usage.** A manual boundary or successful status without the hook currently records no success row. Make provider-confirmed success visible once, including when the hook also arrives. Handle `is_error` on command results and report measurement failures after a late manual hook. A string-content SDK user frame must pass through input mapping safely. Restrict the new overflow and error behavior to Claude because DeepSeek uses the same adapter.
- **Renderer.** Wire Recover to the live overflow occurrence, with visible progress and refusals. Retire the old session's meter reading on replacement and identify unavailable usage. A fresh reading must update the tile without another user action.

### Integrated review

- Recovery now records the latest event sequence when the replacement is ready. Delivery checks the sequence of the original message, so a pre-recovery user message that waited for another participant cannot start fresh Claude.
- A confirmed manual compaction can still leave Claude over its limit. Keep Recover available until an ordinary turn succeeds or the session is replaced.
- Use the engine's current actionable overflow for rendering on mount and live updates. An old transcript row cannot establish eligibility. Reading the whole conversation to validate a recovery click is unnecessary when the current occurrence is already known.
- The compact control needs a current-session percentage, immediate progress and an honest unavailable or last-known state when the new measurement fails. The project tile keeps its existing maximum across agents.
- The final source review found that a delayed usage push from an earlier turn could be mistaken for the result of a click. The command now returns its own result with the freshly measured percentage, while the same measurement updates the project rail. A failed, interrupted, or unconfirmed command settles the control. A missing post-compaction reading keeps the last known value marked in the composer and on a project tile whose highest reading is stale.

## Acceptance and final flow

| Scenario | Required result |
| --- | --- |
| Claude has a usable idle session | Compact now invokes native compaction once for that conversation. The transcript shows the actual outcome and failure leaves the UI usable. |
| Compact now with the project tile at 100% | Show progress on click. If Claude falls from 100% to 35% and every other reading is at most 35%, the tile shows 35%, the strip shrinks to 35% of its width, and its red warning clears. This is visible as soon as the new measurement arrives, without a chat message or reload. |
| Another conversation or agent is fuller after compaction | If another reading is 92%, the same 100% → 35% compaction brings the tile to 92% and keeps the strip red. A second reading at 100% keeps the tile at 100%. Claude's own meter shows 35%. |
| Failed compaction or unavailable context reading | Report the outcome. Only a fresh usage measurement can move the bar. |
| Genuine Claude prompt overflow | One actionable notice survives even when the SDK reports a successful result for the same turn. Recover starts exactly one fresh Claude session. The bounded recorded history accompanies the next deliberate user message. |
| Another room, another agent, ordinary discussion, or an old resolved error | None can trigger recovery of the current Claude session. |
| Active turn, pending decision, concurrent send, or duplicate click | The control cannot interrupt work, replay an edit, or start two replacement sessions. Any refusal is visible. |
| Close, start failure, or a late event from the old session | The room remains recoverable or reports the failure. A stale event cannot reattach the old session or mark the new session ready. |
| Existing data and delivery | Preserve the saved transcript, files, normal sends, automatic compaction, agent choices, and existing recovery for a missing provider session. |

Review the integrated diff against these scenarios. Runtime checks remain outstanding for string-content command dispatch, ordering of the hook, status and result, availability of the structured overflow signal, the measured red-bar update, and recovery during competing delivery or close. Live runs require separate authorization.
