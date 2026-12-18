import { expect, test } from "@playwright/test";
import {
  bridgeCalls,
  compose,
  joinAsGuest,
  openHostRoom,
  timeline,
  type GuestSession,
  type HostSession,
} from "./fixtures.js";

// Decisions as first-class objects: anyone proposes (here: from a chat
// message), only the host resolves, and the host's app exports them (M8).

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

const decisions = (page: HostSession["page"]) =>
  page.getByRole("complementary", { name: "Decisions" });

test("a guest proposes a decision from a message; only the host accepts it", async () => {
  await compose(guest.page, "room", "Use one table per aggregate.");
  const message = timeline(guest.page).locator("article.msg", {
    hasText: "Use one table per aggregate.",
  });
  await message.getByRole("button", { name: "make a decision" }).click();

  const panel = decisions(guest.page);
  // The statement is prefilled from the message.
  await expect(panel.getByLabel("Statement")).toHaveValue("Use one table per aggregate.");
  await panel.getByLabel("Title").fill("Storage layout");
  await panel.getByLabel("Rationale (optional)").fill("Keeps V1 simple.");
  await panel.getByRole("button", { name: "Propose", exact: true }).click();

  await expect(panel.locator(".decision-badge.proposed")).toHaveText("Proposed");
  await expect(panel).toContainText("Waiting for the host to resolve.");
  await expect(panel.getByRole("button", { name: "Accept" })).toHaveCount(0);

  const hostPanel = decisions(host.page);
  await expect(hostPanel).toContainText("Storage layout");
  await expect(hostPanel).toContainText("Keeps V1 simple.");
  await hostPanel.getByRole("button", { name: "Accept" }).click();

  for (const page of [host.page, guest.page]) {
    const accepted = decisions(page).locator(".decision.accepted");
    await expect(accepted.locator(".decision-badge.accepted")).toHaveText("✓ Accepted");
    await expect(accepted).toContainText("Storage layout");
    await expect(timeline(page)).toContainText("Decision accepted: Storage layout");
  }

  // The host's app exported the accepted decision for future Claude sessions.
  await expect
    .poll(async () => {
      const calls = await bridgeCalls(host.page, "exportDecisions");
      const last = calls.at(-1)?.input as
        { decisions: { title: string; status: string }[] } | undefined;
      return last?.decisions.map((d) => `${d.title}:${d.status}`);
    })
    .toEqual(["Storage layout:accepted"]);
});

test("a rejected decision is shown as rejected to everyone", async () => {
  const panel = decisions(host.page);
  await panel.getByRole("button", { name: "Propose decision" }).click();
  await panel.getByLabel("Title").fill("Rewrite in Rust");
  await panel.getByLabel("Statement").fill("Port the engine to Rust now.");
  await panel.getByRole("button", { name: "Propose", exact: true }).click();
  await panel.getByRole("button", { name: "Reject" }).click();

  for (const page of [host.page, guest.page]) {
    const rejected = decisions(page).locator(".decision.rejected");
    await expect(rejected.locator(".decision-badge.rejected")).toHaveText("✕ Rejected");
    await expect(rejected).toContainText("Rewrite in Rust");
  }
});
