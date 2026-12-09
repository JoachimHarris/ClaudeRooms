import path from "node:path";
import { LIMITS } from "@clauderooms/shared";
import type { RepoAccessPolicy } from "./repo-access.js";
import type { RepoWritePolicy } from "./write-access.js";

// The tool-dispatch gate for repository_read (Milestone 5). It decides which
// SDK tool calls are allowed and turns each one into a path the access policy
// can rule on. Kept apart from claude-runner.ts — which imports the Agent SDK
// and spawns the CLI — so this security-relevant logic is unit-testable on
// its own, exactly like repo-access.ts.

// Which built-in tools exist at all for an approved request. The SDK's
// `tools` option is the availability gate (`allowedTools` is only
// auto-approval — see the discussion-only gate list in claude-runner.ts).
//
// Grep is deliberately NOT here. `canUseTool` can gate a *call*, not a
// *result*: Grep searches file contents and returns matching lines, so a
// pattern like "API_KEY" could print secrets out of a file we would never let
// Claude open. Read is safe because the path it names is checked first; Glob
// only returns names. Grep needs result-level redaction — a later step.
export const REPOSITORY_READ_TOOLS = ["Read", "Glob"];

// Belt and braces. The SDK warns that "native builds may provide search via
// Bash find/grep instead of the dedicated Grep/Glob tools", so Bash must be
// named explicitly — an omitted tool is not the same as a denied one.
export const REPOSITORY_READ_DISALLOWED = [
  "Bash",
  "BashOutput",
  "KillShell",
  "Grep",
  "Write",
  "Edit",
  "MultiEdit",
  "NotebookEdit",
  "WebFetch",
  "WebSearch",
  "Task",
  "TodoWrite",
];

export type ToolGateDecision =
  { allowed: true; recordedPath?: string } | { allowed: false; reason: string };

/**
 * Strips the host's absolute repository path out of any text Claude produces.
 *
 * The tool-gate records repo-*relative* paths, but Claude's own narration —
 * which we do not control — can echo the absolute path a tool result showed it
 * (the run's cwd is the repo root, so `Read` results name absolute paths).
 * ADR-0007 promises the absolute repo path never leaves the Electron main
 * process, so we strip it here, in the host, before the text is handed to the
 * engine. Asking Claude for relative paths in the system prompt is a soft
 * guard; this is the hard one, and it is what makes the promise true.
 *
 * `root + sep` collapses to the repo-relative remainder ("…/repo/src/x" →
 * "src/x"); a bare `root` collapses to the repo's own directory name, which is
 * display metadata the room already shows. String split/join is used (not a
 * RegExp) so path characters never need escaping.
 */
export function redactRepoRoots(text: string, roots: readonly string[]): string {
  let out = text;
  for (const root of roots) {
    if (!root) continue;
    out = out.split(root + path.sep).join("");
    out = out.split(root).join(path.basename(root));
  }
  return out;
}

/**
 * Maps one tool call onto the access policy. Fails closed: a tool we do not
 * recognise is denied, so adding a name to REPOSITORY_READ_TOOLS without
 * teaching this function about it cannot silently open a hole.
 */
export function checkToolCall(
  policy: RepoAccessPolicy,
  toolName: string,
  toolInput: Record<string, unknown>,
): ToolGateDecision {
  switch (toolName) {
    case "Read": {
      const filePath = toolInput.file_path;
      if (typeof filePath !== "string") {
        return { allowed: false, reason: "the read had no file path" };
      }
      const decision = policy.check(filePath);
      if (!decision.allowed) return { allowed: false, reason: decision.reason };
      return {
        allowed: true,
        // Relative: the room must never see the host's absolute paths.
        recordedPath: path.relative(policy.repoRoot, decision.realPath),
      };
    }
    case "Glob": {
      // `path` is the directory to search; omitted means cwd (= repo root).
      const searchPath = toolInput.path;
      if (searchPath === undefined) return { allowed: true };
      if (typeof searchPath !== "string") {
        return { allowed: false, reason: "the search path was not a path" };
      }
      const decision = policy.check(searchPath);
      if (!decision.allowed) return { allowed: false, reason: decision.reason };
      return { allowed: true };
    }
    default:
      return {
        allowed: false,
        reason: `'${toolName}' is not permitted in a repository-read request`,
      };
  }
}

// ---------------------------------------------------------------------------
// repository_propose (ADR-0012): Claude reads with the M5 tools and may call
// ONE extra tool, `propose_write`, which only records a proposal. Nothing in
// this mode can write: Write/Edit/Bash stay disallowed by name, and the
// proposal becomes a separate write request the host must approve.
// ---------------------------------------------------------------------------

/** The in-process MCP tool's full name as the SDK exposes it. */
export const PROPOSE_WRITE_SERVER = "clauderooms";
export const PROPOSE_WRITE_TOOL_NAME = "propose_write";
export const PROPOSE_WRITE_TOOL = `mcp__${PROPOSE_WRITE_SERVER}__${PROPOSE_WRITE_TOOL_NAME}`;

/** Built-in tools available in a propose request: exactly the read set. */
export const REPOSITORY_PROPOSE_TOOLS = [...REPOSITORY_READ_TOOLS];

/**
 * Every tool Claude can call in a propose request, built-in or MCP. All of them
 * go on `settings.permissions.ask` so `canUseTool` runs for each call (the M5
 * lesson: an omitted tool can be auto-approved without the gate ever running).
 */
export const REPOSITORY_PROPOSE_ASK = [...REPOSITORY_PROPOSE_TOOLS, PROPOSE_WRITE_TOOL];

/** Same belt-and-braces list as reads: no writing, searching or shell. */
export const REPOSITORY_PROPOSE_DISALLOWED = [...REPOSITORY_READ_DISALLOWED];

/**
 * A proposal must fit one bridge frame: every WebSocket frame is capped at
 * `LIMITS.maxFrameBytes` (16 KiB) before parsing, so the content is capped well
 * below that, measured JSON-encoded (escapes and multibyte text count).
 */
export const MAX_PROPOSAL_JSON_BYTES = 12 * 1024;

export type ProposalDecision =
  | { allowed: true; proposal: { path: string; content: string } }
  | { allowed: false; reason: string };

/**
 * Rules on one `propose_write` call. Fails closed. The path goes through the
 * same `RepoWritePolicy` an approved write is applied under (containment via
 * the real parent directory, deny-list, no symlinks, no new directories), so a
 * proposal the host could never apply is refused up front, with a reason
 * Claude can relay. The returned path is repo-relative and the content has the
 * host's absolute repo path redacted — the room must never see either.
 */
export function checkProposal(
  writePolicy: RepoWritePolicy,
  input: Record<string, unknown>,
  context: { alreadyProposed: readonly string[]; repoRoots: readonly string[] },
): ProposalDecision {
  const { path: candidate, content } = input;
  if (typeof candidate !== "string" || candidate.trim() === "") {
    return { allowed: false, reason: "the proposal had no file path" };
  }
  if (typeof content !== "string") {
    return { allowed: false, reason: "the proposal had no file content" };
  }
  if (context.alreadyProposed.length >= LIMITS.maxWriteProposalsPerRequest) {
    return {
      allowed: false,
      reason: `at most ${LIMITS.maxWriteProposalsPerRequest} file proposals per request`,
    };
  }
  const redacted = redactRepoRoots(content, context.repoRoots);
  if (Buffer.byteLength(JSON.stringify(redacted), "utf8") > MAX_PROPOSAL_JSON_BYTES) {
    return {
      allowed: false,
      reason:
        "the content is too large for a proposal (12 KiB) — propose a smaller change",
    };
  }
  const decision = writePolicy.checkWrite(candidate, Buffer.byteLength(redacted, "utf8"));
  if (!decision.allowed) return { allowed: false, reason: decision.reason };
  if (context.alreadyProposed.includes(decision.relativePath)) {
    return {
      allowed: false,
      reason: `${decision.relativePath} was already proposed in this request`,
    };
  }
  return {
    allowed: true,
    proposal: { path: decision.relativePath, content: redacted },
  };
}

/**
 * The `canUseTool` gate for a propose request. Read/Glob go through the read
 * policy exactly as in M5; `propose_write` gets an early path check (the tool
 * handler re-checks everything before recording). Anything else is denied.
 */
export function checkProposeToolCall(
  readPolicy: RepoAccessPolicy,
  writePolicy: RepoWritePolicy,
  toolName: string,
  toolInput: Record<string, unknown>,
): ToolGateDecision {
  if (toolName === PROPOSE_WRITE_TOOL) {
    const candidate = toolInput.path;
    if (typeof candidate !== "string" || candidate.trim() === "") {
      return { allowed: false, reason: "the proposal had no file path" };
    }
    const decision = writePolicy.checkWrite(candidate, 0);
    return decision.allowed
      ? { allowed: true }
      : { allowed: false, reason: decision.reason };
  }
  if (REPOSITORY_PROPOSE_TOOLS.includes(toolName)) {
    return checkToolCall(readPolicy, toolName, toolInput);
  }
  return {
    allowed: false,
    reason: `'${toolName}' is not permitted in a propose request`,
  };
}
