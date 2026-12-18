import { useState } from "react";
import { LIMITS } from "@clauderooms/shared";

export type ComposerMode = "room" | "claude" | "claude-repo" | "propose-write";

// The four modes as a self-explaining segmented control. Order and ids are the
// wire contract (RoomPage.send switches on these) — labels are presentation.
const MODES: { id: ComposerMode; label: string; tone: "room" | "claude" }[] = [
  { id: "room", label: "Message", tone: "room" },
  { id: "claude", label: "Ask Claude", tone: "claude" },
  { id: "claude-repo", label: "Read repo", tone: "claude" },
  { id: "propose-write", label: "Propose change", tone: "claude" },
];

// A one-line, plain-language explanation of the selected mode, shown under the
// composer so the modes explain themselves in place (no jargon to memorise).
const MODE_HINT: Record<ComposerMode, string> = {
  room: "A normal message to the room. Claude is not involved.",
  claude: "Claude answers here, but cannot see your repository — discussion only.",
  "claude-repo":
    "Claude reads repository files — the host must approve the request first.",
  "propose-write":
    "Suggest a file change. The host reviews the exact path and contents and approves before anything is written.",
};

export function Composer({
  disabled,
  onSend,
}: {
  disabled: boolean;
  onSend: (mode: ComposerMode, content: string, path?: string) => void;
}) {
  const [mode, setMode] = useState<ComposerMode>("room");
  const [content, setContent] = useState("");
  const [writePath, setWritePath] = useState("");

  const isWrite = mode === "propose-write";
  const isClaude = mode.startsWith("claude");

  function submit() {
    if (disabled) return;
    if (isWrite) {
      const path = writePath.trim();
      // A write with no content is still valid (an empty file); the path is not.
      if (!path) return;
      onSend(mode, content, path);
      setContent("");
      setWritePath("");
      return;
    }
    const trimmed = content.trim();
    if (!trimmed) return;
    onSend(mode, trimmed);
    setContent("");
  }

  return (
    <form
      className={`composer ${isClaude ? "is-claude" : ""}`}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="composer-modes" role="radiogroup" aria-label="Message mode">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            role="radio"
            aria-checked={mode === m.id}
            className={`mode-chip ${m.tone} ${mode === m.id ? "active" : ""}`}
            onClick={() => setMode(m.id)}
            disabled={disabled}
          >
            {m.tone === "claude" && (
              <span className="mode-spark" aria-hidden="true">
                ✦
              </span>
            )}
            {m.label}
          </button>
        ))}
      </div>

      {isWrite && (
        <input
          id="composer-write-path"
          className="write-path"
          value={writePath}
          maxLength={1024}
          placeholder="Repo-relative path, e.g. src/notes.md"
          aria-label="File path to write"
          onChange={(e) => setWritePath(e.target.value)}
          disabled={disabled}
        />
      )}

      <div className="composer-row">
        <label className="visually-hidden" htmlFor="composer-input">
          {isWrite ? "File contents" : isClaude ? "Ask Claude" : "Message the room"}
        </label>
        <textarea
          id="composer-input"
          value={content}
          maxLength={isWrite ? 1_000_000 : LIMITS.maxMessageLength}
          placeholder={
            isWrite
              ? "File contents to write — the host reviews this before it lands…"
              : mode === "claude"
                ? "Ask Claude explicitly — discussion only, no repository access…"
                : mode === "claude-repo"
                  ? "Ask Claude to look at the repository — the host must allow it first…"
                  : "Write a message to the room…"
          }
          onChange={(e) => setContent(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !isWrite) {
              e.preventDefault();
              submit();
            }
          }}
          rows={isWrite ? 5 : 2}
          disabled={disabled}
        />
        <button
          className={`btn ${mode === "room" ? "primary" : "claude-btn"} composer-send`}
          type="submit"
          disabled={
            disabled ||
            (isWrite ? writePath.trim().length === 0 : content.trim().length === 0)
          }
        >
          {isWrite
            ? "Propose"
            : mode === "claude-repo"
              ? "Request"
              : mode === "claude"
                ? "Ask"
                : "Send"}
        </button>
      </div>

      {/* Self-explaining: what the selected mode does, in plain language. */}
      <p className="composer-hint">
        {!isWrite && mode === "room" && <span className="composer-kbd">Enter ↵</span>}
        {MODE_HINT[mode]}
      </p>
    </form>
  );
}
