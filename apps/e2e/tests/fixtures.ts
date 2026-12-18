import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";

// Shared E2E helpers.
//
// HOST: the real host UI only runs inside the Electron app, where the preload
// script injects `window.clauderooms`. Here a test-only stand-in is injected
// with addInitScript instead. It is deliberately dumb: it grants nothing on the
// engine side (roles still come from the session token the engine issues), it
// just lets the host-mode UI render and records every bridge call so a test can
// assert WHEN the host's machine would have acted (e.g. applyWrite only after
// approval). It lives in the test package and never ships.
//
// GUEST: a plain browser context with no bridge — exactly a real guest.

export type BridgeCall = { method: string; input: unknown };

declare global {
  interface Window {
    __e2eBridgeCalls?: BridgeCall[];
  }
}

export const REPO = { repositoryName: "demo-repo", branchName: "main" } as const;

/** Mark the first-run intro as seen so it does not cover the page. */
export async function skipIntro(context: BrowserContext): Promise<void> {
  await context.addInitScript(() => {
    localStorage.setItem("clauderooms:intro-seen", "1");
  });
}

async function installHostBridge(context: BrowserContext): Promise<void> {
  await context.addInitScript((repo) => {
    const calls: { method: string; input: unknown }[] = [];
    window.__e2eBridgeCalls = calls;
    const record =
      <T>(method: string, result: T) =>
      async (input?: unknown): Promise<T> => {
        calls.push({ method, input: input ?? null });
        return result;
      };
    // Only the surface the web UI uses; shapes mirror apps/web/src/desktop.d.ts.
    Object.defineProperty(window, "clauderooms", {
      configurable: false,
      value: {
        appVersion: "e2e",
        pickRepo: record("pickRepo", { ...repo }),
        listRooms: record("listRooms", { canPersist: false, rooms: [] }),
        rememberRoom: record("rememberRoom", { ok: true, persisted: false }),
        openRoom: record("openRoom", null),
        forgetRoom: record("forgetRoom", { ok: true }),
        startBridge: record("startBridge", { ok: true }),
        stopBridge: record("stopBridge", { ok: true }),
        applyWrite: async (input: { path: string; content: string }) => {
          calls.push({ method: "applyWrite", input });
          return { ok: true, path: input.path };
        },
        exportDecisions: record("exportDecisions", {
          ok: true,
          path: ".clauderooms/DECISIONS.md",
        }),
      },
    });
  }, REPO);
}

export async function bridgeCalls(page: Page, method: string): Promise<BridgeCall[]> {
  return page.evaluate(
    (m) => (window.__e2eBridgeCalls ?? []).filter((call) => call.method === m),
    method,
  );
}

export function timeline(page: Page) {
  return page.getByRole("log", { name: "Conversation" });
}

export async function expectConnected(page: Page): Promise<void> {
  await expect(page.locator(".conn-badge")).toHaveText("Connected");
}

export type ComposerMode = "room" | "claude" | "claude-repo" | "propose-write";

// The composer mode is a segmented radio control (not a <select>); its labels
// map to the wire-level ComposerMode ids.
const MODE_LABEL: Record<ComposerMode, string> = {
  room: "Message",
  claude: "Ask Claude",
  "claude-repo": "Read repo",
  "propose-write": "Propose change",
};

export async function compose(
  page: Page,
  mode: ComposerMode,
  content: string,
  writePath?: string,
): Promise<void> {
  await page.getByRole("radio", { name: MODE_LABEL[mode], exact: true }).click();
  if (writePath !== undefined) {
    await page.getByLabel("File path to write").fill(writePath);
  }
  await page.locator("#composer-input").fill(content);
  await page.locator("form.composer button[type=submit]").click();
}

export interface HostSession {
  context: BrowserContext;
  page: Page;
  roomId: string;
  inviteUrl: string;
}

/** Host flow: pick a repo, create a room, copy the invitation link. */
export async function openHostRoom(
  browser: Browser,
  opts: { roomName?: string; displayName?: string } = {},
): Promise<HostSession> {
  const context = await browser.newContext({
    permissions: ["clipboard-read", "clipboard-write"],
  });
  await skipIntro(context);
  await installHostBridge(context);
  const page = await context.newPage();

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Start a session" })).toBeVisible();
  await page.getByRole("button", { name: "Choose repository folder…" }).click();
  await expect(page.locator(".repo-selected-name")).toHaveText("demo-repo");
  await expect(page.locator(".repo-selected-branch")).toHaveText("main");
  // The repo name pre-fills the room name; replace it to prove it stays editable.
  await expect(page.getByLabel("Room name")).toHaveValue("demo-repo");
  await page.getByLabel("Room name").fill(opts.roomName ?? "Data model review");
  await page.getByLabel("Your name").fill(opts.displayName ?? "Hosty");
  await page.getByRole("button", { name: "Create room" }).click();

  await page.waitForURL(/\/room\/[0-9a-f-]{36}$/);
  await expectConnected(page);
  const roomId = new URL(page.url()).pathname.split("/").pop() ?? "";

  await page.getByRole("button", { name: "Copy invite" }).click();
  await expect(page.getByRole("button", { name: "Copied ✓" })).toBeVisible();
  const inviteUrl = await page.evaluate(() => navigator.clipboard.readText());

  return { context, page, roomId, inviteUrl };
}

export interface GuestSession {
  context: BrowserContext;
  page: Page;
}

/** Guest flow: open the invitation link in a fresh browser and join. */
export async function joinAsGuest(
  browser: Browser,
  inviteUrl: string,
  displayName = "Collab",
): Promise<GuestSession> {
  const context = await browser.newContext();
  await skipIntro(context);
  const page = await context.newPage();
  await page.goto(inviteUrl);
  await expect(page.getByRole("heading", { name: "You're invited" })).toBeVisible();
  await page.getByLabel("Your name").fill(displayName);
  await page.getByRole("button", { name: "Join room" }).click();
  await page.waitForURL(/\/room\/[0-9a-f-]{36}$/);
  await expectConnected(page);
  return { context, page };
}
