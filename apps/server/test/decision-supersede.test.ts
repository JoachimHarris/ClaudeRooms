import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/db.js";
import { RoomService } from "../src/rooms.js";

// Decision supersession: a proposal may name an accepted decision it replaces;
// only the host's acceptance makes the replacement, and atomically.

function setup(rooms: RoomService) {
  const created = rooms.createRoom({ roomName: "Decisions", displayName: "Hosty" });
  const joined = rooms.joinRoom({
    roomId: created.room.id,
    inviteToken: created.inviteToken,
    displayName: "Collab",
  });
  const host = rooms.authenticate(created.sessionToken).participant;
  const collab = rooms.authenticate(joined.sessionToken).participant;
  const { decision: original } = rooms.proposeDecision(host, {
    title: "Store in SQLite",
    statement: "One file per engine.",
  });
  rooms.resolveDecision(host, original.id, "accepted");
  return { host, collab, original };
}

describe("decision supersession", () => {
  let rooms: RoomService;

  beforeEach(() => {
    rooms = new RoomService(openDatabase(":memory:"));
  });

  it("replaces the old decision only when the host accepts the new one", () => {
    const { host, collab, original } = setup(rooms);
    const { decision: replacement } = rooms.proposeDecision(collab, {
      title: "Store in PostgreSQL",
      statement: "Hosted engines need a server database.",
      supersedesDecisionId: original.id,
    });
    expect(replacement.supersedesDecisionId).toBe(original.id);
    // Proposing changes nothing yet.
    expect(rooms.getDecision(original.id).status).toBe("accepted");

    // A collaborator cannot force the replacement.
    expect(() => rooms.resolveDecision(collab, replacement.id, "accepted")).toThrowError(
      /host/i,
    );

    const { decision, envelopes } = rooms.resolveDecision(
      host,
      replacement.id,
      "accepted",
    );
    expect(decision.status).toBe("accepted");
    expect(envelopes.map((e) => e.type)).toEqual([
      "decision.accepted",
      "decision.superseded",
    ]);
    const old = rooms.getDecision(original.id);
    expect(old.status).toBe("superseded");
    expect(old.supersededByDecisionId).toBe(replacement.id);
  });

  it("rejecting a replacement leaves the original in force", () => {
    const { host, original } = setup(rooms);
    const { decision: replacement } = rooms.proposeDecision(host, {
      title: "Store in files",
      statement: "Plain JSON.",
      supersedesDecisionId: original.id,
    });
    const { envelopes } = rooms.resolveDecision(host, replacement.id, "rejected");
    expect(envelopes.map((e) => e.type)).toEqual(["decision.rejected"]);
    expect(rooms.getDecision(original.id).status).toBe("accepted");
    expect(rooms.getDecision(original.id).supersededByDecisionId).toBeNull();
  });

  it("only lets one of two competing replacements win", () => {
    const { host, original } = setup(rooms);
    const a = rooms.proposeDecision(host, {
      title: "A",
      statement: "a",
      supersedesDecisionId: original.id,
    }).decision;
    const b = rooms.proposeDecision(host, {
      title: "B",
      statement: "b",
      supersedesDecisionId: original.id,
    }).decision;
    rooms.resolveDecision(host, a.id, "accepted");
    expect(() => rooms.resolveDecision(host, b.id, "accepted")).toThrowError(
      /no longer accepted/i,
    );
    // The refused accept rolled back entirely: B is still just proposed.
    expect(rooms.getDecision(b.id).status).toBe("proposed");
    expect(rooms.getDecision(original.id).supersededByDecisionId).toBe(a.id);
  });

  it("refuses to supersede anything but an accepted decision in the same room", () => {
    const { host, collab } = setup(rooms);
    const { decision: open } = rooms.proposeDecision(collab, {
      title: "Open",
      statement: "still proposed",
    });
    expect(() =>
      rooms.proposeDecision(collab, {
        title: "X",
        statement: "x",
        supersedesDecisionId: open.id,
      }),
    ).toThrowError(/Only an accepted decision/);

    // A decision from another room is unknown here, whatever its status.
    const other = setup(rooms);
    expect(() =>
      rooms.proposeDecision(host, {
        title: "Cross-room",
        statement: "x",
        supersedesDecisionId: other.original.id,
      }),
    ).toThrowError(/Unknown decision/);
    expect(() =>
      rooms.proposeDecision(host, {
        title: "Missing",
        statement: "x",
        supersedesDecisionId: "00000000-0000-4000-8000-000000000000",
      }),
    ).toThrowError(/Unknown decision/);
  });
});
