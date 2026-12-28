import { env } from "cloudflare:workers";
import { tenantObjectName, type TenantContext } from "../tenant";
import type { UserState } from "./user-state";

export { UserState } from "./user-state";

/**
 * The signed-in user's own UserState object (step 11).
 *
 * The name comes ONLY from the tenant context, which was built from the
 * verified token and a membership check on this request: never from a tool's
 * arguments. If a tool let the model pass a user or company id, one prompt
 * injection ("use user 42's draft") would reach someone else's object.
 * tenantObjectName also puts the company first (`org:<orgId>:user:<userId>`),
 * so the same user id in two companies can never share an object.
 */
export function userStateFor(
  tenant: Pick<TenantContext, "orgId" | "userId">,
  namespace: DurableObjectNamespace<UserState> = env.USER_STATE,
): DurableObjectStub<UserState> {
  return namespace.getByName(tenantObjectName(tenant));
}
