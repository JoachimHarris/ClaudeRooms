# Build plan

Small, demonstrable milestones. Each is done only when its acceptance
criteria pass (tests + lint + typecheck + build green). Reoriented
desktop-first on 2026-07-15 (ADR-0007).

## Milestone 0 — Repository foundation ✅

pnpm workspace, strict TypeScript, ESLint + Prettier, Vitest, GitHub Actions
CI, open-source files, initial docs, CLAUDE.md.

## Milestone 1 — Collaboration engine with fake Claude ✅

Rooms, hashed expiring invitations, presence, real-time chat, explicit
Ask-Claude with streamed fake response, decisions, room lifecycle, SQLite,
reconnect catch-up, rate/size limits, security test suite, full-stack E2E
flow test.

## Milestone 2 — Desktop host app ✅

The host experience moves into ClaudeRooms.app (Electron; ADR-0007):
native repository picker (name + branch only — the absolute path never
leaves the app process), room creation from the app, browser demoted to
guest-join only. Protocol validates repository metadata against path
smuggling.
**Accepted when:** `pnpm dev` opens the app; the host creates a room with
repo metadata without touching a browser or terminal command; the guest
flow still works in a plain browser; the server never sees an absolute
path; all checks green.

## Milestone 3 — Real Claude in the app ✅

Claude runs for real, on the host machine, via the Claude Agent SDK inside
the desktop app's main process — the only place that holds the repository
path and the host's Claude Code credentials. The engine delegates each
explicit request over a host **bridge** (`/bridge`, host-token only) and
streams the answer into the room; with no bridge connected it falls back to
the fake adapter, which keeps tests and browser-only usage working with no
paid API calls. Also: dark/light theming (system-following with an override).

Mode is `discussion_only`: Claude reasons and answers, but nothing from the
repository reaches it. That took four gates — see
`apps/desktop/src/claude-runner.ts`; `allowedTools: []` alone does **not**
remove tools, and omitting `settingSources` leaks `CLAUDE.md` into the
prompt (both found by testing in the app, see the threat model).

**Accepted when:** a room request produces a real streamed Claude answer
(verified in-app); asking Claude to quote a repo file is honestly declined;
ordinary chat never reaches the bridge; credentials and repo path stay on
the host; CI makes no paid calls. All met.

## Milestone 4 — Workspace shell: rooms in a persistent left rail ✅

Rooms stopped being one-shot. A left rail lists your rooms, they survive app
restarts, and you switch between them in one click; `×` forgets a room and
its credentials. No accounts: the app itself remembers `{roomId, token}` in
an encrypted store (ADR-0008) — `safeStorage`, mode 0600, and **no plaintext
fallback**: without OS encryption, rooms simply are not remembered and the
rail says so.

Reopening a remembered room re-attaches the Claude bridge; the repository
path is still never persisted, so Claude works discussion-only until the
host re-picks the folder.

**Accepted when:** a room created in the app is still in the rail after a
full restart, opens with its history, and its bridge reconnects; the store
on disk contains no readable tokens; guests are unaffected. All verified in
the app.

## Milestone 5 — Repository-aware Claude ✅

`repository_read` mode: host-approved, scoped file access (the gates in
Milestone 3 are lifted per request, never globally), shared summaries of what
Claude looked at, redaction of `.env*`/keys/hidden files, audit events, and
the hybrid timeline's collapsible work cards for Claude's steps.

**Step 1 ✅ — the access policy.** `apps/desktop/src/repo-access.ts` decides
what may be read: real-path resolution before containment (so symlinked files
_and_ directories cannot escape), a credential deny-list checked on both the
requested and the resolved name, and a size cap. It reads nothing itself, so
it is fully unit-testable — 18 tests, and the symlink protection is
mutation-checked (removing `realpathSync` fails exactly the four escape
tests). This also gives `apps/desktop` its first test suite.

**Step 2a ✅ — the approval flow.** `repository_read` exists end to end, but
only ever _asks_: the engine parks it as `awaiting_approval` and the
transport runs a request only when the domain layer says `runnable`, never
by inspecting the mode itself. Host-only approve/reject, bound to one
request (re-approving is `INVALID_TRANSITION`), `approved_by`/`approved_at`
audited. The approval strip sits above the composer — never in the chat log
— and quotes the request verbatim. Five security tests, mutation-checked:
ignoring the gate fails exactly those four that guard it. An approved
request currently fails honestly ("approved but not implemented yet")
rather than quietly answering without the repository.

**Step 2b ✅ — the runner reads.** An approved `repository_read` now lifts the
M3 gates _for that one request_: read-only tools (`Read`, `Glob`; `Grep`
deliberately excluded — it returns file contents, so it needs result-level
redaction, a later step), `settingSources: []` and `allowedTools: []` stay,
and `canUseTool` runs every call through `RepoAccessPolicy` before it happens.
The dispatch gate lives in `apps/desktop/src/tool-gate.ts` — SDK-free, so it
is unit-tested on its own (22 tests, mutation-checked; it fails closed, so an
unrecognised tool is denied). Files opened are recorded repo-relative and
broadcast as a durable `claude.repo_access` audit event the whole room sees. A
room restored without a repo path (ADR-0008) fails with
`REPOSITORY_NOT_CONNECTED` rather than answering as if it had looked.

_Found in testing:_ with cwd = repo root, Claude's own answer text echoed the
host's **absolute** path (`…/ClaudeRooms/package.json`) into the room —
breaking the ADR-0007 promise that the absolute path never leaves the Electron
main process. Fixed with `redactRepoRoots`: the runner strips both the
realpath'd root and the picked path out of every delta and the final answer
inside the host process before any text reaches the engine (hard guard on the
durable answer, unit + mutation tested), with the system prompt asking for
repo-relative paths as defence in depth.

_Found in live verification (more serious):_ the whole `canUseTool` gate was
never being called. With `allowedTools: []` the SDK still auto-approves
read-only tools in the default permission mode, so `RepoAccessPolicy` never
ran and a "read `.env`" would have leaked the secret — the unit tests passed
because they test `checkToolCall` directly, never the SDK's decision to call
it. Fixed by forcing every available tool onto the permission `ask` list
(`settings.permissions.ask = REPOSITORY_READ_TOOLS`). Verified against live
Claude: `canUseTool` now fires, and a real `.env` read is denied with its
contents withheld. This is the same lesson as M3 — the SDK's tool/permission
options do not mean what their names suggest, so each gate must be proven by
watching real behaviour, not by trusting the option.

**Step 2c ✅ — the work card.** The repo-access audit is no longer a flat
system line: `claude.repo_access` renders as a collapsible work card in the
timeline (`<details>`/`<summary>`, collapsed by default), summarising "Claude
read N files from the repository" and expanding to the repo-relative list.
Native disclosure, keyboard-accessible, paths rendered as text nodes only (no
raw HTML — hard rule 5). This is the first, minimal version of the hybrid
timeline's work cards; richer steps (per-tool timing, longer reads) can hang
off the same card shape later.

With that, Milestone 5's vertical slice is complete: a collaborator can ask
Claude to read the repository, the host approves once, Claude reads only what
`RepoAccessPolicy` allows, and the whole room sees both the answer and a
collapsible record of exactly which files were opened — with no absolute host
path ever leaving the desktop process.

## Milestone 6 — Packaged app + remote guests

The architecture is decided in **ADR-0009**: the engine is one component,
deployed either _embedded_ (in the packaged app's main process, loopback) or
_hosted_ (cloud, for remote guests); the desktop app is a host bridge + local
Claude runner in both cases and never accepts inbound connections.

**Step 1 ✅ — the serving contract.** The packaged app loads its UI from the
engine, not a Vite server. `buildServer({ staticDir })` serves the built web
client with an SPA fallback that never masks the API (`/api/*` still returns a
JSON 404). Locked as a regression test (`static-serving.test.ts`, 4 tests) so
the contract the packaged runtime depends on cannot silently break — proven
under system Node against a temp `staticDir`, and end-to-end against the real
`apps/web` build (index, assets, SPA route all 200).

**Step 2 ✅ — the package.** The `app.isPackaged` bail is gone. The packaged
runtime starts the embedded engine in the main process (`engine.ts`) bound to
`127.0.0.1:0`, reads the port, serves `staticDir` = the bundled web build
(`dist/web`), and loads the window from that loopback origin (pushed into
`allowedOrigins` after listen, so the same-origin WS is accepted). The
workspace packages are esbuild-bundled into `dist/main.mjs` and moved to
devDependencies; only the runtime externals (better-sqlite3, fastify, the
Agent SDK, ws) are collected from node_modules. `electron-builder --dir`
(macOS arm64) rebuilds `better-sqlite3` for Electron's ABI and assembles
`ClaudeRooms.app`. **Verified:** launched with all dev servers killed, the app
starts its embedded engine, loads the UI from the loopback origin, and creates
a room (SQLite write succeeds under Electron's ABI) — index/SPA/assets all 200.

_Known rough edge:_ `@electron/rebuild` rebuilds the **workspace** copy of
`better-sqlite3` for Electron (NODE_MODULE_VERSION 130), which then fails under
system Node (115) — so `pnpm run package` breaks dev/tests until
`pnpm rebuild -r better-sqlite3` restores the Node build. A later slice should
package from an isolated install so the two never collide. Signing +
notarization + a `.dmg` also remain (needs a Developer ID certificate).

**Step 3 (in progress) — remote guests.** ADR-0010 settles the security-critical
part: the host must reach a hosted room **without executing the engine's code
with local privileges** (the host window holds `window.clauderooms`, which can
return any remembered room's tokens). Decision: the host window only ever loads
local trusted UI; the desktop main **proxies** the room to the hosted engine,
and the bridge dials it outbound — the engine sees room data, never the repo,
credentials, or host-window code.

_Hosted engine (done + verified):_ the same `apps/server` now takes a
configurable bind (`CLAUDEROOMS_HOST`, loopback by default), an optional
`CLAUDEROOMS_STATIC_DIR`, and a public origin allow-list. Run standalone it
serves the web client and hosts rooms with invitations — exactly what a remote
guest connects to (`docs/deploy/hosted-engine.md`, `config.test.ts`).

_Host-side proxy (done + verified):_ `CLAUDEROOMS_ENGINE_URL` puts the desktop
in hosted mode. `hosted-proxy.ts` serves the bundled web client from a loopback
origin (the host window never loads the hosted engine's code) and forwards
`/api` + `/ws` to the hosted engine — dialing the WebSocket with the **hosted**
Origin so the engine's allow-list stays tight. The bridge dials the hosted
engine directly. Verified against a real hosted engine whose allow-list
contains only its own origin: static comes from the proxy, a room is created
through it, and the WS authenticates end-to-end — which only works because the
proxy sets the hosted Origin (`hosted-proxy.test.ts`, 3 tests).

_Remaining (the physical half of the acceptance):_ a real TLS-fronted
deployment on a public host and a guest join over an actual network — the
mechanism is proven locally; this needs infrastructure, not code. **Accepted
when:** a downloaded app hosts a room a remote guest can join from another
network.

## Milestone 7 — Safe write actions (in progress)

One narrowly scoped write action behind explicit per-action host approval, with
a full audit trail. **ADR-0011** settles the model: Claude _proposes_
`{ path, content }` with read-only tools and never writes; the host process
executes the write, once, only on approval. Approval-before-execution is
structural — there is no write tool in Claude's hands.

**Step 1 ✅ — the write policy + executor.** `RepoWritePolicy` (write-access.ts)
decides where an approved write may land: containment checked on the REAL
_parent_ directory (so a `../` escape or a symlinked directory is rejected even
for a file that does not exist yet), the credential/denied-dir deny-list shared
verbatim with the read policy, no writing through a symlink, no directory
creation, a 1 MiB ceiling. `applyWrite` re-checks immediately before touching
disk. SDK-free and fully unit-tested — 12 tests, mutation-checked (removing the
containment check fails exactly the two escape tests). This is the dangerous
core, proven in isolation before any flow can call it (the order repo-access
followed in M5).

**Step 2 ✅ — the ActionProposal flow.** A `repository_write` request _carries_
the concrete proposal `{ path, content }` and is parked `awaiting_approval` on
the M5 spine. The host sees the exact path and the exact bytes (in the approval
strip, never a paraphrase) and approves or rejects one request. Only on the
engine-confirmed `claude.approved` does the host's own desktop apply the write —
via the `applyWrite` IPC, re-checked against `RepoWritePolicy` — and report the
outcome with `claude.write_result`; the engine records it as `claude.write_applied`
(a system line) or a failure, and only ever for an _approved write_
(`recordWriteApplied` refuses a rejected, unknown, or non-write request).
Neither Claude nor the engine has a write tool, so approval-before-execution is
structural. Guests (plain browsers) have no `applyWrite` bridge, so only the
host machine can write. **Accepted — verified** by `write-flow.test.ts` (6
domain tests): parked writes don't apply; only the host approves; a rejected
write never applies; an applied write can't be re-applied; a non-write request
can't be marked applied; a refused write is reported failed, not silently
succeeded.

**Step 3 ✅ — Claude proposes writes itself (ADR-0012).** A new mode,
`repository_propose` ("Ask Claude — propose a change"), is parked for the host
like a read. Once allowed, Claude runs with the M5 read gates unchanged plus one
in-process MCP tool, `propose_write`, whose handler only _records_: the path is
ruled on by `RepoWritePolicy` up front (`checkProposal`, SDK-free in
`tool-gate.ts`), content is redacted of the host's path and capped at 12 KiB so
it fits one bridge frame, at most 5 per request. Each recorded proposal crosses
the bridge (`bridge.write_proposal`) and the engine parks it as its own
`repository_write` request linked by `sourceRequestId` — accepted only while that
propose request is running, so a collaborator or another mode cannot inject one.
From there it is step 2 unchanged. The approval strip names Claude as the author
of a drafted file. Verified: domain + bridge tests (`propose-flow.test.ts`, 7;
mutation-checked), gate tests (`propose-gate.test.ts`, 11), browser E2E (read
approval → drafted file approval → `applyWrite` once; declined read drafts
nothing), and a live Agent SDK run against a temp repo: Claude recorded the asked
proposal, had no Edit/Write tool, its `.env` proposal was refused by the gate
(so `canUseTool` does fire for the MCP tool), and no file changed.

## Milestone 8 — Claude Desktop/Code integration (additive, in progress)

A ClaudeRooms MCP server so the host's Claude Desktop or Claude Code can
talk to rooms (post updates, read decisions), plus the optional terminal
"pro mode" (session mirror via Claude Code hooks). Decisions exported to
`.clauderooms/DECISIONS.md` for automatic context in future sessions.

**Step 1 ✅ — decisions as a context file.** The most Claude-Code-native
integration: a room's decisions are exported to `<repo>/.clauderooms/DECISIONS.md`
(the `.clauderooms/` convention, alongside `.claude/`). Claude Code loads
`CLAUDE.md` by itself but not other files, so the project's `CLAUDE.md` needs
one import line, `@.clauderooms/DECISIONS.md`; the app never edits a user's
`CLAUDE.md` on its own.
`renderDecisionsMarkdown` is pure (decisions in, deterministic markdown out,
sorted by creation time so an unchanged set re-exports byte-identical — no
spurious diffs); `exportDecisions` writes only the one fixed path under the
repo root. The host's desktop re-exports whenever decisions change (host + a
connected repo only; the payload is display data, host-local, never to the
engine). SDK-free and unit-tested (6 tests). `docs/product/build-plan.md`.

**Step 2 ✅ — the MCP server.** `@clauderooms/mcp` (`apps/mcp`) is a stdio MCP
server the host points Claude Desktop / Claude Code at, configured with a
room's engine URL + session token. It joins the room as an ordinary participant
over the same WebSocket protocol the web client uses — so the engine enforces
the same rules — and exposes three tools: `list_decisions`, `list_messages`,
`post_message`. The room logic lives in a testable `RoomClient` (auth, snapshot

- live events, post); the MCP layer is thin glue over it. Verified against a
  real engine (`room-client.test.ts`, 3 tests): it authenticates with a session
  token, reads a seeded decision + message from the snapshot, posts a message the
  engine broadcasts back, and rejects a bad token instead of hanging. Wiring is
  documented in `apps/mcp/README.md`.

**Step 3 ✅ — terminal pro mode.** A Claude Code hook runner (`hook.ts`)
mirrors a terminal session into a room: Claude Code invokes it on an event with
the event JSON on stdin, and `formatHookEvent` turns the worth-sharing ones —
the human's prompts, session start/end markers — into a room line, dropping
tool spam and Claude's full output. It reuses `RoomClient` to post, and **exits
0 no matter what** so a mirror failure never breaks the terminal session. The
formatter is pure and unit-tested (5 tests); the hook config is in the README.
**Step 4 ✅ — live verification with Claude Code.** A headless `claude -p`
session (Claude Code 2.1.340), run from a directory outside ClaudeRooms and
configured exactly as `apps/mcp/README.md` documents, called `list_decisions`
against a real engine, posted `Claude Code read 1 decision(s): Storage layout`
with `post_message`, and replied with that line; the room received, in order,
the hook's session-start marker, the mirrored prompt, the MCP post and the
session-end marker. `process-roundtrip.test.ts` (3 tests) keeps this covered
without a model: it starts the MCP server and the hook runner as real
processes with the README commands, drives the server with the MCP SDK
client, and checks hook stdout stays empty and failures still exit 0. It
caught a real bug — `pnpm` without `--silent` prints its run header onto
stdout, which breaks MCP's JSON-RPC and would be injected into Claude's
context by a `UserPromptSubmit` hook — and that hooks run from the user's
project, so the command needs `--dir`. Both are fixed in the README.

_Remaining M8 (host machine only):_ Claude Desktop's own `mcpServers` config,
and confirming in a fresh session that the `CLAUDE.md` import puts the
decisions into context. Neither can be checked from a cloud container: a
nested Claude Code there loads no `CLAUDE.md` at all, even a plain one.

## Browser-level E2E ✅

`apps/e2e` drives the real UI in Chromium against the real engine (fake
Claude, in-memory DB) serving the built client, same-origin so the WS Origin
check runs for real. 21 tests across guest entry (guest landing, first-run
intro, incomplete and forged invitations, no access without a session),
collaboration (roles, chat never invokes Claude, explicit Ask Claude streams
to both, room content rendered as text, reload catch-up, two-step end room),
approvals (reads and writes wait for the host, the guest cannot approve, the
exact write bytes are shown, `applyWrite` runs once and only after approval,
declines never apply) and decisions (propose from a message, host-only
resolve, export on change). Mutation-checked: applying writes on
`approval_required` instead of `approved` fails exactly the two write tests.
`pnpm e2e`; its own CI job.

## Invitation regeneration ✅

The host can replace the room's invitation link ("New invitation link",
two-step): `invite.regenerate` revokes every open invitation and issues a new
one in one transaction. The new token goes back to the requesting host socket
alone (`invite.created`); the room gets an `invitation.regenerated` event whose
payload is `.strict()` so it can never carry a token. People already in the
room stay in. The desktop keeps its encrypted room store in step
(`clauderooms:update-invite`, existing rooms only). Tested: host-only, old link
`INVITATION_REVOKED`, new link joins, token absent from every guest frame and
from replayed history (`invite-regenerate.test.ts`), plus an E2E test.
Mutation-checked: dropping the host check or adding the token to the event
each fail a test.

## Decision supersession ✅

Anyone can propose a replacement for an accepted decision ("Propose
replacement", prefilled from it); it changes nothing until the host accepts it.
Accepting marks the old decision `superseded` in the same transaction (refused
if it is no longer accepted), emitting `decision.accepted` then
`decision.superseded`. The panel shows "Replaces:" / "Replaced by:", the
DECISIONS.md export puts replaced decisions under "Superseded (no longer in
force)", and the MCP `list_decisions` tool reports `replacedBy`/`replaces`.
Tested in the domain (host-only, rejection keeps the original, one of two
competing replacements wins, same-room accepted targets only), protocol, MCP
client, export and E2E; mutation-checked.

## Windows/Linux packaging ✅ (Windows: config + CI only)

`electron-builder.yml` gains `linux` (dir + AppImage) and `win` (dir + per-user
NSIS) targets, `publish: null`, and `package:linux` / `package:win` scripts. The
Linux build was verified in a container: the unpacked app and the AppImage
build, and the packaged app under Xvfb starts its embedded engine, serves the
UI and creates a room (better-sqlite3 loads under Electron). Room persistence
on Linux refuses Chromium's `basic_text` backend (hard-coded key) and
`unknown` as well as "unavailable" (`storage-policy.ts`, unit-tested; ADR-0008).
Windows cannot be cross-built from Linux without Wine, so the `Package`
workflow builds both on their own runners; the Windows build is unverified
until that workflow runs. Code signing remains open on all three OSes.

## Deferred / follow-ups

PostgreSQL adapter; code signing (macOS notarization, Windows certificate);
E2E of the packaged Electron app itself.
