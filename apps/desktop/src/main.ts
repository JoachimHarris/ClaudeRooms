import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { HostBridge } from "./bridge-client.js";
import { RoomStore, toSummary, type StoredRoom } from "./room-store.js";
import { startEmbeddedEngine, type EmbeddedEngine } from "./engine.js";
import { startHostedProxy, type HostedProxy } from "./hosted-proxy.js";
import { RepoWritePolicy, WriteRefused, applyWrite } from "./write-access.js";
import { exportDecisions } from "./decisions-export.js";

// main runs as ESM (the Agent SDK is ESM-only), so __dirname must be derived.
const here = path.dirname(fileURLToPath(import.meta.url));

// ClaudeRooms host application.
//
// Three runtimes (ADR-0009, ADR-0010):
// - Dev: the window loads the Vite dev server and the engine is a separate
//   `apps/server` process — `pnpm dev` at the repo root starts all three.
// - Packaged (embedded): the engine runs in THIS process on loopback and
//   serves the built web client; the window loads from that same origin.
// - Hosted (CLAUDEROOMS_ENGINE_URL set): the room lives on a hosted engine.
//   The window still loads LOCAL trusted UI from a loopback proxy — never the
//   hosted engine's code — and the proxy forwards room data to it; the bridge
//   dials the hosted engine directly.
// `rendererOrigin` and `engineBridgeUrl` are resolved once at startup and used
// by the window and the host bridge; everything downstream is mode-agnostic.
const DEV_RENDERER_URL = process.env.CLAUDEROOMS_RENDERER_URL ?? "http://localhost:5173";
const DEV_ENGINE_PORT = Number(process.env.CLAUDEROOMS_PORT ?? 3001);
const HOSTED_ENGINE_URL = process.env.CLAUDEROOMS_ENGINE_URL?.replace(/\/+$/, "") ?? "";

// Packaged unless we are clearly running from source; the env var lets us
// exercise the packaged runtime under `electron .` without a full build.
const isPackagedRuntime = () => app.isPackaged || process.env.CLAUDEROOMS_PROD === "1";

let rendererOrigin = DEV_RENDERER_URL;
let engineBridgeUrl = `ws://localhost:${DEV_ENGINE_PORT}/bridge`;
let embeddedEngine: EmbeddedEngine | null = null;
let hostedProxy: HostedProxy | null = null;

// Without this, userData is derived from the package name and becomes
// "~/Library/Application Support/@clauderooms/desktop". Set before any
// getPath("userData") call — the room store depends on it.
app.setName("ClaudeRooms");

/**
 * The absolute repository path never leaves this process: the renderer and
 * the collaboration server only ever receive display metadata (name +
 * branch). The path itself is kept here for the Milestone 3 Claude engine.
 */
let currentRepoPath: string | null = null;

export function getCurrentRepoPath(): string | null {
  return currentRepoPath;
}

/** Reads the current branch from .git/HEAD without shelling out. */
function readBranch(repoPath: string): string | null {
  try {
    const head = fs.readFileSync(path.join(repoPath, ".git", "HEAD"), "utf8").trim();
    const match = head.match(/^ref: refs\/heads\/(.+)$/);
    return match?.[1] ?? null; // detached HEAD → no branch name
  } catch {
    return null; // not a git repository — still fine to host a room
  }
}

// The host's durable room list (ADR-0008). Created after `app.whenReady`,
// because it needs userData paths and the OS keychain.
let roomStore: RoomStore | null = null;

function requireRoomStore(): RoomStore {
  if (!roomStore) throw new Error("room store used before app was ready");
  return roomStore;
}

const rememberRoomInputSchema = z.object({
  roomId: z.string().uuid(),
  roomName: z.string().min(1).max(200),
  repositoryName: z.string().max(100).nullable(),
  branchName: z.string().max(200).nullable(),
  displayName: z.string().min(1).max(80),
  participantId: z.string().uuid(),
  sessionToken: z.string().min(20).max(200),
  inviteToken: z.string().min(20).max(200).nullable(),
  inviteExpiresAt: z.string().nullable(),
});

const roomIdInputSchema = z.object({ roomId: z.string().uuid() });

/** Rail data: summaries only — credentials stay in the main process. */
ipcMain.handle("clauderooms:list-rooms", async () => {
  const store = requireRoomStore();
  return { canPersist: store.canPersist, rooms: store.list().map(toSummary) };
});

ipcMain.handle("clauderooms:remember-room", async (_event, raw: unknown) => {
  const parsed = rememberRoomInputSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: "invalid input" };
  const now = new Date().toISOString();
  const room: StoredRoom = { ...parsed.data, createdAt: now, lastOpenedAt: now };
  requireRoomStore().save(room);
  return { ok: true, persisted: requireRoomStore().canPersist };
});

/**
 * Hands back the credentials for one room so the renderer can connect. The
 * renderer already holds these for rooms it just created; this is the same
 * trust level, not a new exposure — but only ever for the room being opened.
 */
ipcMain.handle("clauderooms:open-room", async (_event, raw: unknown) => {
  const parsed = roomIdInputSchema.safeParse(raw);
  if (!parsed.success) return null;
  const store = requireRoomStore();
  const room = store.get(parsed.data.roomId);
  if (!room) return null;
  store.touch(room.roomId);
  return {
    sessionToken: room.sessionToken,
    participantId: room.participantId,
    inviteToken: room.inviteToken,
    inviteExpiresAt: room.inviteExpiresAt,
  };
});

const updateInviteInputSchema = z.object({
  roomId: z.string().uuid(),
  inviteToken: z.string().min(20).max(200),
  inviteExpiresAt: z.string().min(1).max(64),
});

/**
 * After the host regenerates the invitation (the engine hands the new token to
 * the host's socket only), keep the encrypted store in step so "Copy
 * invitation link" survives an app restart. Updates a remembered room only.
 */
ipcMain.handle("clauderooms:update-invite", async (_event, raw: unknown) => {
  const parsed = updateInviteInputSchema.safeParse(raw);
  if (!parsed.success) return { ok: false };
  const { roomId, inviteToken, inviteExpiresAt } = parsed.data;
  return { ok: requireRoomStore().updateInvite(roomId, inviteToken, inviteExpiresAt) };
});

ipcMain.handle("clauderooms:forget-room", async (_event, raw: unknown) => {
  const parsed = roomIdInputSchema.safeParse(raw);
  if (!parsed.success) return { ok: false };
  requireRoomStore().forget(parsed.data.roomId);
  return { ok: true };
});

// One bridge at a time: the app hosts a single room per window today.
let bridge: HostBridge | null = null;

const startBridgeInputSchema = z.object({
  roomId: z.string().uuid(),
  // The renderer holds the host session token (it created the room); it is
  // handed over once so the bridge can prove host role to the engine.
  sessionToken: z.string().min(20).max(200),
});

ipcMain.handle("clauderooms:start-bridge", async (_event, raw: unknown) => {
  const parsed = startBridgeInputSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: "invalid input" };

  bridge?.stop();
  bridge = new HostBridge({
    engineUrl: engineBridgeUrl,
    token: parsed.data.sessionToken,
    getRepoPath: () => currentRepoPath,
    onStatus: (status) => console.log(`[clauderooms] bridge ${status}`),
  });
  bridge.start();
  return { ok: true };
});

ipcMain.handle("clauderooms:stop-bridge", async () => {
  bridge?.stop();
  bridge = null;
  return { ok: true };
});

const applyWriteInputSchema = z.object({
  path: z.string().min(1).max(1024),
  content: z.string().max(1_000_000),
});

/**
 * Performs an approved write on the host machine (M7, ADR-0011). Only ever
 * called by the host's own trusted renderer after the engine confirmed the
 * approval; every write is re-checked against RepoWritePolicy here, and only a
 * repo-relative path (never the host's absolute path) is returned.
 */
ipcMain.handle("clauderooms:apply-write", async (_event, raw: unknown) => {
  const parsed = applyWriteInputSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: "invalid write" };
  if (!currentRepoPath) {
    return { ok: false, reason: "No repository is connected in this session." };
  }
  try {
    const policy = new RepoWritePolicy(currentRepoPath);
    const { relativePath } = applyWrite(policy, parsed.data.path, parsed.data.content);
    return { ok: true, path: relativePath };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof WriteRefused ? error.message : "the write failed",
    };
  }
});

const decisionExportSchema = z.object({
  decisions: z
    .array(
      z.object({
        id: z.string(),
        roomId: z.string(),
        title: z.string(),
        statement: z.string(),
        rationale: z.string().nullable(),
        status: z.enum(["proposed", "accepted", "rejected", "superseded"]),
        createdByParticipantId: z.string(),
        resolvedByParticipantId: z.string().nullable(),
        sourceMessageId: z.string().nullable(),
        supersedesDecisionId: z.string().nullable(),
        supersededByDecisionId: z.string().nullable(),
        createdAt: z.string(),
        resolvedAt: z.string().nullable(),
      }),
    )
    .max(1000),
});

/**
 * Exports the room's decisions to `<repo>/.clauderooms/DECISIONS.md` (M8), so a
 * future Claude session in the repo picks them up as context. Host + connected
 * repo only; the input is display data (no credentials), written to one fixed
 * path.
 */
ipcMain.handle("clauderooms:export-decisions", async (_event, raw: unknown) => {
  const parsed = decisionExportSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: "invalid input" };
  if (!currentRepoPath) return { ok: false, reason: "no repository connected" };
  try {
    const { relativePath } = exportDecisions(currentRepoPath, parsed.data.decisions);
    return { ok: true, path: relativePath };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : "export failed",
    };
  }
});

ipcMain.handle("clauderooms:pick-repo", async () => {
  const result = await dialog.showOpenDialog({
    title: "Choose repository folder",
    buttonLabel: "Use this repository",
    properties: ["openDirectory"],
  });
  const repoPath = result.filePaths[0];
  if (result.canceled || !repoPath) return null;
  currentRepoPath = repoPath;
  return {
    repositoryName: path.basename(repoPath),
    branchName: readBranch(repoPath),
  };
});

async function waitForRenderer(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const response = await fetch(url, { method: "HEAD" });
      if (response.ok || response.status === 404) return;
    } catch {
      /* dev server not up yet */
    }
    if (Date.now() > deadline) {
      throw new Error(`Renderer at ${url} did not become ready in ${timeoutMs}ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1360,
    height: 860,
    title: "ClaudeRooms",
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // The window shows our own UI only. External links (e.g. GitHub) open in
  // the system browser; navigating the window itself elsewhere is denied.
  const allowedOrigin = new URL(rendererOrigin).origin;
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (new URL(url).origin !== allowedOrigin) {
      event.preventDefault();
      if (url.startsWith("https://")) void shell.openExternal(url);
    }
  });

  void window.loadURL(rendererOrigin);
  window.webContents.once("did-finish-load", () => {
    console.log(`[clauderooms] renderer loaded from ${rendererOrigin}`);
  });
}

app.whenReady().then(async () => {
  roomStore = new RoomStore();
  roomStore.load();
  if (!roomStore.canPersist) {
    // Honest degradation: rooms still work, they just will not survive a
    // restart. Never fall back to writing tokens as plaintext.
    console.warn(
      "[clauderooms] OS encryption unavailable — rooms will not be remembered",
    );
  }

  if (HOSTED_ENGINE_URL) {
    // Hosted (ADR-0010): the room lives on a remote engine. Load LOCAL trusted
    // UI from a loopback proxy that forwards room data to the hosted engine —
    // the host window never runs the hosted engine's code. The bridge dials
    // the hosted engine directly.
    try {
      hostedProxy = await startHostedProxy({
        staticDir: path.join(here, "web"),
        engineUrl: HOSTED_ENGINE_URL,
      });
      rendererOrigin = hostedProxy.origin;
      engineBridgeUrl = `${HOSTED_ENGINE_URL.replace(/^http/, "ws")}/bridge`;
      console.log(
        `[clauderooms] hosted engine ${HOSTED_ENGINE_URL} via local proxy ${hostedProxy.origin}`,
      );
    } catch (error) {
      console.error("[clauderooms] hosted proxy failed to start", error);
      dialog.showErrorBox(
        "ClaudeRooms",
        "Could not connect to the hosted engine. See logs for details.",
      );
      app.quit();
      return;
    }
  } else if (isPackagedRuntime()) {
    // Packaged: run the engine in-process and serve the built web client from
    // it (ADR-0009). No dev servers; the window and bridge both point at the
    // engine's loopback origin.
    try {
      embeddedEngine = await startEmbeddedEngine({
        dbPath: path.join(app.getPath("userData"), "clauderooms.db"),
        staticDir: path.join(here, "web"),
      });
      rendererOrigin = embeddedEngine.origin;
      engineBridgeUrl = embeddedEngine.bridgeUrl;
      console.log(`[clauderooms] embedded engine on ${embeddedEngine.origin}`);
    } catch (error) {
      console.error("[clauderooms] embedded engine failed to start", error);
      dialog.showErrorBox(
        "ClaudeRooms",
        "The collaboration engine failed to start. See logs for details.",
      );
      app.quit();
      return;
    }
  } else {
    // Dev: wait for the Vite renderer; the engine is a separate process.
    try {
      await waitForRenderer(rendererOrigin, 120_000);
    } catch (error) {
      console.error("[clauderooms]", error);
      app.quit();
      return;
    }
  }
  createWindow();
  console.log(
    `[clauderooms] host window created (${roomStore.list().length} remembered rooms)`,
  );

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  app.quit();
});

// Shut the embedded engine / hosted proxy down cleanly (release the SQLite
// handle; drop the proxied sockets) before quitting.
app.on("will-quit", (event) => {
  const closable = embeddedEngine ?? hostedProxy;
  if (!closable) return;
  embeddedEngine = null;
  hostedProxy = null;
  event.preventDefault();
  void closable.close().finally(() => app.quit());
});
