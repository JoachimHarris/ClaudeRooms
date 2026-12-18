import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

// Browser-level E2E: the real engine (Fastify + WS + SQLite, fake Claude
// adapter, in-memory DB) serving the BUILT web client — the same topology as
// the packaged app and a hosted engine (ADR-0009/0010), just on loopback.
// Guests are plain browser contexts; the host is a browser context with a
// test-only stand-in for the desktop preload bridge (see tests/fixtures.ts).

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const PORT = Number(process.env.CLAUDEROOMS_E2E_PORT ?? 4317);
// Same-origin as the engine, so the WS Origin check is exercised for real.
const ORIGIN = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: "./tests",
  // One engine, rooms are isolated per test; serial keeps the per-IP HTTP
  // rate limiter (30 burst) comfortably out of the way.
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: ORIGIN,
    // Traces cost CPU on every test; turn on per run with --trace on.
    trace: "off",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    // Build the client, then run the standalone engine entry (fake Claude).
    command:
      "pnpm --filter @clauderooms/web build && pnpm --filter @clauderooms/server start",
    cwd: repoRoot,
    url: `${ORIGIN}/`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: "ignore",
    stderr: "pipe",
    env: {
      CLAUDEROOMS_PORT: String(PORT),
      CLAUDEROOMS_HOST: "127.0.0.1",
      CLAUDEROOMS_DB: ":memory:",
      CLAUDEROOMS_STATIC_DIR: path.join(repoRoot, "apps", "web", "dist"),
      CLAUDEROOMS_ALLOWED_ORIGINS: ORIGIN,
    },
  },
});
