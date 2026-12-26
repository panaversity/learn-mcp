@echo off
cd /d "D:\it course code\gemini cli\hackathon-0\bronze-tier\learn-mcp\step-04-auth"
echo ===== deploy =====
call npm run deploy
echo ===== secret (paste the NEW secret when asked) =====
call npx wrangler secret put BETTER_AUTH_SECRET
echo ===== export local schema =====
call npx wrangler d1 export learn-mcp-step-04-auth --local --no-data --output schema.sql
echo ===== apply schema to remote D1 =====
call npx wrangler d1 execute learn-mcp-step-04-auth --remote --file schema.sql
echo ===== done =====