@echo off
cd /d "D:\it course code\gemini cli\hackathon-0\bronze-tier\learn-mcp\step-04-auth"
echo ===== typecheck =====
call npm run typecheck 2>&1
echo ===== member columns =====
call npx wrangler d1 execute learn-mcp-step-04-auth --local --command "PRAGMA table_info(member)"
echo ===== organization columns =====
call npx wrangler d1 execute learn-mcp-step-04-auth --local --command "PRAGMA table_info(organization)"
echo ===== test =====
call npm test 2>&1