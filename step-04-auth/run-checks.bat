@echo off
cd /d "D:\it course code\gemini cli\hackathon-0\bronze-tier\learn-mcp\step-04-auth"

echo ===== 1. /mcp without a token =====
curl -i -X POST http://localhost:8787/mcp -H "content-type: application/json" -H "accept: application/json, text/event-stream" -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/list\",\"params\":{}}"
echo.

echo ===== 2. sign up =====
curl -s -X POST http://localhost:8787/api/auth/sign-up/email -H "content-type: application/json" -H "origin: http://localhost:8787" -d "{\"email\":\"asma@example.com\",\"password\":\"Test12345678!\",\"name\":\"Asma\"}"
echo.

echo ===== 3. users in D1 =====
call npx wrangler d1 execute learn-mcp-step-04-auth --local --command "SELECT id, email FROM user"

echo ===== 4. member columns =====
call npx wrangler d1 execute learn-mcp-step-04-auth --local --command "PRAGMA table_info(member)"

echo ===== 5. organization columns =====
call npx wrangler d1 execute learn-mcp-step-04-auth --local --command "PRAGMA table_info(organization)"