-- Better Auth 1.7.30 schema generated from the configured MCP, CIMD, JWT,
-- and organization plugins, then represented as a D1-compatible migration.
CREATE TABLE `user` (
  `id` text PRIMARY KEY NOT NULL,
  `name` text NOT NULL,
  `email` text NOT NULL UNIQUE,
  `email_verified` integer DEFAULT false NOT NULL,
  `image` text,
  `created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
  `updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `session` (
  `id` text PRIMARY KEY NOT NULL,
  `expires_at` integer NOT NULL,
  `token` text NOT NULL UNIQUE,
  `created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
  `updated_at` integer NOT NULL,
  `ip_address` text,
  `user_agent` text,
  `user_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE CASCADE,
  `active_organization_id` text
);
--> statement-breakpoint
CREATE INDEX `session_userId_idx` ON `session` (`user_id`);
--> statement-breakpoint
CREATE TABLE `account` (
  `id` text PRIMARY KEY NOT NULL,
  `account_id` text NOT NULL,
  `provider_id` text NOT NULL,
  `user_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE CASCADE,
  `access_token` text,
  `refresh_token` text,
  `id_token` text,
  `access_token_expires_at` integer,
  `refresh_token_expires_at` integer,
  `scope` text,
  `password` text,
  `created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
  `updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `account_userId_idx` ON `account` (`user_id`);
--> statement-breakpoint
CREATE TABLE `verification` (
  `id` text PRIMARY KEY NOT NULL,
  `identifier` text NOT NULL,
  `value` text NOT NULL,
  `expires_at` integer NOT NULL,
  `created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
  `updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `verification_identifier_idx` ON `verification` (`identifier`);
--> statement-breakpoint
CREATE TABLE `jwks` (
  `id` text PRIMARY KEY NOT NULL,
  `public_key` text NOT NULL,
  `private_key` text NOT NULL,
  `created_at` integer NOT NULL,
  `expires_at` integer,
  `alg` text,
  `crv` text
);
--> statement-breakpoint
CREATE TABLE `organization` (
  `id` text PRIMARY KEY NOT NULL,
  `name` text NOT NULL,
  `slug` text NOT NULL UNIQUE,
  `logo` text,
  `created_at` integer NOT NULL,
  `metadata` text
);
--> statement-breakpoint
CREATE TABLE `member` (
  `id` text PRIMARY KEY NOT NULL,
  `organization_id` text NOT NULL REFERENCES `organization`(`id`) ON DELETE CASCADE,
  `user_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE CASCADE,
  `role` text DEFAULT 'member' NOT NULL,
  `created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `member_organizationId_idx` ON `member` (`organization_id`);
--> statement-breakpoint
CREATE INDEX `member_userId_idx` ON `member` (`user_id`);
--> statement-breakpoint
CREATE TABLE `invitation` (
  `id` text PRIMARY KEY NOT NULL,
  `organization_id` text NOT NULL REFERENCES `organization`(`id`) ON DELETE CASCADE,
  `email` text NOT NULL,
  `role` text,
  `status` text DEFAULT 'pending' NOT NULL,
  `expires_at` integer NOT NULL,
  `created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
  `inviter_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX `invitation_organizationId_idx` ON `invitation` (`organization_id`);
--> statement-breakpoint
CREATE INDEX `invitation_email_idx` ON `invitation` (`email`);
--> statement-breakpoint
CREATE TABLE `oauth_client` (
  `id` text PRIMARY KEY NOT NULL,
  `client_id` text NOT NULL UNIQUE,
  `client_secret` text,
  `client_discovery_id` text,
  `disabled` integer DEFAULT false,
  `skip_consent` integer,
  `enable_end_session` integer,
  `subject_type` text,
  `scopes` text,
  `client_credentials_scopes` text DEFAULT '[]',
  `user_id` text REFERENCES `user`(`id`) ON DELETE CASCADE,
  `created_at` integer,
  `updated_at` integer,
  `name` text,
  `uri` text,
  `icon` text,
  `contacts` text,
  `tos` text,
  `policy` text,
  `software_id` text,
  `software_version` text,
  `software_statement` text,
  `redirect_uris` text NOT NULL,
  `post_logout_redirect_uris` text,
  `backchannel_logout_uri` text,
  `backchannel_logout_session_required` integer,
  `token_endpoint_auth_method` text,
  `application_type` text,
  `jwks` text,
  `jwks_uri` text,
  `grant_types` text,
  `response_types` text,
  `require_pkce` integer,
  `dpop_bound_access_tokens` integer DEFAULT false,
  `reference_id` text,
  `metadata` text
);
--> statement-breakpoint
CREATE INDEX `oauthClient_userId_idx` ON `oauth_client` (`user_id`);
--> statement-breakpoint
CREATE TABLE `oauth_resource` (
  `id` text PRIMARY KEY NOT NULL,
  `identifier` text NOT NULL UNIQUE,
  `name` text NOT NULL,
  `access_token_ttl` integer,
  `refresh_token_ttl` integer,
  `signing_algorithm` text,
  `signing_key_id` text,
  `allowed_scopes` text,
  `custom_claims` text,
  `dpop_bound_access_tokens_required` integer DEFAULT false,
  `disabled` integer DEFAULT false,
  `created_at` integer,
  `updated_at` integer,
  `policy_version` integer DEFAULT 1,
  `metadata` text
);
--> statement-breakpoint
CREATE TABLE `oauth_client_resource` (
  `id` text PRIMARY KEY NOT NULL,
  `client_id` text NOT NULL REFERENCES `oauth_client`(`client_id`) ON DELETE CASCADE,
  `resource_id` text NOT NULL REFERENCES `oauth_resource`(`identifier`) ON DELETE CASCADE,
  `metadata` text,
  `created_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `oauthClientResource_clientId_resourceId_uidx` ON `oauth_client_resource` (`client_id`, `resource_id`);
--> statement-breakpoint
CREATE INDEX `oauthClientResource_clientId_idx` ON `oauth_client_resource` (`client_id`);
--> statement-breakpoint
CREATE INDEX `oauthClientResource_resourceId_idx` ON `oauth_client_resource` (`resource_id`);
--> statement-breakpoint
CREATE TABLE `oauth_refresh_token` (
  `id` text PRIMARY KEY NOT NULL,
  `token` text NOT NULL UNIQUE,
  `client_id` text NOT NULL REFERENCES `oauth_client`(`client_id`) ON DELETE CASCADE,
  `session_id` text REFERENCES `session`(`id`) ON DELETE SET NULL,
  `user_id` text NOT NULL REFERENCES `user`(`id`) ON DELETE CASCADE,
  `reference_id` text,
  `authorization_code_id` text,
  `resources` text,
  `requested_user_info_claims` text,
  `expires_at` integer NOT NULL,
  `created_at` integer NOT NULL,
  `revoked` integer,
  `rotated_at` integer,
  `rotation_replay_response` text,
  `rotation_replay_expires_at` integer,
  `auth_time` integer,
  `confirmation` text,
  `scopes` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `oauthRefreshToken_clientId_idx` ON `oauth_refresh_token` (`client_id`);
--> statement-breakpoint
CREATE INDEX `oauthRefreshToken_sessionId_idx` ON `oauth_refresh_token` (`session_id`);
--> statement-breakpoint
CREATE INDEX `oauthRefreshToken_userId_idx` ON `oauth_refresh_token` (`user_id`);
--> statement-breakpoint
CREATE INDEX `oauthRefreshToken_authorizationCodeId_idx` ON `oauth_refresh_token` (`authorization_code_id`);
--> statement-breakpoint
CREATE TABLE `oauth_access_token` (
  `id` text PRIMARY KEY NOT NULL,
  `token` text NOT NULL UNIQUE,
  `client_id` text NOT NULL REFERENCES `oauth_client`(`client_id`) ON DELETE CASCADE,
  `session_id` text REFERENCES `session`(`id`) ON DELETE SET NULL,
  `user_id` text REFERENCES `user`(`id`) ON DELETE CASCADE,
  `reference_id` text,
  `authorization_code_id` text,
  `resources` text,
  `requested_user_info_claims` text,
  `refresh_id` text REFERENCES `oauth_refresh_token`(`id`) ON DELETE CASCADE,
  `expires_at` integer NOT NULL,
  `created_at` integer NOT NULL,
  `revoked` integer,
  `confirmation` text,
  `scopes` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `oauthAccessToken_clientId_idx` ON `oauth_access_token` (`client_id`);
--> statement-breakpoint
CREATE INDEX `oauthAccessToken_sessionId_idx` ON `oauth_access_token` (`session_id`);
--> statement-breakpoint
CREATE INDEX `oauthAccessToken_userId_idx` ON `oauth_access_token` (`user_id`);
--> statement-breakpoint
CREATE INDEX `oauthAccessToken_authorizationCodeId_idx` ON `oauth_access_token` (`authorization_code_id`);
--> statement-breakpoint
CREATE INDEX `oauthAccessToken_refreshId_idx` ON `oauth_access_token` (`refresh_id`);
--> statement-breakpoint
CREATE TABLE `oauth_consent` (
  `id` text PRIMARY KEY NOT NULL,
  `client_id` text NOT NULL REFERENCES `oauth_client`(`client_id`) ON DELETE CASCADE,
  `user_id` text REFERENCES `user`(`id`) ON DELETE CASCADE,
  `reference_id` text,
  `resources` text,
  `requested_user_info_claims` text,
  `scopes` text NOT NULL,
  `created_at` integer NOT NULL,
  `updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `oauthConsent_clientId_idx` ON `oauth_consent` (`client_id`);
--> statement-breakpoint
CREATE INDEX `oauthConsent_userId_idx` ON `oauth_consent` (`user_id`);
--> statement-breakpoint
CREATE TABLE `oauth_client_assertion` (
  `id` text PRIMARY KEY NOT NULL,
  `expires_at` integer NOT NULL
);
