import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { buildServer, FakeClaudeAdapter, type BuiltServer } from "@clauderooms/server";
import { RoomClient } from "../src/room-client.js";

// Milestone 8, process level: the MCP server and the pro-mode hook runner are
// started as real child processes with EXACTLY the commands apps/mcp/README.md
// tells people to put in Claude Desktop/Code config, against a real engine.
//
// This is what a Claude client actually does, so it catches what the in-process
// tests cannot: anything on stdout other than the protocol. MCP speaks JSON-RPC
// over stdout, and a UserPromptSubmit hook's stdout is fed to Claude as context
// — so a package manager banner there is a real bug (it was: `pnpm` without
// --silent prints its run header to stdout).

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..", "..");

// The README commands, verbatim (args only; `cwd`/`--dir` point at the repo).
const MCP_COMMAND = [
  "pnpm",
  ["--silent", "--filter", "@clauderooms/mcp", "start"],
] as const;
const HOOK_ARGS = [
  "--silent",
  "--dir",
  repoRoot,
  "--filter",
  "@clauderooms/mcp",
  "mirror",
];

let engine: BuiltServer;
let baseUrl: string;

async function createRoom(): Promise<{ token: string; roomName: string }> {
  const res = await fetch(`${baseUrl}/api/rooms`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ roomName: "Process round-trip", displayName: "Host" }),
  });
  const json = (await res.json()) as { sessionToken: string; room: { name: string } };
  return { token: json.sessionToken, roomName: json.room.name };
}

interface HookRun {
  code: number | null;
  stdout: string;
  ms: number;
}

/** Runs the hook command the way Claude Code does: event JSON on stdin. */
function runHook(
  event: unknown,
  env: Record<string, string>,
  cwd: string,
): Promise<HookRun> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn("pnpm", HOOK_ARGS, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "ignore"],
    });
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, ms: Date.now() - started }));
    child.stdin.end(JSON.stringify(event));
  });
}

beforeAll(async () => {
  engine = await buildServer({
    config: { port: 0, dbPath: ":memory:", allowedOrigins: [] },
    adapter: new FakeClaudeAdapter(0),
  });
  await engine.app.listen({ host: "127.0.0.1", port: 0 });
  const { port } = engine.app.server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await engine.app.close();
});

describe("MCP server as a stdio process", () => {
  it("speaks clean MCP over stdout and its tools reach the room", async () => {
    const { token, roomName } = await createRoom();
    // A second participant (the host's own view) to watch what the tool posts.
    const observer = await RoomClient.connect({
      wsUrl: baseUrl.replace(/^http/, "ws"),
      token,
    });

    const transport = new StdioClientTransport({
      command: MCP_COMMAND[0],
      args: [...MCP_COMMAND[1]],
      cwd: repoRoot,
      env: {
        ...(process.env as Record<string, string>),
        CLAUDEROOMS_ENGINE_URL: baseUrl,
        CLAUDEROOMS_SESSION_TOKEN: token,
      },
      stderr: "ignore",
    });
    const client = new Client({ name: "clauderooms-test", version: "0.0.0" });
    // Any non-protocol line on stdout fails the handshake or surfaces here.
    const protocolErrors: Error[] = [];
    client.onerror = (error) => protocolErrors.push(error);
    await client.connect(transport);

    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([
        "list_decisions",
        "list_messages",
        "post_message",
      ]);
      expect(tools.find((t) => t.name === "list_decisions")?.description).toContain(
        roomName,
      );

      const posted = await client.callTool({
        name: "post_message",
        arguments: { content: "Status from Claude Code: migration drafted." },
      });
      expect(posted.isError).not.toBe(true);

      // The room — not just the MCP process — has the message.
      await expect
        .poll(() => observer.listMessages().map((m) => m.content), { timeout: 5000 })
        .toContain("Status from Claude Code: migration drafted.");

      const listed = await client.callTool({ name: "list_messages", arguments: {} });
      const text = (listed.content as { type: string; text: string }[])[0]?.text ?? "";
      expect(text).toContain("migration drafted");

      const decisions = await client.callTool({ name: "list_decisions", arguments: {} });
      expect((decisions.content as { text: string }[])[0]?.text).toBe("[]");

      // Input validation happens at the MCP boundary: an empty post is refused.
      const refused = await client.callTool({
        name: "post_message",
        arguments: { content: "" },
      });
      expect(refused.isError).toBe(true);

      expect(protocolErrors).toEqual([]);
    } finally {
      await client.close();
      observer.close();
    }
  }, 60_000);
});

describe("pro-mode hook runner as a process", () => {
  it("mirrors a prompt into the room, from another directory, with empty stdout", async () => {
    const { token } = await createRoom();
    const observer = await RoomClient.connect({
      wsUrl: baseUrl.replace(/^http/, "ws"),
      token,
    });
    try {
      // Claude Code runs hooks from the user's project, not from ClaudeRooms.
      const run = await runHook(
        {
          session_id: "abc",
          hook_event_name: "UserPromptSubmit",
          prompt: "Refactor the session store",
        },
        { CLAUDEROOMS_ENGINE_URL: baseUrl, CLAUDEROOMS_SESSION_TOKEN: token },
        "/tmp",
      );
      expect(run.code).toBe(0);
      // A UserPromptSubmit hook's stdout is injected into Claude's context.
      expect(run.stdout).toBe("");
      await expect
        .poll(() => observer.listMessages().map((m) => m.content), { timeout: 5000 })
        .toContain("🧑 terminal · Refactor the session store");
    } finally {
      observer.close();
    }
  }, 60_000);

  it("never breaks the terminal: a dead engine or bad token still exits 0 silently", async () => {
    const event = { hook_event_name: "UserPromptSubmit", prompt: "hello" };
    const dead = await runHook(
      event,
      { CLAUDEROOMS_ENGINE_URL: "http://127.0.0.1:1", CLAUDEROOMS_SESSION_TOKEN: "x" },
      "/tmp",
    );
    expect(dead.code).toBe(0);
    expect(dead.stdout).toBe("");

    const badToken = await runHook(
      event,
      { CLAUDEROOMS_ENGINE_URL: baseUrl, CLAUDEROOMS_SESSION_TOKEN: "not-a-real-token" },
      "/tmp",
    );
    expect(badToken.code).toBe(0);
    expect(badToken.stdout).toBe("");
    // Bounded: the runner's 5 s connect timeout, plus process start-up.
    expect(badToken.ms).toBeLessThan(20_000);
  }, 60_000);
});
