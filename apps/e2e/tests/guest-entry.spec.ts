import { randomBytes, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { openHostRoom, skipIntro } from "./fixtures.js";

// What a plain browser (no desktop app) can and cannot do before it is in a
// room. Browsers are guest-join only (ADR-0007).

test("a plain browser gets the guest landing, never the host form", async ({ page }) => {
  await skipIntro(page.context());
  await page.goto("/");
  // The guest landing leads with the wordmark (not a heading) + this tagline.
  await expect(
    page.getByText("Multiplayer collaboration for Claude Code."),
  ).toBeVisible();
  await expect(
    page.getByText("not affiliated with or endorsed by Anthropic"),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Create room" })).toHaveCount(0);
});

test("the first-run intro opens once, closes, and stays closed", async ({ page }) => {
  await page.goto("/");
  const intro = page.getByRole("dialog", { name: "How a room works" });
  await expect(intro).toBeVisible();
  await intro.getByRole("button", { name: "Got it" }).click();
  await expect(intro).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByText("Multiplayer collaboration for Claude Code."),
  ).toBeVisible();
  await expect(intro).toHaveCount(0);
});

test("an invitation link without its token is explained, not attempted", async ({
  page,
}) => {
  await page.goto(`/join/${randomUUID()}`);
  await expect(
    page.getByRole("heading", { name: "Invitation link incomplete" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Join room" })).toHaveCount(0);
});

test("a forged invitation token is rejected by the engine", async ({ browser, page }) => {
  const host = await openHostRoom(browser);
  try {
    // Well-formed (same shape as a real token), so it passes schema validation
    // and is refused by the engine's token check itself.
    const forged = randomBytes(32).toString("base64url");
    await skipIntro(page.context());
    await page.goto(`/join/${host.roomId}#${forged}`);
    await page.getByLabel("Your name").fill("Mallory");
    await page.getByRole("button", { name: "Join room" }).click();
    await expect(page.getByRole("alert")).toContainText("not valid");
    await expect(page).toHaveURL(/\/join\//);
    // The host never sees a participant for the failed attempt.
    await expect(
      host.page.getByRole("navigation", { name: "Participants" }),
    ).not.toContainText("Mallory");
  } finally {
    await host.context.close();
  }
});

test("opening a room URL without a session shows 'no access'", async ({
  browser,
  page,
}) => {
  const host = await openHostRoom(browser);
  try {
    // Knowing the room id is not enough: credentials come only from joining.
    await skipIntro(page.context());
    await page.goto(`/room/${host.roomId}`);
    await expect(
      page.getByRole("heading", { name: "No access to this room" }),
    ).toBeVisible();
    await expect(page.locator("#composer-input")).toHaveCount(0);
  } finally {
    await host.context.close();
  }
});
