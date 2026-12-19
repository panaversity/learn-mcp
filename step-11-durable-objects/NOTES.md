https://learn-mcp-step-11.bashartc14.workers.dev/mcp

# Step 11 - Per-User State with Durable Objects

## What this step added
- A `UserState` Durable Object, one per signed-in user, named `org:<orgId>:user:<userId>:state` from the verified token (never from tool input).
- Draft order tools: `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft`.
- A per-user rate limit of 20 write-tool calls per minute, checked at the start of every write tool, with a `RATE_LIMITED` error that says when to retry.
- An alarm that clears a draft left untouched for 24 hours.
- `submit_draft` reuses `create_order`'s logic and clears the draft only after the order is saved; a retry returns the saved order instead of creating a duplicate.

## Testing
- Deployed as `learn-mcp-step-11` with its own D1, KV, Hyperdrive and Durable Object namespace.
- Checked in Claude: product search, draft built over several messages, submit, and the rate-limit error.

## Reflection
- What I learned: what a Durable Object is and when to use it: exact per-user state for a draft and a rate limit, with its own storage, a name from the verified user, and an alarm for clean-up.
- What was hard and how I got past it: seeing why Workers KV was not safe for the rate limit and where the draft should live; I got past it by planning first, reading the Durable Objects docs, and proving the limit with a test of truly simultaneous calls.
- What I will learn next on my own: how Queues and Workflows reuse the same per-tenant pattern for background work.
