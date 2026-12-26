import type { McpServer } from "@modelcontextprotocol/server";
import {
  skillEntry,
  SkillsExtension,
  type Skill,
  type SkillReadResult,
  type SkillSource
} from "@modelcontextprotocol/server/ext/skills";
import { getCompanyPlaybook, renderCompanyPlaybookSkill } from "./company-playbook";
import type { SettingsKv } from "./company-settings";
import type { ToolTenantContext } from "./tenant";
import skillMarkdown from "../skills/monthly-sales-review/SKILL.md?raw";
import reportTemplate from "../skills/monthly-sales-review/references/report-template.md?raw";

// The skill folder is bundled at build time, so it stays the single source of
// truth and the Worker never touches the filesystem at run time.
const SHARED_SKILL_PATH = "monthly-sales-review";
const COMPANY_SKILL_PATH = "company-playbook";

const sharedFiles: Record<string, { text: string; mimeType: string }> = {
  "SKILL.md": { text: skillMarkdown, mimeType: "text/markdown" },
  "references/report-template.md": { text: reportTemplate, mimeType: "text/markdown" }
};

const sharedEntry = await skillEntry(
  SHARED_SKILL_PATH,
  Object.fromEntries(Object.entries(sharedFiles).map(([path, file]) => [path, file.text]))
);

function sharedFilePath(uri: string): string | undefined {
  const prefix = `skill://${SHARED_SKILL_PATH}/`;
  return uri.startsWith(prefix) ? uri.slice(prefix.length) : undefined;
}

/**
 * One source per request. It decides which skills this caller may see: the
 * shared skill for everyone, plus the playbook of the company in the verified
 * tenant context (never a company ID from tool input). The playbook is read
 * once per request, so the entry's digest and the bytes it serves agree.
 */
function createSkillSource(tenant: ToolTenantContext, databaseUrl: string | undefined, kv: SettingsKv): SkillSource {
  let playbookPromise: ReturnType<typeof getCompanyPlaybook> | undefined;
  const playbook = () => (playbookPromise ??= getCompanyPlaybook(tenant, databaseUrl, kv));

  const companyEntry = async (): Promise<Skill> =>
    skillEntry(COMPANY_SKILL_PATH, { "SKILL.md": renderCompanyPlaybookSkill(await playbook()) });

  return {
    async list() {
      return { skills: [sharedEntry, await companyEntry()] };
    },
    async get(uri) {
      if (uri === sharedEntry.uri) return sharedEntry;
      const entry = await companyEntry();
      return uri === entry.uri ? entry : undefined;
    },
    async read(uri): Promise<SkillReadResult | undefined> {
      const path = sharedFilePath(uri);
      if (path !== undefined) {
        const file = sharedFiles[path];
        return file ? { text: file.text, mimeType: file.mimeType } : undefined;
      }
      const entry = await companyEntry();
      if (uri !== entry.uri) return undefined;
      return { text: renderCompanyPlaybookSkill(await playbook()), mimeType: "text/markdown" };
    }
  };
}

/**
 * Serves skills on one MCP server. The SDK's SkillsExtension registers
 * skills/list, skills/get, the skill:// resource template and the extension
 * capability; this module decides which skills are served and how they may be
 * cached. Every result can depend on the caller (the company playbook), so
 * they are all marked private: a shared cache must never hand one company's
 * answer to another.
 */
export function attachSkills(
  server: McpServer,
  tenant: ToolTenantContext,
  databaseUrl: string | undefined,
  kv: SettingsKv
): void {
  const extension = new SkillsExtension({
    source: createSkillSource(tenant, databaseUrl, kv),
    cacheHint: { ttlMs: 0, cacheScope: "private" }
  });
  extension.attach(server);
}
