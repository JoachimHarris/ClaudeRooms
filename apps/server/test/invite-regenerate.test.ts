import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRoomResponseSchema, type ServerFrame } from "@clauderooms/shared";
import { startTestServer, post, TestClient, type TestServer } from "./helpers.js";

// Invitation regeneration: host-only, revokes every earlier link, and the new
// token reaches the requesting host socket alone — never the room.

type ErrorFrame = Extract<ServerFrame, { type: "error" }>;
type InviteFrame = Extract<ServerFrame, { type: "invite.created" }>;

async function createRoom(server: TestServer) {
  const raw = await post(server.baseUrl, "/api/rooms", {
    roomName: "Invites",
    displayName: "Hosty",
  });
  return createRoomResponseSchema.parse(raw.json);
}

async function join(server: TestServer, roomId: string, inviteToken: string) {
  return post(server.baseUrl, `/api/rooms/${roomId}/join`, {
    inviteToken,
    displayName: "Guest",
  });
}

describe("invitation regeneration", () => {
  let server: TestServer;

  beforeAll(async () => {
    server = await startTestServer();
  });

  afterAll(async () => {
    await server.close();
  });

  it("revokes the old link, issues a working new one, and tells only the host", async () => {
    const created = await createRoom(server);
    const joined = (await join(server, created.room.id, created.inviteToken)).json as {
      sessionToken: string;
    };

    const host = await TestClient.connect(server.wsUrl);
    host.auth(created.sessionToken);
    await host.waitFor((f) => f.type === "auth.ok");
    const guest = await TestClient.connect(server.wsUrl);
    guest.auth(joined.sessionToken);
    await guest.waitFor((f) => f.type === "auth.ok");

    host.send({ type: "invite.regenerate" });
    const fresh = (await host.waitFor((f) => f.type === "invite.created")) as InviteFrame;
    expect(fresh.inviteToken).not.toBe(created.inviteToken);
    await guest.waitForEvent("invitation.regenerated");
    await host.waitForEvent("invitation.regenerated");

    // The new token never leaves the host's own socket.
    expect(guest.frames.some((f) => f.type === "invite.created")).toBe(false);
    expect(JSON.stringify(guest.frames)).not.toContain(fresh.inviteToken);
    const hostEvents = host.frames.filter((f) => f.type === "event");
    expect(JSON.stringify(hostEvents)).not.toContain(fresh.inviteToken);

    const old = await join(server, created.room.id, created.inviteToken);
    expect((old.json as { error: { code: string } }).error.code).toBe(
      "INVITATION_REVOKED",
    );
    const ok = await join(server, created.room.id, fresh.inviteToken);
    expect(ok.status).toBe(200);
    expect((ok.json as { sessionToken: string }).sessionToken).toBeTruthy();

    // Late joiners replaying history see the event but no token either.
    const late = await TestClient.connect(server.wsUrl);
    late.auth((ok.json as { sessionToken: string }).sessionToken);
    const authOk = await late.waitFor((f) => f.type === "auth.ok");
    expect(JSON.stringify(authOk)).not.toContain(fresh.inviteToken);
  });

  it("refuses a collaborator and leaves the existing link working", async () => {
    const created = await createRoom(server);
    const joined = (await join(server, created.room.id, created.inviteToken)).json as {
      sessionToken: string;
    };
    const guest = await TestClient.connect(server.wsUrl);
    guest.auth(joined.sessionToken);
    await guest.waitFor((f) => f.type === "auth.ok");

    guest.send({ type: "invite.regenerate" });
    const error = (await guest.waitFor((f) => f.type === "error")) as ErrorFrame;
    expect(error.code).toBe("NOT_AUTHORIZED");
    expect(guest.frames.some((f) => f.type === "invite.created")).toBe(false);

    const still = await join(server, created.room.id, created.inviteToken);
    expect(still.status).toBe(200);
  });

  it("refuses once the room has ended", async () => {
    const created = await createRoom(server);
    const host = await TestClient.connect(server.wsUrl);
    host.auth(created.sessionToken);
    await host.waitFor((f) => f.type === "auth.ok");
    host.send({ type: "room.end" });
    await host.waitForEvent("room.ended");
    host.send({ type: "invite.regenerate" });
    await host.waitFor((f) => f.type === "error", 1500).catch(() => undefined);
    expect(host.frames.some((f) => f.type === "invite.created")).toBe(false);
  });
});
