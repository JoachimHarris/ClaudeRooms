// Domain vocabulary shared by server and client. These are the *public*
// views — nothing here may ever carry a token, a hash, or a local path.

export const PROTOCOL_VERSION = 1 as const;

export const LIMITS = {
  /** Max characters in a chat message or Claude request. */
  maxMessageLength: 8000,
  /** Max bytes for a single WebSocket frame, checked before parsing. */
  maxFrameBytes: 16 * 1024,
  maxNameLength: 80,
  maxDecisionTitleLength: 200,
  maxDecisionTextLength: 2000,
  /** Milliseconds a socket may stay unauthenticated before being closed. */
  authTimeoutMs: 5000,
  inviteTtlMs: 24 * 60 * 60 * 1000,
  inviteMaxUses: 10,
  /** Max file proposals one `repository_propose` request may produce (ADR-0012). */
  maxWriteProposalsPerRequest: 5,
} as const;

export type RoomStatus = "open" | "ended";
export type Role = "host" | "collaborator";
export type AuthorType = "human" | "claude" | "system";
export type MessageType =
  "human" | "claude_request" | "claude_response" | "system" | "error";
/**
 * What a Claude request is allowed to touch. Anything beyond
 * `discussion_only` requires explicit host approval before it runs, and the
 * approval is bound to that one request — never granted as a standing right.
 */
export type ClaudeRequestMode =
  | "discussion_only"
  | "repository_read"
  | "repository_write"
  // Read the repository and propose file changes (ADR-0012). Each proposal
  // becomes its own parked `repository_write` request.
  | "repository_propose";

/** Modes the host must approve before the request may run at all. */
export const MODES_REQUIRING_APPROVAL: readonly ClaudeRequestMode[] = [
  "repository_read",
  "repository_write",
  "repository_propose",
];

export function requiresApproval(mode: ClaudeRequestMode): boolean {
  return MODES_REQUIRING_APPROVAL.includes(mode);
}

export type ClaudeRequestStatus =
  | "awaiting_approval"
  | "rejected"
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";
// `superseded`: was accepted, then replaced by a later accepted decision that
// named it in `supersedesDecisionId`. Only the host's acceptance does that.
export type DecisionStatus = "proposed" | "accepted" | "rejected" | "superseded";

export interface RoomView {
  id: string;
  name: string;
  status: RoomStatus;
  repositoryName: string | null;
  branchName: string | null;
  createdAt: string;
  endedAt: string | null;
}

export interface ParticipantView {
  id: string;
  roomId: string;
  displayName: string;
  role: Role;
  joinedAt: string;
  connected: boolean;
}

export interface MessageView {
  id: string;
  roomId: string;
  authorType: AuthorType;
  authorParticipantId: string | null;
  messageType: MessageType;
  content: string;
  requestId: string | null;
  createdAt: string;
}

export interface ClaudeRequestView {
  id: string;
  roomId: string;
  createdByParticipantId: string;
  content: string;
  mode: ClaudeRequestMode;
  status: ClaudeRequestStatus;
  /** The proposed file write for a `repository_write` request; null otherwise. */
  write: { path: string; content: string } | null;
  /** For a write Claude proposed: the `repository_propose` request it came from. */
  sourceRequestId: string | null;
  requestedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  failureCode: string | null;
  /** Audit trail: who let this run, and when. Null until approved. */
  approvedByParticipantId: string | null;
  approvedAt: string | null;
}

export interface DecisionView {
  id: string;
  roomId: string;
  title: string;
  statement: string;
  rationale: string | null;
  status: DecisionStatus;
  createdByParticipantId: string;
  resolvedByParticipantId: string | null;
  sourceMessageId: string | null;
  /** The accepted decision this one would replace once accepted. */
  supersedesDecisionId: string | null;
  /** Set when a later accepted decision replaced this one. */
  supersededByDecisionId: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export const ERROR_CODES = [
  "ROOM_NOT_FOUND",
  "ROOM_ENDED",
  "INVITATION_EXPIRED",
  "INVITATION_REVOKED",
  "INVITATION_EXHAUSTED",
  "INVITATION_INVALID",
  "NOT_AUTHORIZED",
  "INVALID_PAYLOAD",
  "PAYLOAD_TOO_LARGE",
  "RATE_LIMITED",
  "INVALID_TRANSITION",
  "REQUEST_TIMEOUT",
  "CLAUDE_UNAVAILABLE",
  "CLAUDE_NOT_AUTHENTICATED",
  "CLAUDE_BILLING",
  "CLAUDE_RATE_LIMITED",
  "REPOSITORY_NOT_CONNECTED",
  "WRITE_REFUSED",
  "PROTOCOL_VERSION_UNSUPPORTED",
  "INTERNAL",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];
