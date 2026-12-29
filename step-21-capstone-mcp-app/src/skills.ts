import { skillEntry, SkillsExtension } from "@modelcontextprotocol/server/ext/skills";
import type { McpServer } from "@modelcontextprotocol/server";
import { createSkillSource, type SkillSource, type SkillSourceDeps } from "./skill-source";
import skillMarkdown from "../skills/weekly-reorder-review/SKILL.md?raw";
import checklistMarkdown from "../skills/weekly-reorder-review/references/reorder-checklist.md?raw";
import { getCompanyPlaybook } from "./company-playbook";
import type { ToolTenantContext } from "./tenant";
import type { SettingsKv } from "./company-settings";

export const SHARED_SKILL_PATH = "weekly-reorder-review";
export const COMPANY_SKILL_PATH = "company-playbook";

// Re-export SkillSourceDeps shape from skill-source for compatibility
export type { SkillSourceDeps };

export function createCompanySkillsSource(
  tenant: import("./tenant").ToolTenantContext,
  databaseUrl: string,
  kv: import("./company-settings").SettingsKv,
  deps: SkillSourceDeps & { loadPlaybook: () => Promise<import("./company-playbook").CompanyPlaybookView> }
 ): SkillSource {
  const sharedEntry = deps.sharedEntry;
  return createSkillSource({
    sharedEntry,
    sharedFiles: deps.sharedFiles ?? { "SKILL.md": { text: "", mimeType: "text/markdown" } },
    loadPlaybook: deps.loadPlaybook,
  });
}

const sharedEntry = await skillEntry(SHARED_SKILL_PATH, { "SKILL.md": skillMarkdown, "references/reorder-checklist.md": checklistMarkdown });

export function attachSkills(server: McpServer, tenant: ToolTenantContext, databaseUrl: string | undefined, kv: SettingsKv): void {
  const sharedFiles = {
    "SKILL.md": { text: skillMarkdown, mimeType: "text/markdown" },
    "references/reorder-checklist.md": { text: checklistMarkdown, mimeType: "text/markdown" }
  };
  const source = createCompanySkillsSource(tenant, databaseUrl ?? "", kv, {
    sharedFiles,
    sharedEntry,
    loadPlaybook: () => getCompanyPlaybook(tenant, databaseUrl, kv)
  });
  new SkillsExtension({ source, cacheHint: { ttlMs: 0, cacheScope: "private" } }).attach(server);
}
