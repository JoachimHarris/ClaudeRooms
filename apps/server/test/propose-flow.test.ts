import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createRoomResponseSchema,
  LIMITS,
  type BridgeServerFrame,
  type ClaudeRequestView,
  type ServerFrame,
} from "@clauderooms/shared";
import { openDatabase } from "../src/db.js";
import { RoomService } from "../src/rooms.js";
import { DomainError } from "../src/errors.js";
import {
  post,
  startTestServer,
  TestBridge,
  TestClient,
  type TestServer,
} from "./helpers.js";

// Claude proposes writes itself (ADR-0012): a read gate, then a write gate per
// file. These pin the rules at the domain layer, then drive the real transport
// with a scripted host bridge.

type EventFrame = Extract<ServerFrame, { type: "event" }>;
const PROPOSAL = { path: "notes/plan.md", content: "# Plan\n" };

describe("repository_propose — domain rules", () => {
  let rooms: RoomService;
  let host: ReturnType<RoomService["authenticate"]>["participant"];
  let collab: ReturnType<RoomService["authenticate"]>["participant"];

  beforeEach(() => {
    rooms = new RoomService(openDatabase(":memory:"));
    const created = rooms.createRoom({ roomName: "P", displayName: "Host" });
    const joined = rooms.joinRoom({
      roomId: created.room.id,
      inviteToken: created.inviteToken,
      displayName: "Collab",
    });
    host = rooms.authenticate(created.sessionToken).participant;
    collab = rooms.authenticate(joined.sessionToken).participant;
  });

  /** A propose request the host approved and Claude has started on. */
  function runningPropose(): ClaudeRequestView {
    const { request } = rooms.createClaudeRequest(
      collab,
      "Tidy the notes",
      "repository_propose",
    );
    rooms.approveClaudeRequest(host, request.id);
    rooms.markClaudeStarted(request.id);
    return rooms.getClaudeRequest(request.id);
  }

  it("the read gate: a propose request is parked until the host approves", () => {
    const { request, runnable } = rooms.createClaudeRequest(
      collab,
      "Tidy the notes",
      "repository_propose",
    );
    expect(request.status).toBe("awaiting_approval");
    expect(runnable).toBe(false);
    expect(() => rooms.approveClaudeRequest(collab, request.id)).toThrow(DomainError);
    // A propose request may not smuggle a write of its own.
    expect(() =>
      rooms.createClaudeRequest(collab, "x", "repository_propose", PROPOSAL),
    ).toThrow(DomainError);
  });

  it("refuses a proposal before the read was approved and started", () => {
    const { request } = rooms.createClaudeRequest(collab, "x", "repository_propose");
    expect(() => rooms.createProposedWrite(request.id, PROPOSAL)).toThrow(DomainError);
    rooms.approveClaudeRequest(host, request.id);
    // Approved but not running yet: still refused.
    expect(() => rooms.createProposedWrite(request.id, PROPOSAL)).toThrow(DomainError);
  });

  it("refuses a proposal from any other mode, even while it runs", () => {
    for (const mode of ["discussion_only", "repository_read"] as const) {
      const { request } = rooms.createClaudeRequest(collab, "x", mode);
      if (request.status === "awaiting_approval") {
        rooms.approveClaudeRequest(host, request.id);
      }
      rooms.markClaudeStarted(request.id);
      expect(() => rooms.createProposedWrite(request.id, PROPOSAL)).toThrow(DomainError);
    }
  });

  it("the write gate: a proposal becomes its own parked write request", () => {
    const source = runningPropose();
    const { request, envelopes } = rooms.createProposedWrite(source.id, PROPOSAL);

    expect(request.mode).toBe("repository_write");
    expect(request.status).toBe("awaiting_approval");
    expect(request.write).toEqual(PROPOSAL);
    expect(request.sourceRequestId).toBe(source.id);
    expect(request.createdByParticipantId).toBe(collab.id);
    expect(request.content).toContain(PROPOSAL.path);
    expect(envelopes.map((e) => e.type)).toEqual([
      "claude.requested",
      "claude.approval_required",
    ]);

    // Still ADR-0011: not applicable before approval, approvable only by the host.
    expect(() => rooms.recordWriteApplied(host, request.id, PROPOSAL.path)).toThrow(
      DomainError,
    );
    expect(() => rooms.approveClaudeRequest(collab, request.id)).toThrow(DomainError);
    rooms.approveClaudeRequest(host, request.id);
    expect(rooms.recordWriteApplied(host, request.id, PROPOSAL.path).type).toBe(
      "claude.write_applied",
    );
  });

  it("caps proposals per request and refuses them after the run ends", () => {
    const source = runningPropose();
    for (let i = 0; i < LIMITS.maxWriteProposalsPerRequest; i += 1) {
      rooms.createProposedWrite(source.id, { path: `n${i}.md`, content: "" });
    }
    expect(() => rooms.createProposedWrite(source.id, PROPOSAL)).toThrow(DomainError);

    const other = runningPropose();
    rooms.completeClaudeRequest(other.id, "done");
    expect(() => rooms.createProposedWrite(other.id, PROPOSAL)).toThrow(DomainError);
  });
});

describe("repository_propose — through the host bridge", () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startTestServer();
  });

  afterAll(async () => {
    await server.close();
  });

  async function setup() {
    const raw = await post(server.baseUrl, "/api/rooms", {
      roomName: "Propose",
      displayName: "Hosty",
      repositoryName: "clauderooms",
    });
    const created = createRoomResponseSchema.parse(raw.json);
    const bridge = await TestBridge.connect(server.bridgeUrl);
    bridge.auth(created.sessionToken);
    await bridge.waitFor((f) => f.type === "bridge.ready");
    const host = await TestClient.connect(server.wsUrl);
    host.auth(created.sessionToken);
    await host.waitFor((f) => f.type === "auth.ok");
    return { bridge, host };
  }

  it("parks Claude's proposal as a separate write the host must approve", async () => {
    const { bridge, host } = await setup();
    host.send({
      type: "claude.request",
      content: "Tidy notes",
      mode: "repository_propose",
    });
    const parked = (await host.waitForEvent("claude.approval_required")) as EventFrame;
    const sourceId = (parked.event.payload as { request: ClaudeRequestView }).request.id;

    // The read gate: nothing reaches the bridge until the host approves.
    await new Promise((r) => setTimeout(r, 100));
    expect(bridge.frames.some((f) => f.type === "bridge.request")).toBe(false);
    host.send({ type: "claude.approve", requestId: sourceId });

    const forwarded = (await bridge.waitFor(
      (f) => f.type === "bridge.request",
    )) as Extract<BridgeServerFrame, { type: "bridge.request" }>;
    expect(forwarded.mode).toBe("repository_propose");

    bridge.send({ type: "bridge.started", requestId: forwarded.requestId });
    await host.waitForEvent("claude.started");
    bridge.send({
      type: "bridge.write_proposal",
      requestId: forwarded.requestId,
      write: PROPOSAL,
    });
    bridge.send({
      type: "bridge.completed",
      requestId: forwarded.requestId,
      text: "I proposed notes/plan.md.",
    });

    const proposal = (await host.waitForEvent("claude.approval_required", (frame) => {
      const request = (frame.event.payload as { request: ClaudeRequestView }).request;
      return request.mode === "repository_write";
    })) as EventFrame;
    const write = (proposal.event.payload as { request: ClaudeRequestView }).request;
    expect(write.write).toEqual(PROPOSAL);
    expect(write.sourceRequestId).toBe(sourceId);
    expect(write.status).toBe("awaiting_approval");
    await host.waitForEvent("claude.completed");

    // Approving the write never goes to the bridge as a Claude run: the host's
    // desktop applies it (ADR-0011). Only the one propose request was forwarded.
    host.send({ type: "claude.approve", requestId: write.id });
    await host.waitForEvent("claude.approved", (frame) => {
      return (
        (frame.event.payload as { request: ClaudeRequestView }).request.id === write.id
      );
    });
    await new Promise((r) => setTimeout(r, 100));
    expect(bridge.frames.filter((f) => f.type === "bridge.request")).toHaveLength(1);

    bridge.close();
    host.close();
  });

  it("drops a proposal sent for a discussion-only request", async () => {
    const { bridge, host } = await setup();
    host.send({ type: "claude.request", content: "Just chat", mode: "discussion_only" });
    const forwarded = (await bridge.waitFor(
      (f) => f.type === "bridge.request",
    )) as Extract<BridgeServerFrame, { type: "bridge.request" }>;
    bridge.send({ type: "bridge.started", requestId: forwarded.requestId });
    bridge.send({
      type: "bridge.write_proposal",
      requestId: forwarded.requestId,
      write: PROPOSAL,
    });
    bridge.send({ type: "bridge.completed", requestId: forwarded.requestId, text: "ok" });
    await host.waitForEvent("claude.completed");
    await new Promise((r) => setTimeout(r, 100));
    expect(
      host.frames.some(
        (f) => f.type === "event" && f.event.type === "claude.approval_required",
      ),
    ).toBe(false);

    bridge.close();
    host.close();
  });
});
