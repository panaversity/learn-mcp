https://learn-mcp-step-03.asmaserver.workers.dev/mcp

# Step 03: Resources and Prompts

Worker: `learn-mcp-step-03`
KV namespace: `learn-mcp-step-03-notes` (id `5d130cfb732f4a8892bb6b95cab7d745`), binding `NOTES`

## Maine kya banaya

Step 2 ka notes server copy kiya aur usmein do cheezein add kin:

1. **Resources:** har note ab `note://{id}` address par padha ja sakta hai (resource template `note://{id}`). `resources/list` saare notes dikhata hai, `resources/read` note ka text deta hai.
2. **Prompt:** `summarize_notes`, ek optional `tag` argument ke saath. Ye sirf ek message banata hai jo model ko `list_notes` tool (ya attach kiye hue `note://` resources) use karne ko kehta hai.

Step 2 ke 6 tools (`greet`, `get_time`, `list_notes`, `get_note`, `create_note`, `delete_note`) jaise the waise rahe. Is liye notes ab teen tareeqon se milte hain: tool, resource aur prompt.

## Kaam kaise hua (tarteeb se)

1. Step 2 ke source aur config files `step-03-resources-and-prompts` folder mein copy kin (README.md, NOTES.md, node_modules, .wrangler, .dev.vars chhod kar).
2. `package.json` mein `name` ko `step-03` aur `wrangler.jsonc` mein `name` ko `learn-mcp-step-03` kiya.
3. `npm install` chalaya, koi error nahi aaya.
4. Nayi KV namespace `learn-mcp-step-03-notes` banai (`npx wrangler kv namespace create`). Wrangler ka khud config mein add karna "no" kiya, aur id `wrangler.jsonc` mein khud lagayi. Binding ka naam `NOTES` hi rakha, kyunke code `env.NOTES` use karta hai.
5. `src/index.ts` mein server ka naam `learn-mcp-step-03` kiya.
6. `npx wrangler types` chalaya, is se `Env` aur `ExportedHandler` ki red lines chali gayin.
7. Resources ka code likhne se pehle SDK ki type files (`.d.mts`) mein asli naam dekhe, andaze se nahi likhe:
   - `registerResource`, `ResourceTemplate("note://{id}", { list })`
   - template ka read callback `(uri, variables, ctx)` leta hai
   - `registerPrompt` mein `argsSchema` ke liye `z.object({...})`
   - `createMcpHandler(...)` jo handler deta hai us par `notify` hota hai, jis ke methods `resourcesChanged()`, `toolsChanged()`, `promptsChanged()`, `resourceUpdated(uri)` hain
8. `src/index.ts` mein resource template, prompt aur list-changed notification add ki. `create_note` aur `delete_note` ke baad `resourcesChanged()` bulai jati hai. `src/notes.ts` mein kuch nahi badla.
9. `npm run typecheck` pass hua.
10. Naya test file `test/resources.test.ts` likha (resource template, list, read, delete ke baad list se ghayab hona, missing note par error, prompt list, prompt message aur tag). `npm test` mein dono files pass hui: 10 tests (Step 2 ke 5 + Step 3 ke 5).
11. `npm run deploy` se Worker deploy kiya. Pehli baar Cloudflare auth ka network error aaya tha, dobara try karne par deploy ho gaya.
12. Claude mein Step 3 ka connector add kiya (free plan mein sirf ek custom connector chalta hai, is liye Step 2 wala hataya).

## Live par kya check hua

- Claude mein `create_note` se do notes banaye. Dono ki ID wapas aayi:
  - `801e0e5a-4a43-4227-ac65-86b8038a6811`: "Call Ali about the Crown hybrid inverter quote, follow up on Friday"
  - `b0551caa-b61d-4fb5-a7e9-eae6b7777647`: "Send price list to the Karachi dealer"
- `curl` se live `/mcp` par `resources/list` bheji. Jawab mein dono notes `note://...` URIs ke saath aaye. Is se pata chalta hai ke server resources sahi dikhata hai.
- Claude ke `+` menu mein connector nazar aaya, lekin us mein notes (resources) attach karne ka option mujhe nahi dikha.
- MCP Inspector se server connect kiya (Streamable HTTP, URL upar wali).

## Jo abhi test nahi hua (saaf baat)

- Claude mein prompt `summarize_notes` chalana: abhi test nahi kiya.
- ChatGPT mein connector, resources aur prompt: abhi test nahi kiya.
- List-changed notification: sirf code mein hai, `subscriptions/listen` wale `curl` test se abhi dekha nahi. Ye notification sirf un clients tak pahunchti hai jinhon ne usi handler par `subscriptions/listen` stream khuli rakhi ho. Is step ke liye ye theek hai, kyunke hamara server har request par naya banta hai.
- `claude.png` aur `chatgpt.png` screenshots abhi folder mein nahi hain.

## Tool, resource ya prompt?

| Feature | Kya hai | Kyun |
|---|---|---|
| `greet`, `get_time` | tool | model khud chunta hai ke kab chalana hai, parameters model deta hai |
| `list_notes`, `get_note` | tool | model ko notes dhoondne hain, ID model chunta hai. Ye resource ke saath bhi milte hain, tool is liye rakhe ke har client resources nahi dikhata |
| `create_note`, `delete_note` | tool | inka side effect hai (data badalta hai), ye resource nahi ho sakte |
| `note://{id}` | resource template | note ka text fixed address par hai, app ya user chunta hai ke chat mein attach karna hai |
| `summarize_notes` | prompt | user ek ready-made message chunta hai, koi side effect nahi |

Kaun chunta hai: tool ko model, resource ko app ya user, prompt ko user.

## Prompts aaj kal kam kyun use hote hain

Prompts abhi bhi MCP spec ka hissa hain, hataye nahi gaye, lekin bahut kam servers unhein use karte hain. Bootcamp ke mutabiq ab reusable procedures ke liye skills (step 10, MCP par skill:// resources) behtar hain: skill ko model khud load karta hai jab kaam ko zaroorat ho, jabke prompt ko user ko menu se khud chunna parta hai. Clients mein prompts ka support bhi alag alag hai.

## Practice answers

Practice: (ye line apne jawab se bharein, bina AI aur bina code dekhe)

## Reflection

(Ye 3 lines apne alfaz mein likhein: kya seekha, kya mushkil tha aur kaise hal kiya, aage khud kya seekhna hai.)
