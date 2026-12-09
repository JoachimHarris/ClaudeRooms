import { useEffect, useReducer, useRef, useState } from "react";
import type { ClaudeRequestView, MessageView } from "@clauderooms/shared";
import {
  loadSession,
  resolveSession,
  saveSession,
  type StoredSession,
} from "../session.js";
import { RoomConnection } from "../ws-client.js";
import { initialRoomState, roomReducer } from "../roomState.js";
import { navigate } from "../router.js";
import { ParticipantsList } from "../components/ParticipantsList.js";
import { Timeline } from "../components/Timeline.js";
import { Composer, type ComposerMode } from "../components/Composer.js";
import { ApprovalStrip } from "../components/ApprovalStrip.js";
import { DecisionsPanel, type DecisionPrefill } from "../components/DecisionsPanel.js";
import { openHelp } from "../App.js";

function connectionLabel(connection: string): string {
  switch (connection) {
    case "connected":
      return "Connected";
    case "connecting":
      return "Connecting…";
    case "reconnecting":
      return "Reconnecting…";
    case "ended":
      return "Room ended";
    default:
      return "Disconnected";
  }
}

export function RoomPage({ roomId }: { roomId: string }) {
  // Credentials may live in this tab (just created / guest) or, in the
  // desktop app, in the encrypted room store (ADR-0008) — so resolving them
  // is async, and "not found yet" is distinct from "no access".
  const [session, setSession] = useState<StoredSession | null>(null);
  const [resolving, setResolving] = useState(true);
  const [state, dispatch] = useReducer(roomReducer, initialRoomState);
  const [prefill, setPrefill] = useState<DecisionPrefill | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirmingEnd, setConfirmingEnd] = useState(false);
  const [confirmingInvite, setConfirmingInvite] = useState(false);
  // A regenerated invitation lives here, not in `session`: replacing `session`
  // would tear down and re-open the room connection.
  const [freshInvite, setFreshInvite] = useState<string | null>(null);
  const connectionRef = useRef<RoomConnection | null>(null);
  const sequenceRef = useRef(0);
  sequenceRef.current = state.lastSequence;

  useEffect(() => {
    let cancelled = false;
    setResolving(true);
    void resolveSession(roomId).then(async (resolved) => {
      if (cancelled) return;
      // Reopening a remembered room: the bridge died with the last app run,
      // so re-attach it, otherwise Claude silently degrades to the fake
      // adapter. The repo path is gone until re-picked (ADR-0008), which the
      // runner reports honestly rather than guessing.
      if (resolved && window.clauderooms) {
        await window.clauderooms.startBridge({
          roomId,
          sessionToken: resolved.sessionToken,
        });
      }
      if (cancelled) return;
      setSession(resolved);
      setResolving(false);
    });
    return () => {
      cancelled = true;
    };
  }, [roomId]);

  useEffect(() => {
    if (!session) return;
    const connection = new RoomConnection({
      token: session.sessionToken,
      getSinceSequence: () => sequenceRef.current,
      onFrame: (frame) => {
        dispatch({ type: "frame", frame });
        // The engine sends a new invitation to this (host) socket only.
        if (frame.type === "invite.created") {
          const { inviteToken, inviteExpiresAt } = frame;
          setFreshInvite(inviteToken);
          const current = loadSession(roomId) ?? session;
          saveSession(roomId, { ...current, inviteToken, inviteExpiresAt });
          void window.clauderooms?.updateInvite({ roomId, inviteToken, inviteExpiresAt });
          dispatch({
            type: "notice",
            text: "New invitation link ready. Earlier links no longer work.",
          });
          return;
        }
        // Host-side execution (M7, ADR-0011): only the host's desktop has the
        // applyWrite bridge, and it acts only on the engine's confirmed
        // approval — so nothing writes before the host approves. The main
        // process re-checks the path; we report whatever it says.
        if (
          frame.type === "event" &&
          frame.event.type === "claude.approved" &&
          window.clauderooms
        ) {
          const { request } = frame.event.payload as { request: ClaudeRequestView };
          if (request.mode === "repository_write" && request.write) {
            void window.clauderooms.applyWrite(request.write).then((result) => {
              connectionRef.current?.send({
                type: "claude.write_result",
                requestId: request.id,
                ok: result.ok,
                ...(result.path ? { path: result.path } : {}),
                ...(result.reason ? { reason: result.reason } : {}),
              });
            });
          }
        }
      },
      onStatus: (status) => dispatch({ type: "status", status }),
    });
    connectionRef.current = connection;
    connection.start();
    return () => connection.stop();
  }, [roomId, session]);

  // Export decisions to <repo>/.clauderooms/DECISIONS.md whenever they change,
  // so a future Claude session in the repo picks them up as context (M8).
  // Host with a connected repo only; the export is display data, host-local.
  useEffect(() => {
    if (!window.clauderooms || state.self?.role !== "host") return;
    const decisions = Object.values(state.decisions);
    if (decisions.length === 0) return;
    void window.clauderooms.exportDecisions({ decisions });
  }, [state.decisions, state.self?.role]);

  if (resolving) {
    return (
      <main className="centered-page">
        <p className="muted">Opening room…</p>
      </main>
    );
  }

  if (!session) {
    return (
      <main className="centered-page">
        <div className="landing">
          <h1>No access to this room</h1>
          <p className="muted">
            This browser has no session for this room. Open your invitation link again, or
            create a new room.
          </p>
          <button className="btn" onClick={() => navigate("/")}>
            Back to start
          </button>
        </div>
      </main>
    );
  }

  const isHost = state.self?.role === "host";
  const roomOpen = state.room?.status === "open" && state.connection === "connected";
  const participants = Object.values(state.participants).sort((a, b) =>
    a.joinedAt.localeCompare(b.joinedAt),
  );

  // Frames must never be lost silently: if the socket is down, say so.
  function sendOrWarn(frame: Record<string, unknown>) {
    const sent = connectionRef.current?.send(frame) ?? false;
    if (!sent) {
      dispatch({
        type: "notice",
        text: "Not connected — your last action was not sent. Try again once reconnected.",
      });
    }
    return sent;
  }

  function send(mode: ComposerMode, content: string, path?: string) {
    // Explicit invocation only: these are the sole paths to Claude, and the
    // repository ones only ever *ask* — the host decides (M5, M7).
    if (mode === "claude") {
      sendOrWarn({ type: "claude.request", content, mode: "discussion_only" });
    } else if (mode === "claude-repo") {
      sendOrWarn({ type: "claude.request", content, mode: "repository_read" });
    } else if (mode === "claude-propose") {
      // Read gate first; each file Claude drafts comes back as its own write
      // request for the host (ADR-0012). Claude never writes.
      sendOrWarn({ type: "claude.request", content, mode: "repository_propose" });
    } else if (mode === "propose-write") {
      if (!path) return;
      // The proposal is inert until the host approves it; the request content is
      // a human-readable label, the write payload carries the exact bytes.
      sendOrWarn({
        type: "claude.request",
        content: `Propose write: ${path}`,
        mode: "repository_write",
        write: { path, content },
      });
    } else {
      sendOrWarn({ type: "chat.send", content });
    }
  }

  function proposeFromMessage(message: MessageView) {
    setPrefill({ statement: message.content, sourceMessageId: message.id });
  }

  const inviteToken = freshInvite ?? session.inviteToken ?? null;

  async function copyInvite() {
    if (!inviteToken) return;
    const url = `${location.origin}/join/${roomId}#${inviteToken}`;
    await navigator.clipboard.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  // Two-step, like ending the room: a new link cuts off everyone still holding
  // the old one (people already in the room stay in).
  function regenerateInvite() {
    if (!confirmingInvite) {
      setConfirmingInvite(true);
      setTimeout(() => setConfirmingInvite(false), 5000);
      return;
    }
    setConfirmingInvite(false);
    sendOrWarn({ type: "invite.regenerate" });
  }

  // Two-step confirmation instead of window.confirm: works everywhere and
  // reads better ("End room" → "Really end for everyone?").
  function endRoom() {
    if (!confirmingEnd) {
      setConfirmingEnd(true);
      setTimeout(() => setConfirmingEnd(false), 5000);
      return;
    }
    setConfirmingEnd(false);
    sendOrWarn({ type: "room.end" });
  }

  // Re-connect the repo folder for this session (the absolute path is never
  // persisted — ADR-0008 — so a remembered room needs it re-picked before
  // Claude can read or write). Host + desktop only.
  async function connectRepo() {
    const picked = await window.clauderooms?.pickRepo();
    if (picked) {
      dispatch({
        type: "notice",
        text: `Repository connected: ${picked.repositoryName}. Claude can read it now.`,
      });
    }
  }

  return (
    <div className="room-layout">
      <header className="room-header">
        <div className="room-identity">
          <span className="wordmark">ClaudeRooms</span>
          <h1 className="room-name">{state.room?.name ?? "…"}</h1>
          {state.room?.repositoryName && (
            <span className="chip">
              {state.room.repositoryName}
              {state.room.branchName ? ` · ${state.room.branchName}` : ""}
            </span>
          )}
        </div>
        <div className="room-controls">
          <button
            className="btn small subtle"
            onClick={openHelp}
            title="How a room works"
            aria-label="How a room works"
          >
            ? Help
          </button>
          <span
            className={`conn-badge ${state.connection}`}
            role="status"
            aria-live="polite"
          >
            {connectionLabel(state.connection)}
          </span>
          {isHost && window.clauderooms && state.room?.status === "open" && (
            <button className="btn small" onClick={connectRepo}>
              Connect repo folder
            </button>
          )}
          {isHost && inviteToken && state.room?.status === "open" && (
            <button className="btn small" onClick={copyInvite}>
              {copied ? "Copied ✓" : "Copy invitation link"}
            </button>
          )}
          {isHost && state.room?.status === "open" && (
            <button
              className="btn small subtle"
              onClick={regenerateInvite}
              title="Issue a new invitation link; earlier links stop working"
            >
              {confirmingInvite ? "Really replace the link?" : "New invitation link"}
            </button>
          )}
          {isHost && state.room?.status === "open" && (
            <button className="btn small danger" onClick={endRoom}>
              {confirmingEnd ? "Really end for everyone?" : "End room"}
            </button>
          )}
        </div>
      </header>

      {state.notice && (
        <div className="notice" role="alert">
          <span>{state.notice}</span>
          <button
            className="link-btn"
            onClick={() => dispatch({ type: "dismissNotice" })}
            aria-label="Dismiss"
          >
            ✕
          </button>
        </div>
      )}

      <div className="room-main">
        <ParticipantsList
          participants={participants}
          selfId={state.self?.id ?? null}
          claudeStatus={state.claudeStatus}
        />
        <section className="conversation" aria-label="Conversation">
          <Timeline state={state} onProposeFromMessage={proposeFromMessage} />
          <ApprovalStrip
            pending={state.pendingApprovals}
            participants={state.participants}
            isHost={isHost}
            onApprove={(requestId) => sendOrWarn({ type: "claude.approve", requestId })}
            onReject={(requestId) => sendOrWarn({ type: "claude.reject", requestId })}
          />
          <Composer disabled={!roomOpen} onSend={send} />
          {state.room?.status === "ended" && (
            <p className="muted small ended-note">
              This room has ended. The history above is preserved locally on the host's
              machine.
            </p>
          )}
        </section>
        <DecisionsPanel
          decisions={Object.values(state.decisions).sort((a, b) =>
            a.createdAt.localeCompare(b.createdAt),
          )}
          isHost={isHost}
          disabled={!roomOpen}
          prefill={prefill}
          onClearPrefill={() => setPrefill(null)}
          onPropose={(input) => sendOrWarn({ type: "decision.propose", ...input })}
          onResolve={(decisionId, status) =>
            sendOrWarn({ type: "decision.resolve", decisionId, status })
          }
        />
      </div>
    </div>
  );
}
