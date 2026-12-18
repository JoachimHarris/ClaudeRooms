import { useEffect, useRef } from "react";
import type { MessageView, ParticipantView } from "@clauderooms/shared";
import type { RoomState } from "../roomState.js";
import { Avatar } from "./Avatar.js";

function authorName(
  message: MessageView,
  participants: Record<string, ParticipantView>,
): string {
  if (message.authorType === "claude") return "Claude";
  if (message.authorType === "system") return "System";
  return message.authorParticipantId
    ? (participants[message.authorParticipantId]?.displayName ?? "Unknown")
    : "Unknown";
}

// A stable key per author so consecutive messages from the same speaker group
// (one avatar + header for the run), chat-style.
function authorKey(message: MessageView): string {
  if (message.authorType === "claude") return "claude";
  if (message.authorType === "system") return "system";
  return `h:${message.authorParticipantId ?? "unknown"}`;
}

function timeOf(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function Timeline({
  state,
  onProposeFromMessage,
}: {
  state: RoomState;
  onProposeFromMessage: (message: MessageView) => void;
}) {
  const bottomRef = useRef<HTMLDivElement>(null);
  const streamingEntries = Object.entries(state.streaming);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [state.timeline.length, streamingEntries.map(([, text]) => text.length).join()]);

  // Track the previous message's author to decide grouping; non-message items
  // (system lines, work cards) break the run.
  let prevKey: string | null = null;

  const hasMessages = state.timeline.some((item) => item.kind === "message");

  return (
    <div className="timeline" role="log" aria-label="Conversation">
      {!hasMessages && streamingEntries.length === 0 && (
        <div className="timeline-empty">
          <p className="timeline-empty-title">The room is open.</p>
          <p className="muted small">
            Say hello, ask Claude a question, or propose the first decision — everything
            here is shared with the room.
          </p>
        </div>
      )}
      {state.timeline.map((item) => {
        if (item.kind === "system") {
          prevKey = null;
          return (
            <p key={item.id} className="system-line">
              <span>{item.text}</span>
              <time className="system-time" dateTime={item.at}>
                {timeOf(item.at)}
              </time>
            </p>
          );
        }
        if (item.kind === "workcard") {
          prevKey = null;
          const count = item.files.length;
          return (
            <details key={item.id} className="work-card">
              <summary className="work-card-summary">
                <span className="chip claude-chip">repo read</span>
                <span className="work-card-title">
                  Claude read {count} {count === 1 ? "file" : "files"} from the repository
                </span>
                <time className="msg-time" dateTime={item.at}>
                  {timeOf(item.at)}
                </time>
              </summary>
              {/* Repo-relative paths, rendered as text nodes only. */}
              <ul className="work-card-files">
                {item.files.map((file) => (
                  <li key={file}>{file}</li>
                ))}
              </ul>
            </details>
          );
        }
        const { message } = item;
        const key = authorKey(message);
        const grouped = key === prevKey;
        prevKey = key;

        const isClaudeRequest = message.messageType === "claude_request";
        const isClaudeResponse = message.messageType === "claude_response";
        const isClaude = message.authorType === "claude";
        const isSystemAuthor = message.authorType === "system";
        const name = authorName(message, state.participants);

        return (
          <article
            key={message.id}
            className={`msg ${isClaudeResponse ? "claude" : ""} ${
              isClaudeRequest ? "claude-request" : ""
            } ${grouped ? "grouped" : ""}`}
          >
            <div className="msg-gutter" aria-hidden={grouped}>
              {!grouped &&
                (isClaude ? (
                  <Avatar name="Claude" variant="claude" size={30} />
                ) : isSystemAuthor ? (
                  <Avatar name="System" variant="system" size={30} />
                ) : (
                  <Avatar
                    name={name}
                    seed={message.authorParticipantId ?? name}
                    size={30}
                  />
                ))}
            </div>
            <div className="msg-content">
              {!grouped && (
                <header className="msg-head">
                  <span className="msg-author">{name}</span>
                  {isClaudeRequest && <span className="chip">→ Ask Claude</span>}
                  {isClaudeResponse && <span className="chip claude-chip">Claude</span>}
                  <time className="msg-time" dateTime={message.createdAt}>
                    {timeOf(message.createdAt)}
                  </time>
                </header>
              )}
              {/* Rendered as text nodes only — room content is untrusted. */}
              <p className="msg-body">{message.content}</p>
              {message.messageType === "human" && state.connection === "connected" && (
                <button
                  className="msg-action link-btn"
                  onClick={() => onProposeFromMessage(message)}
                  title="Propose this message as a decision"
                >
                  → make a decision
                </button>
              )}
            </div>
          </article>
        );
      })}
      {streamingEntries.map(([requestId, text]) => (
        <article key={requestId} className="msg claude streaming" aria-live="off">
          <div className="msg-gutter">
            <Avatar name="Claude" variant="claude" size={30} />
          </div>
          <div className="msg-content">
            <header className="msg-head">
              <span className="msg-author">Claude</span>
              <span className="chip claude-chip">thinking…</span>
            </header>
            <p className="msg-body">
              {text}
              <span className="cursor" aria-hidden="true">
                ▍
              </span>
            </p>
          </div>
        </article>
      ))}
      <div ref={bottomRef} />
    </div>
  );
}
