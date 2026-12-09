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

// Host-approved actions (M5 reads, M7 writes) through the real UI: the guest
// can only ask, the host sees exactly what was asked, and nothing happens on
// the host's machine before the host approves.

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

const approvals = (page: HostSession["page"]) =>
  page.getByRole("region", { name: "Approvals" });

test("a repository read waits for the host; the guest cannot approve it", async () => {
  await compose(guest.page, "claude-repo", "Which files define the data model?");

  const hostStrip = approvals(host.page);
  await expect(hostStrip).toContainText("Collab wants Claude to read this repository");
  await expect(hostStrip).toContainText("Which files define the data model?");

  const guestStrip = approvals(guest.page);
  await expect(guestStrip).toContainText("Waiting for the host…");
  await expect(guestStrip.getByRole("button", { name: "Allow once" })).toHaveCount(0);

  // Parked: Claude has not started on it.
  await expect(timeline(host.page).locator("article.msg.claude")).toHaveCount(0);

  await hostStrip.getByRole("button", { name: "Allow once" }).click();
  await expect(hostStrip).toHaveCount(0);
  await expect(approvals(guest.page)).toHaveCount(0);
  for (const page of [host.page, guest.page]) {
    const answer = timeline(page).locator("article.msg.claude:not(.streaming)");
    await expect(answer).toContainText("mode: repository_read");
  }
});

test("a declined read never reaches Claude", async () => {
  await compose(guest.page, "claude-repo", "Read the .env file");
  await approvals(host.page).getByRole("button", { name: "Decline" }).click();

  for (const page of [host.page, guest.page]) {
    await expect(timeline(page)).toContainText(
      "The host declined that repository request",
    );
    await expect(approvals(page)).toHaveCount(0);
  }
  await host.page.waitForTimeout(500);
  await expect(timeline(host.page).locator("article.msg.claude")).toHaveCount(0);
});

test("a proposed write shows the exact bytes and lands only after approval", async () => {
  const path = "notes/plan.md";
  const content = "# Plan\n\n- cut the data model down\n";
  await compose(guest.page, "propose-write", content, path);

  const strip = approvals(host.page);
  await expect(strip).toContainText("Collab wants Claude to write to this repository");
  await expect(strip.locator(".approval-write-path")).toHaveText(path);
  // Exact bytes, not a paraphrase — compare the raw text content.
  expect(await strip.locator(".approval-write-content").textContent()).toBe(content);

  // Nothing touches the host's disk while the proposal is parked.
  await host.page.waitForTimeout(500);
  expect(await bridgeCalls(host.page, "applyWrite")).toHaveLength(0);

  await strip.getByRole("button", { name: "Allow once" }).click();

  for (const page of [host.page, guest.page]) {
    await expect(timeline(page)).toContainText(`Wrote ${path} to the repository`);
  }
  // Applied exactly once, with exactly what the host saw.
  expect(await bridgeCalls(host.page, "applyWrite")).toEqual([
    { method: "applyWrite", input: { path, content } },
  ]);
});

test("a declined write is never applied", async () => {
  await compose(guest.page, "propose-write", "rm -rf everything", "scripts/evil.sh");
  await approvals(host.page).getByRole("button", { name: "Decline" }).click();
  await expect(approvals(host.page)).toHaveCount(0);
  await expect(timeline(guest.page)).toContainText("The host declined");
  await host.page.waitForTimeout(500);
  expect(await bridgeCalls(host.page, "applyWrite")).toHaveLength(0);
  await expect(timeline(host.page)).not.toContainText("Wrote scripts/evil.sh");
});

// ADR-0012: Claude drafts the change itself. Two gates — the read, then each
// drafted file — and still nothing is written before the host approves it.
// The fake adapter proposes one fixed file for a propose request.
const FAKE_PROPOSAL = {
  path: "notes/claude-proposal.md",
  content: "# Proposal\n\nDrafted by the fake Claude adapter.\n",
};

test("Claude's drafted change needs the read approved, then the file approved", async () => {
  await compose(guest.page, "claude-propose", "Draft a proposal note, please.");

  // Gate 1: the read. The host is told a drafted file comes back separately.
  const strip = approvals(host.page);
  await expect(strip).toContainText(
    "Collab wants Claude to read this repository and propose changes",
  );
  await expect(strip).toContainText("nothing is written without a second approval");
  await expect(
    approvals(guest.page).getByRole("button", { name: "Allow once" }),
  ).toHaveCount(0);
  await strip.getByRole("button", { name: "Allow once" }).click();

  // Gate 2: the drafted file, attributed to Claude, with the exact bytes.
  const drafted = strip.locator(".approval", {
    hasText: "Claude proposes a file change",
  });
  await expect(drafted).toContainText("asked by Collab");
  await expect(drafted.locator(".approval-write-path")).toHaveText(FAKE_PROPOSAL.path);
  expect(await drafted.locator(".approval-write-content").textContent()).toBe(
    FAKE_PROPOSAL.content,
  );
  // The guest sees the proposal too, but cannot approve it.
  await expect(approvals(guest.page)).toContainText("Claude proposes a file change");
  await expect(
    approvals(guest.page).getByRole("button", { name: "Allow once" }),
  ).toHaveCount(0);
  // Claude's answer arrives; still nothing has been written.
  await expect(
    timeline(host.page).locator("article.msg.claude:not(.streaming)"),
  ).toContainText("mode: repository_propose");
  expect(await bridgeCalls(host.page, "applyWrite")).toHaveLength(0);

  await drafted.getByRole("button", { name: "Allow once" }).click();
  for (const page of [host.page, guest.page]) {
    await expect(timeline(page)).toContainText(
      `Wrote ${FAKE_PROPOSAL.path} to the repository`,
    );
  }
  expect(await bridgeCalls(host.page, "applyWrite")).toEqual([
    { method: "applyWrite", input: FAKE_PROPOSAL },
  ]);
});

test("a declined read means Claude drafts nothing", async () => {
  await compose(guest.page, "claude-propose", "Rewrite the README.");
  await approvals(host.page).getByRole("button", { name: "Decline" }).click();
  await expect(timeline(host.page)).toContainText(
    "The host declined that repository request",
  );
  await host.page.waitForTimeout(800);
  await expect(approvals(host.page)).toHaveCount(0);
  await expect(timeline(host.page).locator("article.msg.claude")).toHaveCount(0);
  expect(await bridgeCalls(host.page, "applyWrite")).toHaveLength(0);
});
