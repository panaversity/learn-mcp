import { describe, expect, it } from "vitest";
import {
  CallbackUrlRefused,
  checkCallbackUrl,
  isSpecialUseAddress,
  sendWebhook,
  signWebhook,
  verifyEndpoint,
  type WebhookDeps,
} from "../../src/events/webhook";

// Step 15, prompt 4: the webhook checks we do ourselves (no reliance on the
// platform to block internal addresses), the signature, and sending. No
// network: fetch and DNS are fakes.

const SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";

function fakeDeps(options: { addresses?: string[]; respond?: (req: Request) => Response | Promise<Response> } = {}) {
  const calls: Request[] = [];
  const deps: WebhookDeps = {
    resolve: async () => options.addresses ?? ["93.184.215.14"],
    now: () => 1614265330_000,
    fetch: async (input, init) => {
      const req = new Request(input as string, init);
      calls.push(req);
      return options.respond ? options.respond(req) : new Response("ok");
    },
  };
  return { deps, calls };
}

describe("webhook URL checks", () => {
  it("accepts a public https URL", () => {
    expect(checkCallbackUrl("https://hooks.example.com/mcp/events").hostname).toBe("hooks.example.com");
  });

  it.each([
    ["http://hooks.example.com/x", /https/],
    ["https://user:pw@hooks.example.com/x", /user name or password/],
    ["https://hooks.example.com:8443/x", /443/],
    ["https://localhost/x", /public/],
    ["https://printer.local/x", /not a public name/],
    ["https://metadata.internal/x", /not a public name/],
    ["https://intranet/x", /full public host name/],
    ["https://127.0.0.1/x", /private or reserved/],
    ["https://10.1.2.3/x", /private or reserved/],
    ["https://169.254.169.254/latest/meta-data", /private or reserved/],
    ["https://[::1]/x", /private or reserved/],
    ["https://[::ffff:192.168.1.1]/x", /private or reserved/],
    ["not a url", /valid URL/],
  ])("refuses %s", (url, reason) => {
    expect(() => checkCallbackUrl(url)).toThrow(CallbackUrlRefused);
    expect(() => checkCallbackUrl(url)).toThrow(reason);
  });

  it("knows the special-use address ranges, and lets public ones through", () => {
    for (const ip of ["0.0.0.0", "10.0.0.1", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.168.0.1", "198.18.0.1", "224.0.0.1", "255.255.255.255", "::", "::1", "fc00::1", "fd12:3456::1", "fe80::1", "ff02::1", "2001:db8::1", "64:ff9b::a00:1", "::ffff:10.0.0.1", "2002::1", "not-an-ip"]) {
      expect(isSpecialUseAddress(ip), ip).toBe(true);
    }
    for (const ip of ["93.184.215.14", "1.1.1.1", "172.32.0.1", "8.8.8.8", "2606:4700:4700::1111", "2a00:1450:4001::200e"]) {
      expect(isSpecialUseAddress(ip), ip).toBe(false);
    }
  });
});

describe("signing", () => {
  it("matches the Standard Webhooks test vector", async () => {
    const sig = await signWebhook(SECRET, "msg_p5jXN8AQM9LWM0D4loKWxJek", 1614265330, '{"test": 2432232314}');
    expect(sig).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });
});

describe("sending", () => {
  const target = { url: "https://hooks.example.com/events", secret: SECRET, subscriptionId: "sub_1" };

  it("POSTs a signed body with the webhook headers, and never follows a redirect", async () => {
    const { deps, calls } = fakeDeps();
    const sent = await sendWebhook(target, "msg_abc", { eventId: "abc", name: "order.created" }, deps);
    expect(sent.ok).toBe(true);
    const req = calls[0]!;
    expect(req.method).toBe("POST");
    expect(req.redirect).toBe("manual");
    expect(req.headers.get("webhook-id")).toBe("msg_abc");
    expect(req.headers.get("webhook-timestamp")).toBe("1614265330");
    expect(req.headers.get("x-mcp-subscription-id")).toBe("sub_1");
    const body = await req.text();
    expect(req.headers.get("webhook-signature")).toBe(await signWebhook(SECRET, "msg_abc", 1614265330, body));
  });

  it("refuses to send when the host now resolves to a private address (checked at send time)", async () => {
    const { deps, calls } = fakeDeps({ addresses: ["93.184.215.14", "10.0.0.5"] });
    const sent = await sendWebhook(target, "msg_abc", {}, deps);
    expect(sent).toMatchObject({ ok: false, retryable: false });
    expect(calls).toHaveLength(0);
  });

  it("treats a redirect as a failure, 410 as gone, and 5xx as worth retrying", async () => {
    const redirect = await sendWebhook(target, "m", {}, fakeDeps({ respond: () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } }) }).deps);
    expect(redirect).toMatchObject({ ok: false, retryable: false, reason: "redirect_not_followed" });
    expect(await sendWebhook(target, "m", {}, fakeDeps({ respond: () => new Response(null, { status: 410 }) }).deps)).toMatchObject({ ok: false, gone: true });
    expect(await sendWebhook(target, "m", {}, fakeDeps({ respond: () => new Response(null, { status: 503 }) }).deps)).toMatchObject({ ok: false, retryable: true });
    expect(await sendWebhook(target, "m", {}, fakeDeps({ respond: () => new Response(null, { status: 404 }) }).deps)).toMatchObject({ ok: false, retryable: false });
  });

  it("verifies an endpoint only if it echoes the challenge", async () => {
    const echo = fakeDeps({ respond: async (req) => Response.json({ challenge: ((await req.json()) as { challenge: string }).challenge }) });
    expect(await verifyEndpoint(target, echo.deps)).toEqual({ ok: true });
    const wrong = fakeDeps({ respond: () => Response.json({ challenge: "something else" }) });
    expect(await verifyEndpoint(target, wrong.deps)).toEqual({ ok: false, reason: "challenge_failed" });
    const plain = fakeDeps({ respond: () => new Response("ok") });
    expect(await verifyEndpoint(target, plain.deps)).toEqual({ ok: false, reason: "challenge_failed" });
  });
});
