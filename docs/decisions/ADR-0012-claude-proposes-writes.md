# ADR-0012: Claude proposes writes itself — a read gate, then a write gate

## Status

Accepted (2026-12-09). Extends ADR-0011; changes none of its guarantees.

## Context

ADR-0011 made writes safe by making them inert data: a `repository_write`
request carries `{ path, content }`, the host reviews the exact bytes, and the
host's own process writes only after approval. Claude holds no write tool. But a
person had to type the proposal — usually copying from Claude's answer — so the
step where Claude is most useful (reading the code and drafting the change) was
manual. ADR-0011 named the fix and deferred it: let Claude read the repository
and emit the proposal itself through a `propose_write` tool, "on this same spine
— it adds a second gate for the read phase".

## Decision

1. **A new request mode, `repository_propose`.** It means "read the repository
   and propose file changes". Because it reads, it needs the host's approval
   first, exactly like `repository_read` (the read gate). Once approved it runs
   with the M5 read tools (`Read`, `Glob`) under `RepoAccessPolicy`, with every
   gate from M3/M5 unchanged (`settingSources: []`, `allowedTools: []`, all
   available tools forced onto `settings.permissions.ask` so `canUseTool` always
   runs, absolute-path redaction).

2. **`propose_write` records; it never writes.** Claude gets one extra tool, an
   in-process SDK MCP tool `mcp__clauderooms__propose_write({ path, content })`.
   Its handler checks the path with `RepoWritePolicy.checkWrite` (containment
   via the real parent directory, the shared deny-list, no symlinks, no new
   directories, size) and, if allowed, records the proposal and tells Claude it
   is waiting for the host. Nothing touches the file system. `Write`, `Edit`,
   `MultiEdit`, `NotebookEdit` and `Bash` stay disallowed by name.

3. **Each proposal becomes its own write request (the write gate).** The host
   process sends the proposal over the bridge (`bridge.write_proposal`). The
   engine turns it into an ordinary `repository_write` request, parked
   `awaiting_approval`, linked to its source by `sourceRequestId` and attributed
   to the person who asked. From there it is ADR-0011 unchanged: the host sees
   the exact path and bytes, approves or declines that one file, and only on
   approval does the host's desktop apply it under `RepoWritePolicy`.

4. **The engine accepts a proposal only from where one can come from.** The
   bridge is host-authenticated, and the engine refuses a proposal unless its
   source request is a `repository_propose` request that is running right now,
   in that room. At most 5 proposals per request. A collaborator cannot inject
   one, and no other mode can produce one.

5. **Proposals fit one frame.** Every WebSocket frame is capped at 16 KiB before
   parsing, so the tool refuses content above 12 KiB (JSON-encoded) and tells
   Claude so. Larger changes stay a person-composed proposal, or are split.

## Consequences

- Approval-before-execution stays structural: there is still no code path where
  Claude's tool call changes a file. The worst a misbehaving or prompt-injected
  Claude can do is _propose_; the host sees every byte before it lands.
- Two approvals for one change: "may Claude read and draft?" then "may this
  file be written?" per file. That is the point — reading and writing are
  different risks — and a declined read means no proposals at all.
- Repository content can steer what Claude proposes (prompt injection through a
  file it reads). The host-side review of exact bytes is the defence; the
  approval strip says plainly that Claude drafted the change.
- New surface is small and testable: the proposal gate is SDK-free in
  `tool-gate.ts`; the engine rule is a domain method with tests; the fake
  adapter emits a deterministic proposal so the browser E2E covers the whole
  flow without a model.

## Alternatives considered

- **Give Claude `Write`/`Edit` behind `canUseTool`.** Rejected in ADR-0011 for
  the same reason: the file changes the moment the tool runs.
- **Let Claude put proposals in its answer text and parse them out.** No
  structured validation, easy to spoof from the content Claude read, and the
  path policy would run only at apply time. A tool call gives a typed input we
  check before it ever leaves the host.
- **One approval for read + all resulting writes.** Fewer clicks, but the host
  would approve writes it has not seen. Rejected.
