// A plain-language "how a room works" panel. It doubles as the first-run intro
// (auto-opened once) and the on-demand help behind the header's "?" button, so
// there is one source of truth for the explanation. Content only — no room
// data — rendered as text nodes.

import { BrandMark } from "./Brand.js";

const MODES: { label: string; claude: boolean; body: string }[] = [
  {
    label: "Message",
    claude: false,
    body: "A normal message to the room. Claude is not involved.",
  },
  {
    label: "Ask Claude",
    claude: true,
    body: "Claude answers in the room, but cannot see your repository — discussion only.",
  },
  {
    label: "Read repo",
    claude: true,
    body: "Claude reads repository files. The host approves first, and the room sees exactly which files were read.",
  },
  {
    label: "Propose change",
    claude: true,
    body: "Suggest a file's path and contents. The host reviews the exact change and approves before it is written — Claude never writes on its own.",
  },
];

export function HowItWorks({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return (
    <div
      className="modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label="How a room works"
    >
      <div className="modal-card how-card">
        <header className="how-head">
          <span className="how-title">
            <BrandMark size={24} />
            <h2>How a room works</h2>
          </span>
          <button className="btn small ghost" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>

        <p className="muted">
          You and your team share one room around a repository. Claude only acts when
          someone explicitly asks — and anything that touches the host's machine needs the
          host's approval first.
        </p>

        <h3>The four things you can send</h3>
        <div className="how-modes">
          {MODES.map((mode) => (
            <div key={mode.label} className={`how-mode ${mode.claude ? "claude" : ""}`}>
              <span className="how-mode-label">
                {mode.claude && (
                  <span className="mode-spark" aria-hidden="true">
                    ✦
                  </span>
                )}
                {mode.label}
              </span>
              <span className="how-mode-body">{mode.body}</span>
            </div>
          ))}
        </div>

        <h3>Host vs. guest</h3>
        <ul className="how-list">
          <li>
            The <strong>host</strong> runs the desktop app, connects the repo folder,
            invites others, and approves what Claude reads or writes.
          </li>
          <li>
            A <strong>guest</strong> just opens the invitation link in a browser and joins
            the conversation — no install, no repo access.
          </li>
        </ul>

        <footer className="how-foot">
          <button className="btn primary" onClick={onClose}>
            Got it
          </button>
        </footer>
      </div>
    </div>
  );
}
