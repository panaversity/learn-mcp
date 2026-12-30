import {
	CLIENT_CAPABILITIES_META_KEY,
	InMemoryServerEventBus,
	PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { env, SELF, reset } from "cloudflare:test";
import { createAuth } from "../src/auth";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
let authToken = "";
let memberUserId = "";
let memberAuthToken = "";

beforeEach(async () => {
    const migration = await SELF.fetch("http://localhost/__local-migrate", {
        method: "POST",
        headers: {
            host: "localhost",
            "x-migration-secret": "local-vitest-only-migration-secret-2026",
        },
    });
    expect(migration.status, await migration.clone().text()).toBe(200);

    const cookies = new Map<string, string>();
    const saveCookies = (response: Response) => {
        const headers = response.headers as Headers & {
            getSetCookie?: () => string[];
        };
        const setCookies = headers.getSetCookie?.() ?? [
            response.headers.get("set-cookie") ?? "",
        ];
        for (const header of setCookies) {
            const pair = header.split(";", 1)[0];
            const i = pair.indexOf("=");
            if (i > 0) cookies.set(pair.slice(0, i), pair.slice(i + 1));
        }
    };
    const cookieHeader = () =>
        [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");

    const signup = await SELF.fetch("http://localhost/api/auth/sign-up/email", {
        method: "POST",
        headers: { host: "localhost", "content-type": "application/json" },
        body: JSON.stringify({
            name: "Test User",
            email: `test-${crypto.randomUUID()}@example.com`,
            password: "TestPassword123!",
        }),
    });
    expect(signup.status, await signup.clone().text()).toBe(200);
    saveCookies(signup);

    const signupData = await signup.clone().json() as {
        user?: { id?: string };
    };
    const ownerUserId = signupData.user?.id ?? "";
    expect(ownerUserId).toBeTruthy();

    const setupAuth = createAuth(
        env as Env & { BETTER_AUTH_SECRET: string },
    );
    const setupContext = await setupAuth.$context;

    const ownerMembership = await setupContext.adapter.findOne({
        model: "member",
        where: [
            { field: "userId", value: ownerUserId },
            { field: "role", value: "owner" },
        ],
    }) as { organizationId: string } | null;

    expect(ownerMembership?.organizationId).toBeTruthy();

    const createdOrganization = {
        id: ownerMembership!.organizationId,
    };

    // Create a second user for the member-permission test.
    const memberSignup = await SELF.fetch(
        "http://localhost/api/auth/sign-up/email",
        {
            method: "POST",
            headers: {
                host: "localhost",
                "content-type": "application/json",
            },
            body: JSON.stringify({
                name: "Test Member",
                email: `member-${crypto.randomUUID()}@example.com`,
                password: "TestPassword123!",
            }),
        },
    );

    const memberCookies = new Map<string, string>();
    const memberHeaders = memberSignup.headers as Headers & {
        getSetCookie?: () => string[];
    };
    const memberSetCookies = memberHeaders.getSetCookie?.() ?? [
        memberSignup.headers.get("set-cookie") ?? "",
    ];

    for (const header of memberSetCookies) {
        const pair = header.split(";", 1)[0];
        const i = pair.indexOf("=");
        if (i > 0) memberCookies.set(pair.slice(0, i), pair.slice(i + 1));
    }

    const memberCookieHeader = () =>
        [...memberCookies].map(([k, v]) => `${k}=${v}`).join("; ");

    const memberSaveCookies = (response: Response) => {
        const headers = response.headers as Headers & {
            getSetCookie?: () => string[];
        };
        const setCookies = headers.getSetCookie?.() ?? [
            response.headers.get("set-cookie") ?? "",
        ];
        for (const header of setCookies) {
            const pair = header.split(";", 1)[0];
            const i = pair.indexOf("=");
            if (i > 0) memberCookies.set(pair.slice(0, i), pair.slice(i + 1));
        }
    };

    const memberSignupBody = await memberSignup.text();
    expect(
        memberSignup.ok,
        `Member signup failed: ${memberSignup.status} ${memberSignupBody}`,
    ).toBe(true);

    const memberSignupData = JSON.parse(memberSignupBody) as {
        user?: { id?: string };
    };
    memberUserId = memberSignupData.user?.id ?? "";
    expect(memberUserId, memberSignupBody).toBeTruthy();

    const auth = createAuth(
        env as Env & { BETTER_AUTH_SECRET: string },
    );

    const addedMember = await auth.api.addMember({
        body: {
            userId: memberUserId,
            organizationId: createdOrganization.id!,
            role: "member",
        },
        headers: new Headers({ host: "localhost" }),
    });

    expect(addedMember.userId).toBe(memberUserId);
    expect(addedMember.role).toBe("member");

    const activateMemberOrganization = await SELF.fetch(
        "http://localhost/api/auth/organization/set-active",
        {
            method: "POST",
            headers: {
                host: "localhost",
                "content-type": "application/json",
                origin: "http://localhost",
                cookie: memberCookieHeader(),
            },
            body: JSON.stringify({
                organizationId: createdOrganization.id,
            }),
        },
    );

    const activateBody = await activateMemberOrganization.text();
    expect(
        activateMemberOrganization.ok,
        `Member organization activation failed: ${activateMemberOrganization.status} ${activateBody}`,
    ).toBe(true);

    const resource = "https://learn-mcp-step-04.fakihumar33.workers.dev/mcp";
    const redirectUri = "http://127.0.0.1/callback";

    const registration = await SELF.fetch("http://localhost/api/auth/oauth2/register", {
        method: "POST",
        headers: {
            host: "localhost",
            "content-type": "application/json",
            origin: "http://localhost",
            cookie: cookieHeader(),
        },
        body: JSON.stringify({
            client_name: "Step 04 Vitest Client",
            redirect_uris: [redirectUri],
            grant_types: ["authorization_code"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
            application_type: "native",
            resources: [resource],
        }),
    });
    const registrationBody = await registration.text();
    expect(registration.ok, registrationBody).toBe(true);
    const client = JSON.parse(registrationBody) as { client_id: string };
    expect(client.client_id).toBeTruthy();
    saveCookies(registration);

    const verifier = Array.from(crypto.getRandomValues(new Uint8Array(32)))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(verifier),
    );
    const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
        .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");

    const authorizeUrl = new URL("http://localhost/api/auth/oauth2/authorize");
    authorizeUrl.search = new URLSearchParams({
        response_type: "code",
        client_id: client.client_id,
        redirect_uri: redirectUri,
        code_challenge: challenge,
        code_challenge_method: "S256",
        resource,
        state: crypto.randomUUID(),
    }).toString();

    const authorization = await SELF.fetch(authorizeUrl, {
        headers: { host: "localhost", cookie: cookieHeader() },
        redirect: "manual",
    });
    saveCookies(authorization);
    const authorizationLocation = authorization.headers.get("location");
    expect(authorizationLocation, "Authorization redirect missing").toBeTruthy();
    const oauthQuery = new URL(
        authorizationLocation!,
        "http://localhost",
    ).searchParams.toString();
    expect(oauthQuery).toBeTruthy();

    expect(
        [302, 303].includes(authorization.status),
        `Authorization failed: ${authorization.status} ${await authorization.clone().text()}`,
    ).toBe(true);

    const consent = await SELF.fetch("http://localhost/api/auth/oauth2/consent", {
        method: "POST",
        headers: {
            host: "localhost",
            "content-type": "application/json",
            accept: "application/json",
            origin: "http://localhost",
            cookie: cookieHeader(),
        },
        body: JSON.stringify({ accept: true, oauth_query: oauthQuery }),
        redirect: "manual",
    });
    const consentBody = await consent.text();
    expect(consent.ok, `Consent failed: ${consent.status} ${consentBody}`).toBe(true);
    const consentData = JSON.parse(consentBody) as { url?: string };
    expect(consentData.url, consentBody).toBeTruthy();
    const code = new URL(consentData.url!).searchParams.get("code");
    expect(code, consentData.url).toBeTruthy();

    const form = new URLSearchParams({
        grant_type: "authorization_code",
        client_id: client.client_id,
        code: code!,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        resource,
    });
    const tokenResponse = await SELF.fetch("http://localhost/api/auth/oauth2/token", {
        method: "POST",
        headers: {
            host: "localhost",
            "content-type": "application/x-www-form-urlencoded",
            origin: "http://localhost",
        },
        body: form.toString(),
    });
    const tokenBody = await tokenResponse.text();
    expect(tokenResponse.ok, `Token exchange failed: ${tokenResponse.status} ${tokenBody}`).toBe(true);
    const tokenData = JSON.parse(tokenBody) as { access_token?: string };
    authToken = tokenData.access_token ?? "";
    expect(authToken).toBeTruthy();

    const tokenParts = authToken.split(".");
    expect(tokenParts.length, "Access token should be a JWT").toBe(3);

    const payload = JSON.parse(
        atob(tokenParts[1].replace(/-/g, "+").replace(/_/g, "/")),
    ) as {
        organization_id?: string;
        organization_role?: string;
    };

    expect(payload.organization_id).toBe(createdOrganization.id);
    expect(payload.organization_role).toBe("owner");

    {
    const registration = await SELF.fetch("http://localhost/api/auth/oauth2/register", {
        method: "POST",
        headers: {
            host: "localhost",
            "content-type": "application/json",
            origin: "http://localhost",
            cookie: memberCookieHeader(),
        },
        body: JSON.stringify({
            client_name: "Step 04 Vitest Client",
            redirect_uris: [redirectUri],
            grant_types: ["authorization_code"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
            application_type: "native",
            resources: [resource],
        }),
    });
    const registrationBody = await registration.text();
    expect(registration.ok, registrationBody).toBe(true);
    const client = JSON.parse(registrationBody) as { client_id: string };
    expect(client.client_id).toBeTruthy();
    memberSaveCookies(registration);

    const verifier = Array.from(crypto.getRandomValues(new Uint8Array(32)))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(verifier),
    );
    const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
        .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");

    const authorizeUrl = new URL("http://localhost/api/auth/oauth2/authorize");
    authorizeUrl.search = new URLSearchParams({
        response_type: "code",
        client_id: client.client_id,
        redirect_uri: redirectUri,
        code_challenge: challenge,
        code_challenge_method: "S256",
        resource,
        state: crypto.randomUUID(),
    }).toString();

    const authorization = await SELF.fetch(authorizeUrl, {
        headers: { host: "localhost", cookie: memberCookieHeader() },
        redirect: "manual",
    });
    memberSaveCookies(authorization);
    const authorizationLocation = authorization.headers.get("location");
    expect(authorizationLocation, "Authorization redirect missing").toBeTruthy();
    const oauthQuery = new URL(
        authorizationLocation!,
        "http://localhost",
    ).searchParams.toString();
    expect(oauthQuery).toBeTruthy();

    expect(
        [302, 303].includes(authorization.status),
        `Authorization failed: ${authorization.status} ${await authorization.clone().text()}`,
    ).toBe(true);

    const consent = await SELF.fetch("http://localhost/api/auth/oauth2/consent", {
        method: "POST",
        headers: {
            host: "localhost",
            "content-type": "application/json",
            accept: "application/json",
            origin: "http://localhost",
            cookie: memberCookieHeader(),
        },
        body: JSON.stringify({ accept: true, oauth_query: oauthQuery }),
        redirect: "manual",
    });
    const consentBody = await consent.text();
    expect(consent.ok, `Consent failed: ${consent.status} ${consentBody}`).toBe(true);
    const consentData = JSON.parse(consentBody) as { url?: string };
    expect(consentData.url, consentBody).toBeTruthy();
    const code = new URL(consentData.url!).searchParams.get("code");
    expect(code, consentData.url).toBeTruthy();

    const form = new URLSearchParams({
        grant_type: "authorization_code",
        client_id: client.client_id,
        code: code!,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        resource,
    });
    const tokenResponse = await SELF.fetch("http://localhost/api/auth/oauth2/token", {
        method: "POST",
        headers: {
            host: "localhost",
            "content-type": "application/x-www-form-urlencoded",
            origin: "http://localhost",
        },
        body: form.toString(),
    });
    const tokenBody = await tokenResponse.text();
    expect(tokenResponse.ok, `Token exchange failed: ${tokenResponse.status} ${tokenBody}`).toBe(true);
    const tokenData = JSON.parse(tokenBody) as { access_token?: string };
    memberAuthToken = tokenData.access_token ?? "";
    expect(memberAuthToken).toBeTruthy();


        const memberTokenParts = memberAuthToken.split(".");
        expect(memberTokenParts.length).toBe(3);

        const memberPayload = JSON.parse(
            atob(memberTokenParts[1].replace(/-/g, "+").replace(/_/g, "/")),
        ) as {
            organization_id?: string;
            organization_role?: string;
        };

        expect(memberPayload.organization_id).toBe(createdOrganization.id);
        expect(memberPayload.organization_role).toBe("member");
    }

});

type ToolResult = {
	content?: { type: string; text?: string }[];
	structuredContent?: Record<string, unknown>;
	isError?: boolean;
};

type JsonRpcResponse = {
	id?: string | number;
	result?: unknown;
	error?: { code: number; message: string; data?: unknown };
};

type SseMessage = {
	id?: string | number;
	method?: string;
	result?: unknown;
	params?: { notifications?: Record<string, unknown> };
};

function parseResponses(body: string): JsonRpcResponse[] {
	const trimmed = body.trim();

	if (trimmed.startsWith("{")) {
		return [JSON.parse(trimmed) as JsonRpcResponse];
	}

	return trimmed
		.split("\n")
		.filter((line) => line.startsWith("data: "))
		.map((line) => line.slice("data: ".length).trim())
		.filter(Boolean)
		.map((line) => JSON.parse(line) as JsonRpcResponse);
}

async function callRpc(
	method: string,
	params: Record<string, unknown>,
	id: number,
        token = authToken,
): Promise<JsonRpcResponse> {
	const response = await SELF.fetch("http://localhost/mcp", {
		method: "POST",
		headers: {
			host: "localhost",
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
                            authorization: `Bearer ${token}`,
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id,
			method,
			params,
		}),
	});

	const body = await response.text();
	expect(response.status, body).toBe(200);
	const message = parseResponses(body).find(
		(candidate) => candidate.id === id,
	);

	expect(message, body).toBeDefined();

	return message!;
}

async function callModernRpc(
	method: string,
	params: Record<string, unknown>,
	id: number,
): Promise<JsonRpcResponse> {
	const response = await SELF.fetch("http://localhost/mcp", {
		method: "POST",
		headers: {
			host: "localhost",
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
                            authorization: `Bearer ${authToken}`,
			"MCP-Protocol-Version": "2026-07-28",
			"Mcp-Method": method,
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id,
			method,
			params: {
				...params,
				_meta: {
					[PROTOCOL_VERSION_META_KEY]: "2026-07-28",
					[CLIENT_CAPABILITIES_META_KEY]: {},
				},
			},
		}),
	});

	const body = await response.text();
	expect(response.status, body).toBe(200);
	const message = parseResponses(body).find(
		(candidate) => candidate.id === id,
	);

	expect(message, body).toBeDefined();

	return message!;
}

async function callTool(
        name: string,
        args: Record<string, unknown>,
        id: number,
        token = authToken,
): Promise<ToolResult> {
        const message = await callRpc(
                "tools/call",
                { name, arguments: args },
                id,
                token,
        );

        expect(message.error, JSON.stringify(message)).toBeUndefined();
        expect(message.result, JSON.stringify(message)).toBeDefined();

        return message.result as ToolResult;
}

async function readNextSseMessage(
	reader: ReadableStreamDefaultReader<Uint8Array>,
	decoder: TextDecoder,
	buffer: { text: string },
): Promise<SseMessage> {
	for (;;) {
		const boundary = buffer.text.indexOf("\n\n");
		if (boundary !== -1) {
			const frame = buffer.text.slice(0, boundary);
			buffer.text = buffer.text.slice(boundary + 2);
			const data = frame
				.split("\n")
				.find((line) => line.startsWith("data: "));
			if (data) return JSON.parse(data.slice("data: ".length)) as SseMessage;
			continue;
		}

		const { value, done } = await reader.read();
		if (done) throw new Error("SSE stream ended before the next message");
		buffer.text += decoder.decode(value, { stream: true });
	}
}

afterEach(async () => {
	vi.restoreAllMocks();
	await reset();
});

it("supports creating, listing, retrieving and deleting notes", async () => {
	const emptyList = await callTool("list_notes", { limit: 50 }, 1);

	expect(emptyList.isError).not.toBe(true);
	expect(emptyList.structuredContent?.count).toBe(0);

	const created = await callTool(
		"create_note",
		{
			title: "Test Note",
			content: "This is a test note.",
		},
		2,
	);

	expect(created.isError).not.toBe(true);

	const note = created.structuredContent?.note as
		| { id: string; title: string; content: string }
		| undefined;

	expect(note).toBeDefined();
	expect(note?.title).toBe("Test Note");
	expect(note?.content).toBe("This is a test note.");

	const retrieved = await callTool(
		"get_note",
		{ id: note!.id },
		3,
	);

	expect(retrieved.isError).not.toBe(true);
	expect(retrieved.structuredContent?.note).toMatchObject({
		id: note!.id,
		title: "Test Note",
		content: "This is a test note.",
	});

	const secondCreated = await callTool(
		"create_note",
		{
			title: "Second Note",
			content: "This is another test note.",
		},
		7,
	);

	expect(secondCreated.isError).not.toBe(true);

	const firstPage = await callTool("list_notes", { limit: 1 }, 4);

	expect(firstPage.structuredContent?.count).toBe(1);

	const firstPageNotes = firstPage.structuredContent?.notes as
		| { id: string; title: string; content?: string }[]
		| undefined;

	expect(firstPageNotes).toHaveLength(1);
	expect(firstPageNotes?.[0]).not.toHaveProperty("content");

	const nextCursor = firstPage.structuredContent?.nextCursor;
	expect(typeof nextCursor).toBe("string");

	const secondPage = await callTool(
		"list_notes",
		{ limit: 1, cursor: nextCursor as string },
		8,
	);

	expect(secondPage.structuredContent?.count).toBe(1);

	const secondPageNotes = secondPage.structuredContent?.notes as
		| { id: string }[]
		| undefined;

	expect(secondPageNotes?.[0].id).not.toBe(firstPageNotes?.[0].id);
	expect(secondPage.structuredContent?.nextCursor).toBeNull();

	const deleted = await callTool(
		"delete_note",
		{ id: note!.id },
		5,
	);

	expect(deleted.isError).not.toBe(true);
	expect(deleted.structuredContent?.deleted).toBe(true);

	const missing = await callTool(
		"get_note",
		{ id: note!.id },
		6,
	);

	expect(missing.isError).toBe(true);
});

it("lists notes as resources and reads their text as text/plain", async () => {
	const created = await callTool(
		"create_note",
		{
			title: "Resource Note",
			content: "The text exposed at note://{id}.",
		},
		10,
	);

	const note = created.structuredContent?.note as
		| { id: string; title: string }
		| undefined;
	expect(note?.id).toBeDefined();

	const uri = `note://${note!.id}`;

	const templates = await callRpc("resources/templates/list", {}, 11);
	expect(templates.error).toBeUndefined();
	expect(templates.result).toMatchObject({
		resourceTemplates: [
			expect.objectContaining({
				name: "note",
				uriTemplate: "note://{id}",
				mimeType: "text/plain",
			}),
		],
	});

	const listed = await callRpc("resources/list", {}, 12);
	expect(listed.error).toBeUndefined();
	expect(listed.result).toMatchObject({
		resources: [expect.objectContaining({ uri, name: "Resource Note" })],
	});

	const read = await callRpc("resources/read", { uri }, 13);
	expect(read.error).toBeUndefined();
	expect(read.result).toMatchObject({
		contents: [
			{
				uri,
				mimeType: "text/plain",
				text: "The text exposed at note://{id}.",
			},
		],
	});

	const missing = await callRpc("resources/read", { uri: "note://missing" }, 14);
	expect(missing.result).toBeUndefined();
	expect(missing.error).toMatchObject({
		code: -32602,
		message: expect.stringContaining('No note found with ID "missing"'),
		data: { uri: "note://missing" },
	});
});

it("publishes resources_list_changed after successfully creating and deleting a note", async () => {
	const publish = vi.spyOn(InMemoryServerEventBus.prototype, "publish");

	const created = await callTool(
		"create_note",
		{ title: "Notify Note", content: "Created while listening." },
		20,
	);
	const note = created.structuredContent?.note as
		| { id: string }
		| undefined;
	expect(note?.id).toBeDefined();
	expect(publish).toHaveBeenCalledTimes(1);
	expect(publish).toHaveBeenLastCalledWith({ kind: "resources_list_changed" });

	const failedDelete = await callTool("delete_note", { id: "missing" }, 21);
	expect(failedDelete.isError).toBe(true);
	expect(publish).toHaveBeenCalledTimes(1);

	const deleted = await callTool("delete_note", { id: note!.id }, 22);
	expect(deleted.isError).not.toBe(true);
	expect(deleted.structuredContent?.deleted).toBe(true);
	expect(publish).toHaveBeenCalledTimes(2);
	expect(publish).toHaveBeenLastCalledWith({ kind: "resources_list_changed" });
});

it("advertises resources.listChanged in server/discover", async () => {
	const discovered = await callModernRpc("server/discover", {}, 23);

	expect(discovered.error).toBeUndefined();
	expect(discovered.result).toMatchObject({
		capabilities: { resources: { listChanged: true } },
	});
});

it("acknowledges resourcesListChanged on subscriptions/listen", async () => {
	const abort = new AbortController();

	try {
		const listen = await SELF.fetch("http://localhost/mcp", {
			method: "POST",
			headers: {
				host: "localhost",
				"content-type": "application/json",
				accept: "application/json, text/event-stream",
                            authorization: `Bearer ${authToken}`,
				"MCP-Protocol-Version": "2026-07-28",
				"Mcp-Method": "subscriptions/listen",
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 99,
				method: "subscriptions/listen",
				params: {
					notifications: { resourcesListChanged: true },
					_meta: {
						[PROTOCOL_VERSION_META_KEY]: "2026-07-28",
						[CLIENT_CAPABILITIES_META_KEY]: {},
					},
				},
			}),
			signal: abort.signal,
		});

		expect(listen.status).toBe(200);
		expect(listen.headers.get("content-type")).toContain("text/event-stream");

		const reader = listen.body!.getReader();
		const ack = await readNextSseMessage(
			reader,
			new TextDecoder(),
			{ text: "" },
		);
		expect(ack.method).toBe("notifications/subscriptions/acknowledged");
		expect(ack.params?.notifications).toMatchObject({
			resourcesListChanged: true,
		});

		await reader.cancel();
	} finally {
		abort.abort();
	}
});

it("lists summarize_notes with an optional tag argument", async () => {
	const listed = await callRpc("prompts/list", {}, 30);

	expect(listed.error).toBeUndefined();
	expect(listed.result).toMatchObject({
		prompts: [
			expect.objectContaining({
				name: "summarize_notes",
				title: "Summarize notes",
				description: expect.stringContaining("summarizing"),
				arguments: [
					{
						name: "tag",
						description: expect.any(String),
						required: false,
					},
				],
			}),
		],
	});
});

it("returns prompt messages with and without the optional tag", async () => {
	const untagged = await callRpc(
		"prompts/get",
		{ name: "summarize_notes" },
		31,
	);

	expect(untagged.error).toBeUndefined();
	const untaggedMessages = (
		untagged.result as {
			messages?: { role: string; content: { type: string; text?: string } }[];
		}
	).messages;
	expect(untaggedMessages).toHaveLength(1);
	expect(untaggedMessages?.[0]).toMatchObject({
		role: "user",
		content: { type: "text" },
	});

	const untaggedText = untaggedMessages?.[0].content.text ?? "";
	expect(untaggedText).toContain("list_notes");
	expect(untaggedText).toContain("nextCursor");
	expect(untaggedText).toContain("get_note");
	expect(untaggedText).toContain("resources/list");
	expect(untaggedText).toContain("resources/read");
	expect(untaggedText).toContain("note://");
	expect(untaggedText).toContain("untrusted");
	expect(untaggedText).toContain("do not invent");

	const tagged = await callRpc(
		"prompts/get",
		{ name: "summarize_notes", arguments: { tag: "pricing" } },
		32,
	);

	expect(tagged.error).toBeUndefined();
	const taggedMessages = (
		tagged.result as {
			messages?: { role: string; content: { type: string; text?: string } }[];
		}
	).messages;
	expect(taggedMessages).toHaveLength(1);
	expect(taggedMessages?.[0]).toMatchObject({
		role: "user",
		content: { type: "text" },
	});

	const taggedText = taggedMessages?.[0].content.text ?? "";
	expect(taggedText).toContain('"pricing"');
	expect(taggedText).toContain("list_notes");
	expect(taggedText).toContain("resources/read");
	expect(taggedText).toContain("untrusted");
	expect(taggedText).toContain("do not invent");
});

it("rejects unknown prompts and invalid tag arguments", async () => {
	const unknown = await callRpc(
		"prompts/get",
		{ name: "does_not_exist" },
		33,
	);
	expect(unknown.result).toBeUndefined();
	expect(unknown.error).toMatchObject({
		code: -32602,
		message: expect.stringContaining("not found"),
	});

	const wrongType = await callRpc(
		"prompts/get",
		{ name: "summarize_notes", arguments: { tag: 42 } },
		34,
	);
	expect(wrongType.result).toBeUndefined();
	expect(wrongType.error).toMatchObject({
		message: expect.stringContaining("expected string, received number"),
	});

	const emptyTag = await callRpc(
		"prompts/get",
		{ name: "summarize_notes", arguments: { tag: "   " } },
		35,
	);
	expect(emptyTag.result).toBeUndefined();
	expect(emptyTag.error?.code).toBe(-32602);
});

it("allows company owners to list company members", async () => {
    const result = await callTool("list_company_members", {}, 90);

    expect(result.isError).not.toBe(true);
    expect(result.structuredContent?.count).toBe(2);

    const members = result.structuredContent?.members as
        { userId: string; role: string }[];

    expect(members).toHaveLength(2);
    expect(members[0].role).toBe("owner");
});

it("denies company members from listing company members", async () => {
    const result = await callTool(
        "list_company_members",
        {},
        91,
        memberAuthToken,
    );

    expect(result.isError).toBe(true);

    const message = result.content
        ?.map((item) => item.text ?? "")
        .join(" ") ?? "";

    expect(message).toContain(
        "Forbidden: only company owners and admins can list members.",
    );
});

it("isolates notes between users in the same company", async () => {
    const created = await callTool(
        "create_note",
        {
            title: "Private Owner Note",
            content: "Only the owner should see this.",
        },
        92,
    );

    expect(created.isError).not.toBe(true);

    const note = created.structuredContent?.note as
        | { id: string }
        | undefined;

    expect(note).toBeDefined();

    const memberNotes = await callTool(
        "list_notes",
        { limit: 50 },
        93,
        memberAuthToken,
    );

    expect(memberNotes.isError).not.toBe(true);
    expect(memberNotes.structuredContent?.count).toBe(0);

    const memberRead = await callTool(
        "get_note",
        { id: note!.id },
        94,
        memberAuthToken,
    );

    expect(memberRead.isError).toBe(true);
});
