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
  await message.getByRole("button", { name: "→ decision" }).click();

  const panel = decisions(guest.page);
  // The statement is prefilled from the message.
  await expect(panel.getByLabel("Statement")).toHaveValue("Use one table per aggregate.");
  await panel.getByLabel("Title").fill("Storage layout");
  await panel.getByLabel("Rationale (optional)").fill("Keeps V1 simple.");
  await panel.getByRole("button", { name: "Propose", exact: true }).click();

  await expect(panel).toContainText("status: proposed");
  await expect(panel).toContainText("Waiting for the host to resolve.");
  await expect(panel.getByRole("button", { name: "Accept" })).toHaveCount(0);

  const hostPanel = decisions(host.page);
  await expect(hostPanel).toContainText("Storage layout");
  await expect(hostPanel).toContainText("Keeps V1 simple.");
  await hostPanel.getByRole("button", { name: "Accept" }).click();

  for (const page of [host.page, guest.page]) {
    await expect(decisions(page)).toContainText("✓ Storage layout");
    await expect(decisions(page)).toContainText("status: accepted");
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
    await expect(decisions(page)).toContainText("✕ Rewrite in Rust");
    await expect(decisions(page)).toContainText("status: rejected");
  }
});

test("a guest proposes a replacement; it takes effect only when the host accepts", async () => {
  // An accepted decision to replace.
  const hostPanel = decisions(host.page);
  await hostPanel.getByRole("button", { name: "Propose decision" }).click();
  await hostPanel.getByLabel("Title").fill("Store in SQLite");
  await hostPanel.getByLabel("Statement").fill("One file per engine.");
  await hostPanel.getByRole("button", { name: "Propose", exact: true }).click();
  await hostPanel.getByRole("button", { name: "Accept" }).click();

  const panel = decisions(guest.page);
  await panel
    .getByRole("button", { name: "Propose a replacement for Store in SQLite" })
    .click();
  await expect(panel).toContainText("Replacing: Store in SQLite");
  // Prefilled from the decision being replaced; the guest edits it.
  await expect(panel.getByLabel("Title")).toHaveValue("Store in SQLite");
  await panel.getByLabel("Title").fill("Store in PostgreSQL");
  await panel.getByLabel("Statement").fill("Hosted engines need a server database.");
  await panel.getByRole("button", { name: "Propose replacement", exact: true }).click();

  // Proposed, not yet in force: the original is still accepted for everyone.
  for (const page of [host.page, guest.page]) {
    await expect(decisions(page)).toContainText("Replaces: Store in SQLite");
    await expect(decisions(page)).toContainText("✓ Store in SQLite");
  }
  await expect(panel.getByRole("button", { name: "Accept" })).toHaveCount(0);

  await hostPanel.getByRole("button", { name: "Accept" }).click();
  for (const page of [host.page, guest.page]) {
    await expect(decisions(page)).toContainText("✓ Store in PostgreSQL");
    await expect(decisions(page)).toContainText("↺ Store in SQLite");
    await expect(decisions(page)).toContainText("Replaced by: Store in PostgreSQL");
    await expect(timeline(page)).toContainText("Decision superseded: Store in SQLite");
  }

  await expect
    .poll(async () => {
      const calls = await bridgeCalls(host.page, "exportDecisions");
      const last = calls.at(-1)?.input as
        { decisions: { title: string; status: string }[] } | undefined;
      return last?.decisions.map((d) => `${d.title}:${d.status}`).sort();
    })
    .toEqual(["Store in PostgreSQL:accepted", "Store in SQLite:superseded"]);
});
