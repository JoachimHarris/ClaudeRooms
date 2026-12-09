import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LIMITS } from "@clauderooms/shared";
import { RepoAccessPolicy } from "../src/repo-access.js";
import { RepoWritePolicy } from "../src/write-access.js";
import {
  checkProposal,
  checkProposeToolCall,
  MAX_PROPOSAL_JSON_BYTES,
  PROPOSE_WRITE_TOOL,
  REPOSITORY_PROPOSE_ASK,
  REPOSITORY_PROPOSE_DISALLOWED,
  REPOSITORY_PROPOSE_TOOLS,
} from "../src/tool-gate.js";

// The propose gate (ADR-0012): Claude reads with the M5 tools and may record
// file proposals, but never write. The write policy itself is tested in
// write-access.test.ts; here we test how proposals are ruled on.

let sandbox: string;
let repoRoot: string;
let readPolicy: RepoAccessPolicy;
let writePolicy: RepoWritePolicy;

beforeAll(() => {
  sandbox = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "clauderooms-propose-")),
  );
  repoRoot = path.join(sandbox, "repo");
  fs.mkdirSync(path.join(repoRoot, "notes"), { recursive: true });
  fs.writeFileSync(path.join(repoRoot, "notes", "plan.md"), "# old\n");
  fs.writeFileSync(path.join(repoRoot, ".env"), "SECRET=1");
  readPolicy = new RepoAccessPolicy(repoRoot);
  writePolicy = new RepoWritePolicy(repoRoot);
});

afterAll(() => {
  fs.rmSync(sandbox, { recursive: true, force: true });
});

const fresh = () => ({ alreadyProposed: [] as string[], repoRoots: [repoRoot] });

describe("checkProposal", () => {
  it("records an allowed proposal with a repo-relative path and never writes", () => {
    const decision = checkProposal(
      writePolicy,
      { path: path.join(repoRoot, "notes", "plan.md"), content: "# new\n" },
      fresh(),
    );
    expect(decision).toEqual({
      allowed: true,
      proposal: { path: "notes/plan.md", content: "# new\n" },
    });
    // Proposing is not writing.
    expect(fs.readFileSync(path.join(repoRoot, "notes", "plan.md"), "utf8")).toBe(
      "# old\n",
    );
  });

  it("accepts a new file in an existing directory, given relatively", () => {
    const decision = checkProposal(
      writePolicy,
      { path: "notes/new.md", content: "x" },
      fresh(),
    );
    expect(decision.allowed).toBe(true);
    expect(fs.existsSync(path.join(repoRoot, "notes", "new.md"))).toBe(false);
  });

  it("refuses what an approved write would be refused: credentials, escapes, new dirs", () => {
    for (const candidate of [".env", "../outside.md", "missing-dir/file.md"]) {
      const decision = checkProposal(
        writePolicy,
        { path: candidate, content: "x" },
        fresh(),
      );
      expect(decision.allowed).toBe(false);
    }
  });

  it("refuses malformed input", () => {
    expect(checkProposal(writePolicy, { content: "x" }, fresh()).allowed).toBe(false);
    expect(
      checkProposal(writePolicy, { path: "  ", content: "x" }, fresh()).allowed,
    ).toBe(false);
    expect(checkProposal(writePolicy, { path: "notes/a.md" }, fresh()).allowed).toBe(
      false,
    );
  });

  it("redacts the host's absolute repo path out of the proposed content", () => {
    const decision = checkProposal(
      writePolicy,
      { path: "notes/paths.md", content: `see ${repoRoot}/notes/plan.md\n` },
      fresh(),
    );
    expect(decision.allowed).toBe(true);
    if (decision.allowed) {
      expect(decision.proposal.content).toBe("see notes/plan.md\n");
      expect(decision.proposal.content).not.toContain(sandbox);
    }
  });

  it("keeps a proposal inside one bridge frame", () => {
    const tooBig = "a".repeat(MAX_PROPOSAL_JSON_BYTES);
    const decision = checkProposal(
      writePolicy,
      { path: "notes/big.md", content: tooBig },
      fresh(),
    );
    expect(decision.allowed).toBe(false);
    // Escapes count: 4 KiB of newlines is 8 KiB of JSON, still allowed; more is not.
    expect(
      checkProposal(
        writePolicy,
        { path: "notes/nl.md", content: "\n".repeat(4096) },
        fresh(),
      ).allowed,
    ).toBe(true);
    expect(
      checkProposal(
        writePolicy,
        { path: "notes/nl.md", content: "\n".repeat(MAX_PROPOSAL_JSON_BYTES / 2) },
        fresh(),
      ).allowed,
    ).toBe(false);
    expect(MAX_PROPOSAL_JSON_BYTES).toBeLessThan(LIMITS.maxFrameBytes);
  });

  it("refuses a duplicate path and caps proposals per request", () => {
    expect(
      checkProposal(
        writePolicy,
        { path: "notes/plan.md", content: "x" },
        { alreadyProposed: ["notes/plan.md"], repoRoots: [repoRoot] },
      ).allowed,
    ).toBe(false);
    const full = Array.from(
      { length: LIMITS.maxWriteProposalsPerRequest },
      (_, i) => `notes/${i}.md`,
    );
    expect(
      checkProposal(
        writePolicy,
        { path: "notes/another.md", content: "x" },
        { alreadyProposed: full, repoRoots: [repoRoot] },
      ).allowed,
    ).toBe(false);
  });
});

describe("checkProposeToolCall", () => {
  it("routes Read through the read policy", () => {
    expect(
      checkProposeToolCall(readPolicy, writePolicy, "Read", {
        file_path: path.join(repoRoot, "notes", "plan.md"),
      }).allowed,
    ).toBe(true);
    expect(
      checkProposeToolCall(readPolicy, writePolicy, "Read", {
        file_path: path.join(repoRoot, ".env"),
      }).allowed,
    ).toBe(false);
  });

  it("checks a proposal's path early", () => {
    expect(
      checkProposeToolCall(readPolicy, writePolicy, PROPOSE_WRITE_TOOL, {
        path: "notes/plan.md",
        content: "x",
      }).allowed,
    ).toBe(true);
    expect(
      checkProposeToolCall(readPolicy, writePolicy, PROPOSE_WRITE_TOOL, {
        path: ".env",
        content: "x",
      }).allowed,
    ).toBe(false);
  });

  it("fails closed: every write and shell tool is denied", () => {
    for (const tool of [
      "Write",
      "Edit",
      "MultiEdit",
      "NotebookEdit",
      "Bash",
      "Grep",
      "X",
    ]) {
      expect(checkProposeToolCall(readPolicy, writePolicy, tool, {}).allowed).toBe(false);
    }
  });

  it("no tool that can write is available, and every available tool is on `ask`", () => {
    for (const tool of ["Write", "Edit", "MultiEdit", "NotebookEdit", "Bash"]) {
      expect(REPOSITORY_PROPOSE_TOOLS).not.toContain(tool);
      expect(REPOSITORY_PROPOSE_DISALLOWED).toContain(tool);
    }
    for (const tool of REPOSITORY_PROPOSE_TOOLS)
      expect(REPOSITORY_PROPOSE_ASK).toContain(tool);
    expect(REPOSITORY_PROPOSE_ASK).toContain(PROPOSE_WRITE_TOOL);
    expect(PROPOSE_WRITE_TOOL).toBe("mcp__clauderooms__propose_write");
  });
});
