/**
 * Step 21 extra (skills): two skills served over the Skills over MCP extension.
 *
 * - `weekly-reorder-review` is a file in `skills/`, identical for every company.
 *   It is the procedure: which tools to call, in what order, and what to say.
 * - `company-playbook` is generated per request from the signed-in company's row
 *   in Neon. It is the part a static prompt cannot do: the server already knows
 *   who is calling, so each company gets its own rules and approvers.
 *
 * Both entries are built once per MCP server (one request), so `skills/list`,
 * `skills/get` and `resources/read` in the same request see the same bytes and
 * the same digest. The cache hint is private and uncached, because a per-company
 * answer must never enter a shared cache.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import {
  type Skill,
  type SkillReadResult,
  type SkillSource,
  SkillsExtension,
  skillEntry,
} from "@modelcontextprotocol/server/ext/skills";
import weeklyReorderReviewMarkdown from "../skills/weekly-reorder-review/SKILL.md";
import type { Database } from "./db";
import type { Identity } from "./identity";
import { loadPlaybook, playbookMarkdown } from "./playbook";

export const SKILL_URIS = {
  weeklyReorderReview: "skill://weekly-reorder-review/SKILL.md",
  companyPlaybook: "skill://company-playbook/SKILL.md",
} as const;

type ServedSkills = { entries: Skill[]; files: Map<string, string> };

export function buildSkills(identity: Identity, db: Database): Promise<ServedSkills> {
  return db.forTenant(identity.orgId, async (session) => {
    const settings = await loadPlaybook(session);
    const playbookText = playbookMarkdown(identity.orgName, settings);

    const [shared, playbook] = await Promise.all([
      skillEntry("weekly-reorder-review", { "SKILL.md": weeklyReorderReviewMarkdown }),
      skillEntry("company-playbook", { "SKILL.md": playbookText }),
    ]);

    return {
      entries: [shared, playbook],
      files: new Map<string, string>([
        [SKILL_URIS.weeklyReorderReview, weeklyReorderReviewMarkdown],
        [SKILL_URIS.companyPlaybook, playbookText],
      ]),
    };
  });
}

export function registerSkills(
  server: McpServer,
  { identity, db }: { identity: Identity; db: Database },
): void {
  let built: Promise<ServedSkills> | undefined;
  const served = () => (built ??= buildSkills(identity, db));

  const source: SkillSource = {
    async list() {
      const { entries } = await served();
      return { skills: entries };
    },
    async get(uri) {
      const { entries } = await served();
      return entries.find((entry) => entry.uri === uri);
    },
    async read(uri): Promise<SkillReadResult | undefined> {
      const { files } = await served();
      const text = files.get(uri);
      return text === undefined ? undefined : { text, mimeType: "text/markdown" };
    },
  };

  new SkillsExtension({
    source,
    cacheHint: { ttlMs: 0, cacheScope: "private" },
  }).attach(server);
}
