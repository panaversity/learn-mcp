https://learn-mcp-step-02.asmaserver.workers.dev/mcp

## What I built
A remote MCP server in TypeScript, running as a Cloudflare Worker named `learn-mcp-step-02`. It is served at `/mcp` over Streamable HTTP, built with `createMcpHandler` (from `agents/mcp/server`) and MCP SDK v2 (`@modelcontextprotocol/server` 2.4.0). There is no auth in this step.

The server has six tools:
- `greet` and `get_time`, carried over from step 1.
- `list_notes`: lists saved notes, newest first.
- `get_note`: returns one note by ID. A missing ID returns a recoverable error that tells the model to call `list_notes`.
- `create_note`: saves a note of up to 500 characters and returns its ID.
- `delete_note`: deletes one note by ID, annotated `destructiveHint: true`. A missing ID returns an error and deletes nothing.

Notes are stored in a Workers KV namespace bound as `learn_mcp_step_02_notes`, not in the Worker's memory. Cloudflare can run many copies of the Worker, and memory is not shared between them.

## Files
- `src/index.ts`: the server. The factory builds a new `McpServer` for each request and receives the KV binding as an argument.
- `src/notes.ts`: helpers that save, load, delete and list notes in KV under keys `note:<id>`.
- `wrangler.jsonc`: Worker name `learn-mcp-step-02`, `compatibility_date` 2026-12-01, and the `kv_namespaces` binding.
- `test/stateless.test.ts`: 5 tests.
- `claude.png` and `chatgpt.png`: screenshots of tool selection in Claude and ChatGPT.

## Commands I used
Run from `D:\it course code\gemini cli\hackathon-0\bronze-tier\learn-mcp`:
```
xcopy step-01-hello-world step-02-tool-design /E /I
dir step-01-hello-world
dir step-02-tool-design
```

Run from inside `step-02-tool-design`:
dir src
dir src\notes*
type src\notes.ts
ren notes.ts.ts notes.ts
npm install
npm run test
npx wrangler kv namespace create learn-mcp-step-02-notes
npx wrangler deploy
curl -X POST https://learn-mcp-step-02.asmaserver.workers.dev/mcp -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" -d "{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}"
## Steps I followed
1. Copied the step 1 code into `step-02-tool-design/` with `xcopy`, left out `README.md`, `NOTES.md`, `node_modules`, `.wrangler` and `.dev.vars`.
2. Renamed the Worker in `wrangler.jsonc` and `package.json` to `learn-mcp-step-02`, and the server name in `src/index.ts` to `learn-mcp-step-02`.
3. Ran `npm install`.
4. Ran `npx wrangler kv namespace create learn-mcp-step-02-notes`. Wrangler gave the binding the name `learn_mcp_step_02_notes` and added it to `wrangler.jsonc`, and I kept that name.
5. Wrote `src/notes.ts` with helpers to save, load, delete and list notes under keys `note:<id>`.
6. Replaced `src/index.ts` with the six tools, input schemas, output schemas, annotations and recoverable errors.
7. Updated `test/stateless.test.ts` to expect six tools.
8. Ran `npm run test` several times and fixed the problems below.
9. Ran `npx wrangler deploy`, then checked `tools/list` on the live URL with curl. All six tools came back.
10. Removed the step 1 connector in Claude (Customize, Connectors) and added the step 2 server. The Free plan allows only one custom connector.
11. Tested tool selection in Claude with prompts such as "Call Ali at Karachi Foods on Friday, he wants a price list", "Show me my notes", "Delete the note about Karachi Foods" and "What time is it in Karachi?". Results: (likhein, har prompt par kaun sa tool chala aur kya jawab aya)
12. Tested tool selection in ChatGPT with a custom MCP server. Results: (likhein, har prompt par kaun sa tool chala aur kya jawab aya)
13. Saved screenshots `claude.png` and `chatgpt.png` in this folder.

## Tests
Test file: `test/stateless.test.ts`, run with `npm run test`.

Runs and results:
- Run 1 (after `src/index.ts` was changed to import `./notes`): all 5 failed with "Cannot find module './notes'". Cause: the file was saved as `notes.ts.ts`.
- Run 2 (after the rename): 4 passed, 1 failed. `tools/list` returned six tools, but the test expected two. Cause: the test still listed only `get_time` and `greet`.
- Run 3 (after updating the test to six tools): all 5 passed.

The 5 tests that pass:
1. `tools/list` returns all six tools.
2. 20 concurrent `greet` calls with different names: each reply has its own name and none contains another caller's name. This shows that no state is kept between requests.
3. `get_time` returns the time for `Asia/Karachi`.
4. `get_time` returns a recoverable error for a bad time zone (`Mars/Olympus`) and the error mentions `Asia/Karachi`.
5. OAuth discovery paths and `/register` answer 404.

Not tested yet: create, get, list and delete notes through real calls in a test. Those tests are still to be written.

Live check with curl: `tools/list` on the deployed URL returned all six tools.

## Problems I hit and how I fixed them
- Step 1 connector had to be removed before adding step 2, because the Free plan allows only one custom connector.
- `notes.ts` was saved as `notes.ts.ts`, so the import failed. I renamed it to `notes.ts`.
- The test expected two tools, so it failed after the change. I updated it to six.
- (Koi aur masla jo aap ko aaya ho, yahan likhein)



## Practice answers
Practice: 1 _, 2 _, 3 _, 4 _, 5 _, 6 _, 7 _, 8 _, 9 _, 10 _

## Reflection
- What I learned: (apne alfaz mein)
- What was hard and how I got past it: (apne alfaz mein)
- What I will learn next on my own: (apne alfaz mein) 
## Reflection

- **What I learned:**  
  I learned how to build and deploy a remote MCP server using TypeScript and Cloudflare Workers. I also learned how to create different MCP tools, store notes using Cloudflare KV, and connect my server with AI assistants like Claude and ChatGPT. I now understand how AI can use external tools to perform real tasks instead of just answering questions.

- **What was hard and how I got past it:**  
  The most challenging part was setting up the KV namespace, fixing file naming issues, and updating the tests when I added new tools. I also faced an issue with the connector limit on the Free plan. I solved these problems by checking the errors, correcting the code, updating the tests, and testing the server again. After fixing everything, all five tests passed successfully.

- **What I will learn next on my own:**  
  Next, I want to learn how to add authentication and improve the security of my MCP server. I also want to understand how to connect more external services, handle errors properly, and build more useful AI tools. My goal is to become more confident in building real-world AI agents and MCP applications.