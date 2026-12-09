import { expect, test } from "@playwright/test";
import {
  bridgeCalls,
  joinAsGuest,
  openHostRoom,
  skipIntro,
  timeline,
} from "./fixtures.js";

// Invitation regeneration: the host replaces the link; the old one stops
// working, the new one works, and people already in the room stay in.

test("the host replaces the invitation link; the old link is refused", async ({
  browser,
}) => {
  const host = await openHostRoom(browser);
  const guest = await joinAsGuest(browser, host.inviteUrl, "Early");
  try {
    // Guests never get the control.
    await expect(
      guest.page.getByRole("button", { name: "New invitation link" }),
    ).toHaveCount(0);

    // Two-step: the first click only asks.
    await host.page.getByRole("button", { name: "New invitation link" }).click();
    await host.page.getByRole("button", { name: "Really replace the link?" }).click();
    await expect(host.page.getByRole("alert")).toContainText("New invitation link ready");
    const notice = "The host issued a new invitation link — earlier links no longer work";
    await expect(timeline(host.page)).toContainText(notice);
    await expect(timeline(guest.page)).toContainText(notice);

    // The desktop store is kept in step with the new token.
    const updates = await bridgeCalls(host.page, "updateInvite");
    expect(updates).toHaveLength(1);
    const stored = updates[0]?.input as { roomId: string; inviteToken: string };
    expect(stored.roomId).toBe(host.roomId);

    await host.page.getByRole("button", { name: "Copy invitation link" }).click();
    const freshUrl = await host.page.evaluate(() => navigator.clipboard.readText());
    expect(freshUrl).not.toBe(host.inviteUrl);
    expect(freshUrl.endsWith(`#${stored.inviteToken}`)).toBe(true);
    // The guest already in the room never sees the new token.
    expect(await guest.page.content()).not.toContain(stored.inviteToken);

    // Old link: refused by the engine.
    const late = await browser.newContext();
    await skipIntro(late);
    const latePage = await late.newPage();
    await latePage.goto(host.inviteUrl);
    await latePage.getByLabel("Your name").fill("Late");
    await latePage.getByRole("button", { name: "Join room" }).click();
    await expect(latePage.getByRole("alert")).toContainText("invitation was revoked");
    await late.close();

    // New link: works, and the early guest is still connected.
    const fresh = await joinAsGuest(browser, freshUrl, "Fresh");
    await expect(
      host.page.getByRole("navigation", { name: "Participants" }),
    ).toContainText("Fresh");
    await expect(guest.page.locator(".conn-badge")).toHaveText("Connected");
    await fresh.context.close();
  } finally {
    await guest.context.close();
    await host.context.close();
  }
});
