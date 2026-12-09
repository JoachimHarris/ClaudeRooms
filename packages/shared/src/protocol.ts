import { z } from "zod";
import { ERROR_CODES, LIMITS } from "./domain.js";

// Every payload that crosses a trust boundary is validated with the schemas
// in this file. Server and client both parse — no untyped JSON on the wire.

// ---------------------------------------------------------------------------
// Shared views
// ---------------------------------------------------------------------------

export const roomViewSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  status: z.enum(["open", "ended"]),
  repositoryName: z.string().nullable(),
  branchName: z.string().nullable(),
  createdAt: z.string(),
  endedAt: z.string().nullable(),
});

export const participantViewSchema = z.object({
  id: z.string().uuid(),
  roomId: z.string().uuid(),
  displayName: z.string(),
  role: z.enum(["host", "collaborator"]),
  joinedAt: z.string(),
  connected: z.boolean(),
});

export const messageViewSchema = z.object({
  id: z.string().uuid(),
  roomId: z.string().uuid(),
  authorType: z.enum(["human", "claude", "system"]),
  authorParticipantId: z.string().uuid().nullable(),
  messageType: z.enum(["human", "claude_request", "claude_response", "system", "error"]),
  content: z.string(),
  requestId: z.string().uuid().nullable(),
  createdAt: z.string(),
});

export const claudeRequestModeSchema = z.enum([
  "discussion_only",
  "repository_read",
  "repository_write",
  "repository_propose",
]);

// A proposed file write (Milestone 7, ADR-0011). Carried by a
// `repository_write` request; inert data until the host approves it. The path
// is repo-relative; the host process resolves + policy-checks it before any
// write. Content is capped well below the write policy's 1 MiB ceiling.
export const writeProposalSchema = z.object({
  path: z.string().min(1).max(1024),
  content: z.string().max(1_000_000),
});

export const claudeRequestViewSchema = z.object({
  id: z.string().uuid(),
  roomId: z.string().uuid(),
  createdByParticipantId: z.string().uuid(),
  content: z.string(),
  mode: claudeRequestModeSchema,
  status: z.enum([
    "awaiting_approval",
    "rejected",
    "pending",
    "running",
    "completed",
    "failed",
    "cancelled",
  ]),
  /** The proposed write for a `repository_write` request; null otherwise. */
  write: writeProposalSchema.nullable(),
  /** For a write Claude proposed: the `repository_propose` request it came from. */
  sourceRequestId: z.string().uuid().nullable(),
  requestedAt: z.string(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  failureCode: z.string().nullable(),
  approvedByParticipantId: z.string().uuid().nullable(),
  approvedAt: z.string().nullable(),
});

export const decisionViewSchema = z.object({
  id: z.string().uuid(),
  roomId: z.string().uuid(),
  title: z.string(),
  statement: z.string(),
  rationale: z.string().nullable(),
  status: z.enum(["proposed", "accepted", "rejected", "superseded"]),
  createdByParticipantId: z.string().uuid(),
  resolvedByParticipantId: z.string().uuid().nullable(),
  sourceMessageId: z.string().uuid().nullable(),
  supersedesDecisionId: z.string().uuid().nullable(),
  supersededByDecisionId: z.string().uuid().nullable(),
  createdAt: z.string(),
  resolvedAt: z.string().nullable(),
});

// ---------------------------------------------------------------------------
// Room events (server → client envelopes)
// ---------------------------------------------------------------------------

const actorSchema = z.object({
  type: z.enum(["human", "claude", "system"]),
  id: z.string().uuid().optional(),
});

export const eventPayloadSchemas = {
  "participant.joined": z.object({ participant: participantViewSchema }),
  "participant.left": z.object({ participantId: z.string().uuid() }),
  "participant.presence_changed": z.object({
    participantId: z.string().uuid(),
    connected: z.boolean(),
  }),
  "message.created": z.object({ message: messageViewSchema }),
  "claude.requested": z.object({ request: claudeRequestViewSchema }),
  // Parked: the request exists but must not run until the host decides.
  "claude.approval_required": z.object({ request: claudeRequestViewSchema }),
  "claude.approved": z.object({
    request: claudeRequestViewSchema,
    approvedByParticipantId: z.string().uuid(),
  }),
  "claude.rejected": z.object({
    request: claudeRequestViewSchema,
    rejectedByParticipantId: z.string().uuid(),
  }),
  "claude.started": z.object({ requestId: z.string().uuid() }),
  "claude.delta": z.object({ requestId: z.string().uuid(), text: z.string() }),
  "claude.completed": z.object({
    requestId: z.string().uuid(),
    message: messageViewSchema,
  }),
  "claude.failed": z.object({
    requestId: z.string().uuid(),
    failureCode: z.string(),
    message: z.string(),
  }),
  // Audit: the repo-relative paths Claude was actually allowed to open for a
  // request. Absolute paths never appear — the app only ever sends relatives.
  "claude.repo_access": z.object({
    requestId: z.string().uuid(),
    files: z.array(z.string().max(1024)).max(200),
  }),
  // Audit: an approved write was applied to the repo. The path is repo-relative
  // — the host's absolute path never appears.
  "claude.write_applied": z.object({
    requestId: z.string().uuid(),
    path: z.string().max(1024),
  }),
  "decision.proposed": z.object({ decision: decisionViewSchema }),
  "decision.accepted": z.object({ decision: decisionViewSchema }),
  "decision.rejected": z.object({ decision: decisionViewSchema }),
  // The earlier decision, now replaced by an accepted one that named it.
  "decision.superseded": z.object({ decision: decisionViewSchema }),
  // Audit, visible to the room: earlier invitation links stopped working. It
  // never carries the new token — that goes to the host's socket alone.
  "invitation.regenerated": z
    .object({
      byParticipantId: z.string().uuid(),
      expiresAt: z.string(),
    })
    .strict(),
  "room.ended": z.object({
    roomId: z.string().uuid(),
    endedByParticipantId: z.string().uuid(),
  }),
} as const;

export type RoomEventType = keyof typeof eventPayloadSchemas;

export type RoomEventPayload<T extends RoomEventType> = z.infer<
  (typeof eventPayloadSchemas)[T]
>;

/** Events that are broadcast live but never persisted or sequenced. */
export const EPHEMERAL_EVENT_TYPES: readonly RoomEventType[] = [
  "claude.delta",
  "participant.presence_changed",
];

const eventTypeSchema = z.enum(
  Object.keys(eventPayloadSchemas) as [RoomEventType, ...RoomEventType[]],
);

export const protocolEnvelopeSchema = z
  .object({
    protocolVersion: z.literal(1),
    eventId: z.string().uuid(),
    roomId: z.string().uuid(),
    sequence: z.number().int().positive().optional(),
    type: eventTypeSchema,
    payload: z.unknown(),
    actor: actorSchema,
    occurredAt: z.string(),
  })
  .superRefine((envelope, ctx) => {
    const schema = eventPayloadSchemas[envelope.type];
    const result = schema.safeParse(envelope.payload);
    if (!result.success) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `invalid payload for ${envelope.type}`,
        path: ["payload"],
      });
    }
  });

export interface ProtocolEnvelope<T extends RoomEventType = RoomEventType> {
  protocolVersion: 1;
  eventId: string;
  roomId: string;
  sequence?: number;
  type: T;
  payload: RoomEventPayload<T>;
  actor: z.infer<typeof actorSchema>;
  occurredAt: string;
}

// ---------------------------------------------------------------------------
// Client → server frames
// ---------------------------------------------------------------------------

const contentSchema = z.string().min(1).max(LIMITS.maxMessageLength);

export const clientFrameSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("auth"),
    protocolVersion: z.number().int(),
    token: z.string().min(20).max(200),
    sinceSequence: z.number().int().nonnegative().optional(),
  }),
  z.object({ type: z.literal("chat.send"), content: contentSchema }),
  z.object({
    type: z.literal("claude.request"),
    content: contentSchema,
    mode: claudeRequestModeSchema,
    // Required for `repository_write` (the proposed file write); ignored
    // otherwise. The engine validates the pairing.
    write: writeProposalSchema.optional(),
  }),
  // Host-only; the server derives the role from the session token, so these
  // are safe to expose to every client.
  z.object({
    type: z.literal("claude.approve"),
    requestId: z.string().uuid(),
  }),
  z.object({
    type: z.literal("claude.reject"),
    requestId: z.string().uuid(),
  }),
  // Host-only: the desktop reports the outcome of an approved write it applied
  // locally (ADR-0011). The engine records it only for an approved write
  // request, so a rejected or unknown request cannot be marked applied.
  z.object({
    type: z.literal("claude.write_result"),
    requestId: z.string().uuid(),
    ok: z.boolean(),
    path: z.string().max(1024).optional(),
    reason: z.string().max(500).optional(),
  }),
  z.object({
    type: z.literal("decision.propose"),
    title: z.string().min(1).max(LIMITS.maxDecisionTitleLength),
    statement: z.string().min(1).max(LIMITS.maxDecisionTextLength),
    rationale: z.string().max(LIMITS.maxDecisionTextLength).optional(),
    sourceMessageId: z.string().uuid().optional(),
    // Proposes a replacement for an accepted decision; it only takes effect
    // when the host accepts this proposal.
    supersedesDecisionId: z.string().uuid().optional(),
  }),
  z.object({
    type: z.literal("decision.resolve"),
    decisionId: z.string().uuid(),
    status: z.enum(["accepted", "rejected"]),
  }),
  z.object({ type: z.literal("room.end") }),
  // Host-only: revoke every open invitation and issue a new one. The new token
  // goes back to the requesting socket alone (`invite.created`), never to the room.
  z.object({ type: z.literal("invite.regenerate") }),
  z.object({ type: z.literal("ping") }),
]);

export type ClientFrame = z.infer<typeof clientFrameSchema>;

// ---------------------------------------------------------------------------
// Server → client frames
// ---------------------------------------------------------------------------

export const errorCodeSchema = z.enum(ERROR_CODES);

export const serverFrameSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("auth.ok"),
    room: roomViewSchema,
    self: participantViewSchema,
    participants: z.array(participantViewSchema),
    decisions: z.array(decisionViewSchema),
    events: z.array(protocolEnvelopeSchema),
  }),
  z.object({ type: z.literal("event"), event: protocolEnvelopeSchema }),
  z.object({ type: z.literal("pong") }),
  // Direct reply to the host that asked for a new invitation; never broadcast.
  z.object({
    type: z.literal("invite.created"),
    inviteToken: z.string().min(20).max(200),
    inviteExpiresAt: z.string(),
  }),
  z.object({
    type: z.literal("error"),
    code: errorCodeSchema,
    message: z.string(),
  }),
]);

export type ServerFrame = z.infer<typeof serverFrameSchema>;

// ---------------------------------------------------------------------------
// Bridge protocol (host ↔ engine, separate /bridge endpoint)
//
// The bridge is how the host machine runs Claude against the local repository
// without the engine ever seeing the repo path or credentials. Only the room
// host (verified by session token) may connect. The engine forwards Claude
// requests to the bridge; the bridge streams responses back. This is a
// distinct frame set from the room protocol to keep the trust boundary sharp.
// ---------------------------------------------------------------------------

const requestIdSchema = z.string().uuid();

/** host → engine */
export const bridgeClientFrameSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("bridge.auth"),
    protocolVersion: z.number().int(),
    token: z.string().min(20).max(200),
  }),
  z.object({ type: z.literal("bridge.started"), requestId: requestIdSchema }),
  z.object({
    type: z.literal("bridge.delta"),
    requestId: requestIdSchema,
    text: z.string().max(LIMITS.maxMessageLength),
  }),
  z.object({
    type: z.literal("bridge.completed"),
    requestId: requestIdSchema,
    text: z.string().max(LIMITS.maxMessageLength),
  }),
  z.object({
    type: z.literal("bridge.failed"),
    requestId: requestIdSchema,
    failureCode: z.string().max(80),
    message: z.string().max(500),
  }),
  // The repo-relative paths Claude was allowed to open for this request.
  z.object({
    type: z.literal("bridge.repo_access"),
    requestId: requestIdSchema,
    files: z.array(z.string().max(1024)).max(200),
  }),
  // A file change Claude proposed during a `repository_propose` request
  // (ADR-0012). Inert: the engine parks it as its own write request for the
  // host to approve, and accepts it only while that source request runs.
  z.object({
    type: z.literal("bridge.write_proposal"),
    requestId: requestIdSchema,
    write: writeProposalSchema,
  }),
  z.object({ type: z.literal("bridge.ping") }),
]);

export type BridgeClientFrame = z.infer<typeof bridgeClientFrameSchema>;

/** engine → host */
export const bridgeServerFrameSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("bridge.ready"),
    roomId: z.string().uuid(),
    repositoryName: z.string().nullable(),
  }),
  z.object({
    type: z.literal("bridge.request"),
    requestId: requestIdSchema,
    content: z.string().max(LIMITS.maxMessageLength),
    // The engine only ever forwards a mode the host already approved
    // (approval is enforced in the domain layer, not here).
    mode: claudeRequestModeSchema,
  }),
  z.object({ type: z.literal("bridge.cancel"), requestId: requestIdSchema }),
  z.object({ type: z.literal("bridge.pong") }),
  z.object({
    type: z.literal("bridge.error"),
    code: errorCodeSchema,
    message: z.string(),
  }),
]);

export type BridgeServerFrame = z.infer<typeof bridgeServerFrameSchema>;

// ---------------------------------------------------------------------------
// HTTP bodies and responses
// ---------------------------------------------------------------------------

const displayNameSchema = z.string().trim().min(1).max(LIMITS.maxNameLength);

// Repository metadata is *display metadata only*. It must never be able to
// smuggle a local filesystem path to the server: no separators in the repo
// name, no traversal or leading slash in the branch name.
const repositoryNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[^/\\]+$/, "repository name must not contain path separators")
  .refine((value) => !value.startsWith("."), {
    message: "repository name must not start with a dot",
  });

const branchNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[\w./-]+$/, "branch name contains invalid characters")
  .refine((value) => !value.includes("..") && !value.startsWith("/"), {
    message: "branch name must not traverse paths",
  });

export const createRoomBodySchema = z.object({
  roomName: z.string().trim().min(1).max(LIMITS.maxNameLength),
  displayName: displayNameSchema,
  repositoryName: repositoryNameSchema.optional(),
  branchName: branchNameSchema.optional(),
});

export const joinRoomBodySchema = z.object({
  inviteToken: z.string().min(20).max(200),
  displayName: displayNameSchema,
});

export const createRoomResponseSchema = z.object({
  room: roomViewSchema,
  participant: participantViewSchema,
  sessionToken: z.string(),
  inviteToken: z.string(),
  inviteExpiresAt: z.string(),
});

export const joinRoomResponseSchema = z.object({
  room: roomViewSchema,
  participant: participantViewSchema,
  sessionToken: z.string(),
});

export const apiErrorSchema = z.object({
  error: z.object({ code: errorCodeSchema, message: z.string() }),
});
