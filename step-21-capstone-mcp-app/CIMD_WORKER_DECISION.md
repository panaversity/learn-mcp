# Cloudflare Workers CIMD transport decision

**Status: BLOCKED — do not enable CIMD in production yet.**

## Required security contract

Better Auth's CIMD plugin requires a `fetchClientMetadataResource(input, init)` transport for both the Client ID Metadata Document and discovery-owned resources such as `jwks_uri`. The transport must:

1. Parse and require an HTTPS URL before network activity.
2. Resolve the hostname exactly once.
3. Reject the request if any resolved address is special-use / non-public under RFC 6890.
4. Connect to one of the approved addresses without resolving the hostname again.
5. Preserve the original hostname for TLS SNI and certificate verification.
6. Refuse redirects and honor the request method, headers, and abort signal.

A DNS pre-check followed by standard `fetch()` is explicitly unsafe: Fetch does not expose or pin the connected peer, so it can resolve the hostname again and permit DNS rebinding.

## Why this repository does not ship a fake Worker transport

Cloudflare Workers standard Fetch does not expose a peer-IP pinning primitive. Workers TCP sockets expose `connect()` and TLS, but Cloudflare documents TCP sockets as a general TCP API and directs HTTP/HTTPS requests on ports 80/443 to Fetch. The socket API's TLS hostname option is not a documented end-to-end HTTP transport contract for safely implementing this CIMD boundary. A hand-built HTTP/1.1-over-TCP implementation would also need robust TLS SNI/certificate validation, HTTP framing, connection lifecycle, abort handling, bounded streaming, and strict redirect handling. It is not safe to claim that implementation without runtime integration tests against the production Workers edge.

Consequently:
- Do not import `@better-auth/cimd/node` into this Worker.
- Do not add a DNS lookup followed by `fetch()`.
- Do not enable unauthenticated Dynamic Client Registration as a workaround.
- Do not claim Claude/ChatGPT CIMD OAuth compatibility or production readiness.
- Keep the existing OAuth route protected; keep deployment and live-client validation blocked until the transport is supplied and independently reviewed.

## Safe completion paths

Choose one of these before enabling CIMD:

1. **Use an independently operated egress service** that implements the complete pinned-IP HTTPS transport and exposes a narrowly scoped authenticated interface to this Worker. Review its network policy, TLS verification, redirect behavior, timeouts, body limits, logs, and availability. The Worker must authenticate to that service; no public unauthenticated proxy.
2. **Move the authorization server/CIMD fetch boundary** to a runtime with a supported, testable pinned-address HTTPS client, while keeping the MCP resource server on Workers if desired.
3. **Wait for a supported Cloudflare runtime primitive** that guarantees address pinning and original-host TLS verification for HTTPS requests, then implement and test the adapter.

## Acceptance tests required before release

- HTTPS-only; reject credentials, fragments, invalid ports, and non-HTTPS schemes.
- Reject loopback, private, link-local, multicast, documentation, reserved, IPv4-mapped IPv6, and any mixed DNS answer containing a forbidden address.
- Prove the actual connected peer is one of the exact validated addresses; prove no second DNS lookup occurs.
- Verify TLS SNI and certificate hostname against the original URL host, not the pinned IP.
- Reject every redirect (including relative and cross-origin).
- Support only GET and HEAD; honor headers and AbortSignal.
- Enforce the Better Auth plugin's metadata/JWKS streaming limits and timeout.
- Test DNS rebinding, DNS answer changes, aborts, slow streams, malformed headers, and connection failures.
- Run integration tests on the deployed Workers edge, not only local `wrangler dev`.

## References

- Better Auth CIMD security boundary: https://better-auth.com/docs/plugins/cimd
- Better Auth MCP setup: https://better-auth.com/docs/plugins/mcp
- Cloudflare Workers TCP sockets: https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/
- Cloudflare workerd TLS hostname issue (runtime behavior must be verified on edge): https://github.com/cloudflare/workerd/issues/6903

This decision is intentionally fail-closed. It records an unresolved platform/security requirement rather than pretending an unsafe implementation is complete.
