import { describe, expect, it } from "vitest";
import {
  bridgeClientFrameSchema,
  clientFrameSchema,
  protocolEnvelopeSchema,
  LIMITS,
} from "../src/index.js";

describe("clientFrameSchema", () => {
  it("lets decision.propose name a decision to supersede, as a uuid only", () => {
    const base = { type: "decision.propose", title: "T", statement: "S" };
    expect(clientFrameSchema.safeParse(base).success).toBe(true);
    expect(
      clientFrameSchema.safeParse({
        ...base,
        supersedesDecisionId: "1b671a64-40d5-491e-99b0-da01ff1f3341",
      }).success,
    ).toBe(true);
    expect(
      clientFrameSchema.safeParse({ ...base, supersedesDecisionId: "latest" }).success,
    ).toBe(false);
    // Superseding is never a resolve status a client can send directly.
    expect(
      clientFrameSchema.safeParse({
        type: "decision.resolve",
        decisionId: "1b671a64-40d5-491e-99b0-da01ff1f3341",
        status: "superseded",
      }).success,
    ).toBe(false);
  });

  it("accepts invite.regenerate with no fields of its own", () => {
    expect(clientFrameSchema.safeParse({ type: "invite.regenerate" }).success).toBe(true);
  });

  it("accepts a valid chat.send frame", () => {
    const parsed = clientFrameSchema.safeParse({
      type: "chat.send",
      content: "hello",
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects unknown frame types", () => {
    expect(clientFrameSchema.safeParse({ type: "shell.exec" }).success).toBe(false);
  });

  it("rejects empty and oversized message content", () => {
    expect(clientFrameSchema.safeParse({ type: "chat.send", content: "" }).success).toBe(
      false,
    );
    expect(
      clientFrameSchema.safeParse({
        type: "chat.send",
        content: "x".repeat(LIMITS.maxMessageLength + 1),
      }).success,
    ).toBe(false);
  });

  it("rejects claude.request with an unknown mode", () => {
    expect(
      clientFrameSchema.safeParse({
        type: "claude.request",
        content: "hi",
        mode: "repository_delete",
      }).success,
    ).toBe(false);
  });

  it("rejects extra dangerous fields on decision.resolve status", () => {
    expect(
      clientFrameSchema.safeParse({
        type: "decision.resolve",
        decisionId: "not-a-uuid",
        status: "accepted",
      }).success,
    ).toBe(false);
  });
});

describe("protocolEnvelopeSchema", () => {
  const base = {
    protocolVersion: 1,
    eventId: "7d4d5c1e-9f7a-4a7e-8a8e-2f6f0c1b2a3d",
    roomId: "1b671a64-40d5-491e-99b0-da01ff1f3341",
    sequence: 1,
    actor: { type: "system" as const },
    occurredAt: new Date().toISOString(),
  };

  it("validates payload against the event type", () => {
    const good = protocolEnvelopeSchema.safeParse({
      ...base,
      type: "participant.left",
      payload: { participantId: "1b671a64-40d5-491e-99b0-da01ff1f3341" },
    });
    expect(good.success).toBe(true);

    const bad = protocolEnvelopeSchema.safeParse({
      ...base,
      type: "participant.left",
      payload: { wrong: true },
    });
    expect(bad.success).toBe(false);
  });

  it("never lets invitation.regenerated carry a token", () => {
    const payload = {
      byParticipantId: "1b671a64-40d5-491e-99b0-da01ff1f3341",
      expiresAt: new Date().toISOString(),
    };
    expect(
      protocolEnvelopeSchema.safeParse({
        ...base,
        type: "invitation.regenerated",
        payload,
      }).success,
    ).toBe(true);
    expect(
      protocolEnvelopeSchema.safeParse({
        ...base,
        type: "invitation.regenerated",
        payload: { ...payload, inviteToken: "x".repeat(43) },
      }).success,
    ).toBe(false);
  });

  it("rejects unsupported protocol versions", () => {
    const parsed = protocolEnvelopeSchema.safeParse({
      ...base,
      protocolVersion: 2,
      type: "participant.left",
      payload: { participantId: base.roomId },
    });
    expect(parsed.success).toBe(false);
  });
});

describe("repository_propose (ADR-0012)", () => {
  it("accepts a propose request from a client, without a write of its own", () => {
    expect(
      clientFrameSchema.safeParse({
        type: "claude.request",
        content: "Draft a fix",
        mode: "repository_propose",
      }).success,
    ).toBe(true);
  });

  it("validates bridge.write_proposal at the bridge boundary", () => {
    const requestId = "00000000-0000-4000-8000-000000000000";
    const ok = {
      type: "bridge.write_proposal",
      requestId,
      write: { path: "notes/plan.md", content: "# Plan\n" },
    };
    expect(bridgeClientFrameSchema.safeParse(ok).success).toBe(true);
    // No write, an empty path, a bad id, or extra shape: rejected, not coerced.
    expect(
      bridgeClientFrameSchema.safeParse({ type: "bridge.write_proposal", requestId })
        .success,
    ).toBe(false);
    expect(
      bridgeClientFrameSchema.safeParse({ ...ok, write: { path: "", content: "x" } })
        .success,
    ).toBe(false);
    expect(bridgeClientFrameSchema.safeParse({ ...ok, requestId: "nope" }).success).toBe(
      false,
    );
    expect(
      bridgeClientFrameSchema.safeParse({ ...ok, write: { path: "a.md", content: 42 } })
        .success,
    ).toBe(false);
  });
});
