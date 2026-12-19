import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { noteScope, saveNote, loadNote, listNoteKeys, deleteNote } from "../src/notes";
import { isAdminRole } from "../src/company";
import { isSpecialUseAddress } from "../src/cimd-fetch";

describe("the /mcp endpoint", () => {
  it("answers 401 with a discovery header when there is no token", async () => {
    const res = await exports.default.fetch("https://example.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("resource_metadata");
  });

  it("answers 404 on paths that do not exist", async () => {
    const res = await exports.default.fetch("https://example.com/nothing-here");
    expect(res.status).toBe(404);
  });
});

describe("notes are per user", () => {
  const alice = noteScope("org-1", "alice");
  const bob = noteScope("org-1", "bob");
  const aliceInOtherCompany = noteScope("org-2", "alice");

  it("one user cannot read, list or delete another user's note", async () => {
    const note = { id: "n1", text: "Alice's secret", createdAt: new Date().toISOString() };
    await saveNote(env.NOTES, alice, note);

    expect(await loadNote(env.NOTES, alice, "n1")).not.toBeNull();
    expect(await loadNote(env.NOTES, bob, "n1")).toBeNull();
    expect(await loadNote(env.NOTES, aliceInOtherCompany, "n1")).toBeNull();
    expect(await listNoteKeys(env.NOTES, bob)).toEqual([]);

    await deleteNote(env.NOTES, bob, "n1");
    expect(await loadNote(env.NOTES, alice, "n1")).not.toBeNull();

    await deleteNote(env.NOTES, alice, "n1");
    expect(await loadNote(env.NOTES, alice, "n1")).toBeNull();
  });
});

describe("roles", () => {
  it("only admins and owners count as admins", () => {
    expect(isAdminRole("admin")).toBe(true);
    expect(isAdminRole("owner")).toBe(true);
    expect(isAdminRole("member")).toBe(false);
    expect(isAdminRole("")).toBe(false);
  });
});

describe("the CIMD fetcher refuses private addresses", () => {
  it("blocks private, loopback, link-local and unparseable addresses", () => {
    for (const a of ["10.0.0.1", "127.0.0.1", "192.168.1.1", "172.16.0.1", "169.254.169.254", "::1", "fe80::1", "fc00::1", "::ffff:10.0.0.1", "not-an-ip"]) {
      expect(isSpecialUseAddress(a), a).toBe(true);
    }
  });
  it("allows public addresses", () => {
    for (const a of ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"]) {
      expect(isSpecialUseAddress(a), a).toBe(false);
    }
  });
});