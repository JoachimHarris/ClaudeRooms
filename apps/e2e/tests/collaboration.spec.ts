import { expect, test } from "@playwright/test";
import {
  compose,
  expectConnected,
  joinAsGuest,
  openHostRoom,
  timeline,
  type GuestSession,
  type HostSession,
} from "./fixtures.js";

// The core loop from the build plan, in real browsers: host creates a room,
// a guest joins from the invitation link, they talk, and Claude is invoked
// explicitly and answers to both.

let host: HostSession;
let guest: GuestSession;

test.beforeEach(async ({ browser }) => {
  host = await openHostRoom(browser);
  guest = await joinAsGuest(browser, host.inviteUrl);
});

test.afterEach(async () => {
  await guest.context.close();
  await host.context.close();
});

test("host and guest share one room with the right roles", async () => {
  // The invitation token is in the fragment and is dropped after joining.
  expect(host.inviteUrl).toContain(`/join/${host.roomId}#`);
  expect(guest.page.url()).not.toContain("#");

  for (const page of [host.page, guest.page]) {
    await expect(page.locator(".room-name")).toHaveText("Data model review");
    await expect(page.locator(".room-identity .chip")).toHaveText("demo-repo · main");
    const people = page.getByRole("navigation", { name: "Participants" });
    await expect(people.locator("li", { hasText: "Hosty" })).toContainText("host");
    await expect(people.locator("li", { hasText: "Collab" })).toContainText(
      "collaborator",
    );
  }
  await expect(timeline(host.page)).toContainText("Collab joined the room");

  // Host-only controls are absent for the guest.
  for (const name of ["Copy invitation link", "End room", "Connect repo folder"]) {
    await expect(guest.page.getByRole("button", { name })).toHaveCount(0);
  }
});

test("ordinary chat reaches everyone and never invokes Claude", async () => {
  await compose(guest.page, "room", "I think the data model is too complex for V1.");
  await expect(timeline(host.page)).toContainText("too complex for V1");
  await compose(host.page, "room", "Agreed, let's cut it down.");
  await expect(timeline(guest.page)).toContainText("let's cut it down");

  // Explicit invocation only: no Claude message appeared from chat.
  await host.page.waitForTimeout(500);
  await expect(timeline(host.page).locator("article.msg.claude")).toHaveCount(0);
  await expect(timeline(host.page).locator("article.claude-request")).toHaveCount(0);
});

test("an explicit Ask Claude streams one answer to both people", async () => {
  await compose(guest.page, "claude", "Review the data model, please.");

  // The request is visible as a request, attributed to the guest.
  const request = timeline(host.page).locator("article.claude-request");
  await expect(request).toContainText("Collab");
  await expect(request).toContainText("Review the data model, please.");

  for (const page of [host.page, guest.page]) {
    const answer = timeline(page).locator("article.msg.claude:not(.streaming)");
    await expect(answer).toHaveCount(1);
    await expect(answer).toContainText("[fake Claude");
    await expect(answer).toContainText("mode: discussion_only");
    await expect(
      page
        .getByRole("navigation", { name: "Participants" })
        .locator(".role-badge.claude"),
    ).toHaveText("ready");
  }
});

test("room content is rendered as text, never as HTML", async () => {
  const payload = `<img src=x onerror="document.title='pwned'"><b>bold</b>`;
  await compose(guest.page, "room", payload);
  const body = timeline(host.page).locator(".msg-body", { hasText: "<img src=x" });
  await expect(body).toHaveText(payload);
  await expect(timeline(host.page).locator("img, b")).toHaveCount(0);
  expect(await host.page.title()).not.toBe("pwned");
});

test("a guest reload rejoins from the tab's session and keeps history", async () => {
  await compose(host.page, "room", "Before the reload");
  await expect(timeline(guest.page)).toContainText("Before the reload");
  await guest.page.reload();
  await expectConnected(guest.page);
  await expect(timeline(guest.page)).toContainText("Before the reload");
  await compose(host.page, "room", "After the reload");
  await expect(timeline(guest.page)).toContainText("After the reload");
});

test("ending the room is a two-step host action that closes it for everyone", async () => {
  const end = host.page.getByRole("button", { name: "End room" });
  await end.click();
  await expect(
    host.page.getByRole("button", { name: "Really end for everyone?" }),
  ).toBeVisible();
  await host.page.getByRole("button", { name: "Really end for everyone?" }).click();

  for (const page of [host.page, guest.page]) {
    await expect(page.locator(".conn-badge")).toHaveText("Room ended");
    await expect(page.locator("#composer-input")).toBeDisabled();
    await expect(page.getByText("This room has ended.")).toBeVisible();
  }
});
