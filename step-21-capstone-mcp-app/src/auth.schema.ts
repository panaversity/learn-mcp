// Schema-generation-only configuration. The Worker runtime uses src/auth.ts
// and the real Cloudflare D1 binding; this file is never imported by the Worker.
import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";

export const authSchema = betterAuth({
  database: new DatabaseSync(":memory:"),
  baseURL: "https://stockroom.example.com",
  secret: "schema-generation-only-secret-not-for-runtime",
  disabledPaths: ["/token"],
  emailAndPassword: { enabled: true },
  plugins: [
    organization(),
    jwt({ disableSettingJwtHeader: true }),
    mcp({
      loginPage: "/sign-in",
      consentPage: "/consent",
      resource: "https://stockroom.example.com/mcp",
      scopes: ["openid", "profile", "mcp:tools"],
      refreshTokenReuseInterval: 0,
    }),
  ],
});

export default authSchema;
