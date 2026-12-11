import test from "node:test";
import assert from "node:assert/strict";
import { assertTenantPrincipal, mapBetterAuthRole, requireRole } from "../src/tenant";

test("maps Better Auth organization owner and admin to manager", () => {
  assert.equal(mapBetterAuthRole("owner"), "manager");
  assert.equal(mapBetterAuthRole("admin"), "manager");
});

test("maps Better Auth member to staff", () => {
  assert.equal(mapBetterAuthRole("member"), "staff");
  assert.equal(mapBetterAuthRole("member,custom-auditor"), "staff");
  assert.equal(mapBetterAuthRole("member,admin"), "manager");
});

test("rejects unknown Better Auth roles", () => {
  assert.throws(() => mapBetterAuthRole("billing"), /FORBIDDEN/);
});

test("accepts a valid manager principal", () => {
  const principal = { userId: "user-1", companyId: "company-1", role: "manager" as const };
  assert.equal(assertTenantPrincipal(principal), principal);
  assert.doesNotThrow(() => requireRole(principal, ["manager"]));
});

test("accepts a valid staff principal for staff actions", () => {
  const principal = { userId: "user-2", companyId: "company-2", role: "staff" as const };
  assert.doesNotThrow(() => requireRole(principal, ["staff", "manager"]));
});

test("rejects a principal without verified identity or company", () => {
  assert.throws(
    () => assertTenantPrincipal({ userId: "", companyId: "company-1", role: "staff" }),
    /UNAUTHENTICATED/,
  );
  assert.throws(
    () => assertTenantPrincipal({ userId: "user-1", companyId: "", role: "staff" }),
    /UNAUTHENTICATED/,
  );
});

test("rejects unknown principal roles", () => {
  assert.throws(
    () => assertTenantPrincipal({
      userId: "user-1",
      companyId: "company-1",
      role: "owner",
    } as never),
    /FORBIDDEN/,
  );
});

test("denies staff from manager-only operations", () => {
  const staff = { userId: "user-2", companyId: "company-2", role: "staff" as const };
  assert.throws(() => requireRole(staff, ["manager"]), /FORBIDDEN/);
});
