# Step 05 Completion Checklist

## ✅ Already Done
- [x] Source code for sales tools
- [x] Database migrations (0001-0005)
- [x] NOTES.md with normalization walkthrough and ER diagram
- [x] Reflection section in NOTES.md
- [x] .dev.vars template created
- [x] wrangler.jsonc cleaned up (KV removed)

---

## 📋 What You Must Do Now

### 1️⃣ Create Cloudflare D1 Database

```bash
cd C:/Users/pc/Desktop/learn-mcp/learn-mcp-fn/step-05-relational-databases

# Create the database
npx wrangler d1 create learn-mcp-step-05-auth
```

**Copy the `database_id` from the output**, then edit `wrangler.jsonc` and replace `REPLACE_WITH_YOUR_D1_DATABASE_ID` with the actual ID.

### 2️⃣ Apply D1 Migrations

```bash
# Apply locally first
npx wrangler d1 migrations apply learn-mcp-step-05-auth --local

# Then apply to remote
npx wrangler d1 migrations apply learn-mcp-step-05-auth --remote
```

### 3️⃣ Set Up Neon Database

**In Neon Console** (https://console.neon.tech):
1. Go to your Neon project
2. Create a new branch named `step-05` (from main or from step-04's branch)
3. Copy the connection string (format: `postgres://username:password@host/database?sslmode=require`)

### 4️⃣ Apply Neon Migrations

```bash
# Edit db/migrate.mjs if needed to point to your Neon connection string
# Or set DATABASE_URL environment variable temporarily
DATABASE_URL="your-neon-connection-string" node db/migrate.mjs
```

This will run migrations 0001-0005 on your Neon database.

### 5️⃣ Update .dev.vars File

Edit `.dev.vars` and fill in:
- `BETTER_AUTH_SECRET`: Use `lP/KUjci/ML8LpaWrB6k6msrMvmF+dDP/X5IaBg06Ww=` (already generated)
- `DATABASE_URL`: Your Neon connection string from step 3

### 6️⃣ Set Wrangler Secrets (for Production)

```bash
# Generate a production secret (different from dev)
openssl rand -base64 32

# Set the secrets
npx wrangler secret put BETTER_AUTH_SECRET
# Paste the generated secret when prompted

npx wrangler secret put DATABASE_URL
# Paste your Neon connection string when prompted
```

### 7️⃣ Test Locally

```bash
npm install
npm run typecheck
npm test
npm run dev
```

Visit http://127.0.0.1:8787/mcp in your browser to verify it's running.

### 8️⃣ Deploy to Cloudflare

```bash
npm run deploy
```

After deployment, you'll get a URL like:
`https://learn-mcp-step-05.YOUR_SUBDOMAIN.workers.dev`

**Copy this URL!** You'll need it for NOTES.md and screenshots.

### 9️⃣ Update NOTES.md with Live URL

Edit `NOTES.md` and replace `REPLACE_WITH_YOUR_DEPLOYED_URL` with your actual deployment URL (append `/mcp` to it).

Also replace `REPLACE_WITH_DATE` with today's date.

### 🔟 Test in Claude Desktop

1. Open Claude Desktop
2. Go to Settings → Developer → Edit Config
3. Add your server:

```json
{
  "mcpServers": {
    "stockroom-step-05": {
      "url": "https://learn-mcp-step-05.YOUR_SUBDOMAIN.workers.dev/mcp",
      "transport": {
        "type": "streamable-http"
      }
    }
  }
}
```

4. Restart Claude Desktop
5. Test these prompts:
   - "Explain the database schema for my sales data"
   - "What were the top 5 products by revenue?"
   - "Show me monthly revenue"

**Take a screenshot** showing the schema explanation or business question answer. Save as `claude.png`.

### 1️⃣1️⃣ Test in ChatGPT

1. Go to ChatGPT settings
2. Add custom MCP server with your URL
3. Test the same prompts
4. **Take a screenshot**, save as `chatgpt.png`

### 1️⃣2️⃣ Commit and Tag

In GitHub Desktop:
1. Review all changes
2. Commit with message: `step-05: complete relational databases and normalization`
3. Click **History** tab
4. Right-click the commit → **Create Tag...**
5. Tag name: `step-05-done`
6. Click **Create Tag**
7. Click **Push origin** (this pushes both commit and tag)

### 1️⃣3️⃣ Submit

Go to https://forms.gle/u1m8F7UjDJxk3J9M6 and submit:
- Your fork URL
- Last completed step: 05
- Live server URL: `https://learn-mcp-step-05.YOUR_SUBDOMAIN.workers.dev/mcp`

---

## 🔍 Final Checklist (from README)

Before submitting, verify:

- [ ] Fork is synced with bootcamp repo
- [ ] All code in `step-05-relational-databases/` and pushed
- [ ] No secrets committed (only `.dev.vars.example`)
- [ ] Server deployed and `/mcp` URL works
- [ ] Migrations run cleanly on fresh Neon branch
- [ ] NOTES.md has 1NF, 2NF, 3NF walkthrough and ER diagram ✅
- [ ] Works in Claude Desktop/claude.ai
- [ ] Works in ChatGPT
- [ ] Screenshots committed: `claude.png` and `chatgpt.png`
- [ ] NOTES.md starts with live `/mcp` URL ✅
- [ ] Reflection in NOTES.md ✅
- [ ] Tagged `step-05-done` and pushed
- [ ] Submitted via form

---

## 🆘 Troubleshooting

**"Database migrations fail"**: Make sure you created the step-05 Neon branch first.

**"Worker fails to deploy"**: Check that you replaced the D1 database_id in wrangler.jsonc.

**"Unauthorized in Claude/ChatGPT"**: You need to authenticate. Step 05 uses Better Auth, so you'll need OAuth configured. If you haven't set up OAuth providers, check step-04-auth setup.

**"Can't find my data"**: The seed data is scoped to a demo company. You need to either:
- Use the demo company's credentials
- Run the seed script for your own company (see migration 0005)

**"TypeError: Cannot read property 'query'"**: DATABASE_URL secret not set. Run `npx wrangler secret put DATABASE_URL`.
