https://learn-mcp-step-04.asmaserver.workers.dev/mcp

# Step 04: Authorization with Better Auth and D1

Worker: `learn-mcp-step-04`
KV namespace (notes): `learn-mcp-step-04-notes` (id `e4ebbaf0b70f404c9fb4ad94023438d2`), binding `NOTES`
D1 database (auth data only): `learn-mcp-step-04-auth` (id `06e9687d-b1ce-4873-9f7a-f454696f9d7f`), binding `AUTH_DB`
Secrets: `BETTER_AUTH_SECRET` (Worker secret, never committed). `BETTER_AUTH_URL` is a plain var in `wrangler.jsonc`. Locally both come from `.dev.vars`, which is git-ignored; `.dev.vars.example` has placeholders only.

## Maine kya banaya

Step 3 ka notes server (6 tools, `note://{id}` resources, `summarize_notes` prompt) ab sign-in ke peeche hai.

- **Better Auth** Worker ke andar chalta hai aur OAuth server ka kaam karta hai (`mcp()` plugin). Plugins: `jwt()`, `organization()`, `mcp()`, `cimd()`. Sign-in tareeqa: email aur password.
- **D1** mein sirf auth data hai (user, session, account, organization, member, jwks, oauth tables). Notes KV mein hi rahe.
- **`/mcp` ko token chahiye.** Token ke baghair 401 aata hai, aur `WWW-Authenticate` header mein protected-resource metadata ka link hota hai. Is se Claude ko pata chalta hai ke sign-in kahan se shuru karna hai.
- **Notes per-user hain.** KV key: `org:<orgId>:user:<userId>:note:<noteId>`. List sirf us user ke prefix par chalti hai.
- **Naya admin-only tool `list_company_members`.** Member ko 403 jaisa saaf error milta hai; admin ko company ke members.
- **Do chhote HTML pages:** `/sign-in` (sign-in aur sign-up) aur `/consent` (Allow ya Deny).

## Files (step-04-auth)

| File | Kaam |
|---|---|
| `src/index.ts` | Routes: `/sign-in`, `/consent`, `/api/auth/*`, `/.well-known/*`, `/mcp` (token se protected), `/__migrate` (sirf localhost). Tools, resources, prompt |
| `src/auth.ts` | `createAuth(env)`: Better Auth config (D1, email/password, jwt, organization, mcp, cimd) |
| `src/company.ts` | Company aur role D1 se dhoondna, personal company banana, members ki list, `isAdminRole` |
| `src/notes.ts` | KV helpers, har function ek `scope` (org aur user) leta hai |
| `src/pages.ts` | Sign-in aur consent ke HTML pages (CSP aur no-store headers ke saath) |
| `src/cimd-fetch.ts` | Apna CIMD metadata fetcher (neeche dekhein) |
| `src/migrate.ts` | D1 mein Better Auth ke tables banana (sirf localhost par chalta hai) |
| `test/auth.test.ts` | Naye tests |
| `wrangler.jsonc` | KV, D1, `alias: { "zod/v4": "zod" }`, `BETTER_AUTH_URL` var |

## Sign-in kaise chalta hai (Claude se)

1. Claude token ke baghair `/mcp` bulata hai, jawab 401 aur discovery ka link.
2. Claude `/.well-known/oauth-protected-resource` aur authorization server ka metadata padhta hai.
3. Claude apni pehchaan batata hai (CIMD: client ID ek URL hai jo apna description deta hai) aur browser `/api/auth/oauth2/authorize` par bhejta hai.
4. Session na ho to Better Auth `/sign-in` par bhejta hai. Page `oauth_query` (signed query) sign-in request ke saath bhejta hai, to sign-in ke baad flow khud aage chalta hai.
5. `/consent` page par user Allow dabata hai, token milta hai.
6. Har `/mcp` request par `requireMcpAuth` token ki jaanch karta hai: signature, issuer, audience (yeh server) aur expiry. Audience galat ho to token reject hota hai.
7. Verified token ke `sub` se user ID milti hai. Company aur role D1 ke `member` table se **har request par** dekhe jate hain, kabhi tool ke argument se nahi.

## Kya check hua

- `npm run typecheck`: pass.
- Local: `/api/auth/ok` ne `{"ok":true}` diya. `/.well-known/oauth-protected-resource` aur `/.well-known/oauth-authorization-server/api/auth` sahi jawab dete hain (`client_id_metadata_document_supported: true`).
- Local: `/mcp` ko token ke baghair bulane par `401 Unauthorized` aur `WWW-Authenticate: Bearer resource_metadata=".../oauth-protected-resource/mcp"` aaya.
- Local: Better Auth ke 15 tables D1 mein bane (`POST /__migrate`), phir schema export karke remote D1 par lagaya. Remote par bhi 15 tables dikhe.
- `npm test`: 6 mein se 5 pass. Pass hue: 404 test, per-user isolation test (ek user dusre ka note nahi padh sakta, dusri company ki same user bhi nahi), `isAdminRole`, aur CIMD fetcher ke private addresses ke do tests. Ek test (token ke baghair `/mcp` par 401) 30 second ke timeout par gira, kyunke pehli baar Worker start hone mein bohot der lagi. Ye 401 `curl` se local par alag se verify ho chuka hai.
- Deploy hua, `https://learn-mcp-step-04.asmaserver.workers.dev` par "learn-mcp-step-04 is running" aata hai.
- Deployed `/sign-in` par account bana ("Signed in. You can go back to the app.").
- Claude mein custom connector add hua, sign-in aur Allow ke baad Claude ne note bana liya.

## Jo abhi test nahi hua (saaf baat)

- ChatGPT mein connector aur sign-in. (README ke mutabiq ChatGPT ka test deployed URL par hona chahiye.)
- `list_company_members` ka asli (live) test, khaas kar member role ke saath 403. Sirf `isAdminRole` ka unit test hai. Personal company ka creator `admin` role leta hai, is liye mere apne account se admin wala hissa hi dikhega.
- Resources aur `summarize_notes` prompt sign-in ke baad (Step 3 mein ye Inspector ke zariye dekhe the, Step 4 mein authenticated server par nahi).
- Test ke tools wale tests Step 3 se chale gaye: `test/stateless.test.ts` aur `test/resources.test.ts` main ne delete kiye, kyunke wo token ke baghair `/mcp` bulate the. Unki jagah tools ke naye tests (asli token ke saath) nahi likhe.
- CIMD fetcher ka asli network par chalna aur uske redirect (301, 302, 303, 307, 308) aur 304 ke tests. Abhi sirf private-address wale tests hain.
- Security review (token validation, redirect URIs, CORS) alag se nahi hua.
- Optional SSO aur Enterprise-Managed Authorization (README ka step 9): nahi kiya.

## Jo README se alag hai (aur kyun)

- **Company ka intikhab:** README kehta hai ke company wo ho jo user ne connect karte waqt chuni (token se). Maine user ki **pehli company** (pehli membership) use ki. Ek se zyada company hone par user choose nahi kar sakta.
- **Personal company:** sign-in par nahi, balki user ke **pehli baar `/mcp` use karne par** bani (`findOrCreateCompany`). Creator ka role `admin` hai.
- **CIMD fetcher ka gap:** Better Auth ke docs kehte hain ke fetcher hostname ko ek baar resolve kare, special-use addresses reject kare, aur usi address se connect kare. Workers ka `fetch` address pin nahi karne deta, aur docs saaf kehte hain ke "pehle DNS check, phir normal fetch" DNS rebinding se bacha nahi sakta. Mera fetcher best-effort hai: sirf https, credentials wale URL band, sirf GET aur HEAD, localhost aur private names band, hostname ki DNS-over-HTTPS (`cloudflare-dns.com`) se jaanch, redirects (301, 302, 303, 307, 308) reject, 304 guzarne deta hai. Pinning ka gap baaqi hai.
- **Dynamic Client Registration** band hai (Better Auth use implicitly enable nahi karta aur maine bhi nahi kiya).
- **`/__migrate`** route sirf `localhost` par jawab deta hai, deployed Worker par 404.
- `BETTER_AUTH_URL` ko Worker secret ke bajaye `wrangler.jsonc` ke `vars` mein rakha (URL secret nahi hai).

## Masle jo aaye aur hal

1. **`ZodLazy is not a constructor`:** bundle mein Zod ki do copies thi (`zod` aur `zod/v4`). `wrangler.jsonc` mein `"alias": { "zod/v4": "zod" }` lagane se theek hua.
2. **`npx auth generate` nakaam:** CLI ne `node:sqlite` ko SQLite pehchana hi nahi ("memory is not supported"). Is liye `getMigrations` ko ek localhost-only route (`/__migrate`) se chalaya, aur local D1 ka schema `wrangler d1 export --local --no-data` se nikal kar remote par `d1 execute --remote --file` se lagaya.
3. **Packages galat folder mein install hue:** ek baar `npm install` repo ke root mein chal gaya. `npm uninstall` se wahan se hataye, phir `step-04-auth` mein install kiye.
4. **Commands jud kar paste hui:** Windows cmd mein kai commands ek saath paste karne par ek line ban jati hai. Ab har command alag line mein chalayi.
5. **`Env` aur `ExportedHandler` par red lines:** `npx wrangler types` chalane se gayin. Secrets ke naam bhi `.dev.vars` se `Env` mein aate hain.
6. **Deploy par "auth token has expired":** Cloudflare ke auth server tak network nahi pahunch raha tha. Wohi command dobara chalane par deploy hua.
7. **Secret galat tareeqe se lagayi:** secret ko command ke aage likh diya tha. Sahi tareeqa: `npx wrangler secret put BETTER_AUTH_SECRET` aur prompt aane par paste. Jo secret galti se chat mein aa gayi thi wo use nahi ki, nayi banayi.

## Practice answers

Practice: (ye line apne jawab se bharein, bina AI aur bina code dekhe: 15 sawalon ke jawab, jaise 1 B, 2 D, ...)

## Project defence

(Recording ka link yahan lagayein: up to 5 minutes, ye dikhayein ke server chalta hai, ek tool end to end, ek tenant-isolation faisla, aur ek tabdeeli jo aap ne ki.)

## Reflection

(Ye 3 lines apne alfaz mein likhein: kya seekha, kya mushkil tha aur kaise hal kiya, aage khud kya seekhna hai.)
