import { useEffect, useState } from "react";
import type { DecisionView } from "@clauderooms/shared";
import { LIMITS } from "@clauderooms/shared";

export interface DecisionPrefill {
  statement: string;
  sourceMessageId: string;
}

export function DecisionsPanel({
  decisions,
  isHost,
  disabled,
  prefill,
  onClearPrefill,
  onPropose,
  onResolve,
}: {
  decisions: DecisionView[];
  isHost: boolean;
  disabled: boolean;
  prefill: DecisionPrefill | null;
  onClearPrefill: () => void;
  onPropose: (input: {
    title: string;
    statement: string;
    rationale?: string;
    sourceMessageId?: string;
    supersedesDecisionId?: string;
  }) => void;
  onResolve: (decisionId: string, status: "accepted" | "rejected") => void;
}) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [statement, setStatement] = useState("");
  const [rationale, setRationale] = useState("");
  // The accepted decision a new proposal would replace, if any. Proposing a
  // replacement changes nothing until the host accepts it (engine-enforced).
  const [replacing, setReplacing] = useState<DecisionView | null>(null);

  useEffect(() => {
    if (prefill) {
      setOpen(true);
      setStatement(prefill.statement);
    }
  }, [prefill]);

  const byId = new Map(decisions.map((d) => [d.id, d]));

  function reset() {
    setTitle("");
    setStatement("");
    setRationale("");
    setReplacing(null);
    setOpen(false);
    onClearPrefill();
  }

  function startReplacing(decision: DecisionView) {
    setReplacing(decision);
    setTitle(decision.title);
    setStatement(decision.statement);
    setRationale("");
    setOpen(true);
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!title.trim() || !statement.trim()) return;
    onPropose({
      title: title.trim(),
      statement: statement.trim(),
      ...(rationale.trim() ? { rationale: rationale.trim() } : {}),
      ...(prefill ? { sourceMessageId: prefill.sourceMessageId } : {}),
      ...(replacing ? { supersedesDecisionId: replacing.id } : {}),
    });
    reset();
  }

  const proposed = decisions.filter((d) => d.status === "proposed");
  const accepted = decisions.filter((d) => d.status === "accepted");
  const closed = decisions.filter(
    (d) => d.status === "rejected" || d.status === "superseded",
  );

  function replacesLine(decision: DecisionView) {
    const target = decision.supersedesDecisionId
      ? byId.get(decision.supersedesDecisionId)
      : undefined;
    if (!target || decision.status === "rejected") return null;
    return <p className="muted small">Replaces: {target.title}</p>;
  }

  return (
    <aside className="panel" aria-label="Decisions">
      <h2 className="panel-title">Decisions</h2>

      {decisions.length === 0 && (
        <p className="muted small">
          No decisions yet. Capture important agreements so they outlive the chat.
        </p>
      )}

      {proposed.map((decision) => (
        <div key={decision.id} className="decision proposed">
          <p className="decision-title">{decision.title}</p>
          <p className="decision-statement">{decision.statement}</p>
          {decision.rationale && <p className="muted small">{decision.rationale}</p>}
          {replacesLine(decision)}
          <p className="muted small">status: proposed</p>
          {isHost && !disabled && (
            <p className="decision-actions">
              <button
                className="btn small"
                onClick={() => onResolve(decision.id, "accepted")}
              >
                Accept
              </button>
              <button
                className="btn small subtle"
                onClick={() => onResolve(decision.id, "rejected")}
              >
                Reject
              </button>
            </p>
          )}
          {!isHost && <p className="muted small">Waiting for the host to resolve.</p>}
        </div>
      ))}

      {accepted.map((decision) => (
        <div key={decision.id} className="decision accepted">
          <p className="decision-title">✓ {decision.title}</p>
          <p className="decision-statement">{decision.statement}</p>
          {replacesLine(decision)}
          <p className="muted small">status: accepted</p>
          {!disabled && (
            <p className="decision-actions">
              <button
                className="btn small subtle"
                onClick={() => startReplacing(decision)}
                aria-label={`Propose a replacement for ${decision.title}`}
              >
                Propose replacement
              </button>
            </p>
          )}
        </div>
      ))}

      {closed.map((decision) => {
        const replacedBy = decision.supersededByDecisionId
          ? byId.get(decision.supersededByDecisionId)
          : undefined;
        return (
          <div key={decision.id} className={`decision ${decision.status}`}>
            <p className="decision-title">
              {decision.status === "superseded" ? "↺" : "✕"} {decision.title}
            </p>
            <p className="decision-statement">{decision.statement}</p>
            {decision.status === "superseded" && (
              <p className="muted small">
                Replaced by: {replacedBy?.title ?? "a later decision"}
              </p>
            )}
            <p className="muted small">status: {decision.status}</p>
          </div>
        );
      })}

      {!disabled && (
        <div className="propose-block">
          {!open ? (
            <button className="btn small" onClick={() => setOpen(true)}>
              Propose decision
            </button>
          ) : (
            <form onSubmit={submit} className="stack">
              {replacing && (
                <p className="muted small">
                  Replacing: <strong>{replacing.title}</strong>. It stays in force until
                  the host accepts this proposal.
                </p>
              )}
              <label>
                Title
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={LIMITS.maxDecisionTitleLength}
                  required
                  autoFocus
                />
              </label>
              <label>
                Statement
                <textarea
                  value={statement}
                  onChange={(e) => setStatement(e.target.value)}
                  maxLength={LIMITS.maxDecisionTextLength}
                  rows={3}
                  required
                />
              </label>
              <label>
                Rationale (optional)
                <textarea
                  value={rationale}
                  onChange={(e) => setRationale(e.target.value)}
                  maxLength={LIMITS.maxDecisionTextLength}
                  rows={2}
                />
              </label>
              <p className="decision-actions">
                <button className="btn small primary" type="submit">
                  {replacing ? "Propose replacement" : "Propose"}
                </button>
                <button className="btn small subtle" type="button" onClick={reset}>
                  Cancel
                </button>
              </p>
            </form>
          )}
        </div>
      )}
    </aside>
  );
}
