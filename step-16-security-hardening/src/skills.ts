/**
 * Step 10: the server's skills, served with the Skills over MCP extension.
 *
 * Two skills, deliberately different in where they come from:
 *
 * - `monthly-sales-review` is a file in `skills/`, identical for every company. It
 *   is procedural know-how: which tools to call, in what order, and how to write
 *   the summary. Wrangler imports it as text (see the `rules` entry), so it is
 *   versioned in the repository next to the tools it describes.
 * - `company-playbook` is generated per request from the signed-in company's row
 *   in Neon. It is the part a plugin cannot do: the server already knows who is
 *   calling, so it can serve each company its own targets and terms.
 *
 * Both entries are built once per MCP server (one request), so `skills/list`,
 * `skills/get` and `resources/read` in the same request see the same bytes and the
 * same digest. Caching is `ttlMs: 0` and `private`: a per-company answer must
 * never enter a shared cache where another company could read it.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import {
  type Skill,
  type SkillReadResult,
  type SkillSource,
  SkillsExtension,
  skillEntry,
} from "@modelcontextprotocol/server/ext/skills";
import monthlySalesReviewMarkdown from "../skills/monthly-sales-review/SKILL.md";
import type { Database } from "./db";
import type { Identity } from "./identity";
import { loadPlaybook, playbookMarkdown } from "./playbook";

/** One stable URI per skill. Clients read the file at this URI with resources/read. */
export const SKILL_URIS = {
  monthlySalesReview: "skill://monthly-sales-review/SKILL.md",
  companyPlaybook: "skill://company-playbook/SKILL.md",
} as const;

type ServedSkills = {
  entries: Skill[];
  files: Map<string, string>;
};

/**
 * Build both entries. `skillEntry` computes the digest and size the client checks
 * the file against, and validates the frontmatter, so a malformed skill fails here
 * (in a test) rather than in a client.
 */
async function buildSkills(identity: Identity, db: Database): Promise<ServedSkills> {
  const settings = await loadPlaybook(db, identity.orgId);
  const playbookText = playbookMarkdown(identity.orgName, settings);

  const [shared, playbook] = await Promise.all([
    skillEntry("monthly-sales-review", { "SKILL.md": monthlySalesReviewMarkdown }),
    skillEntry("company-playbook", { "SKILL.md": playbookText }),
  ]);

  return {
    entries: [shared, playbook],
    files: new Map([
      [SKILL_URIS.monthlySalesReview, monthlySalesReviewMarkdown],
      [SKILL_URIS.companyPlaybook, playbookText],
    ]),
  };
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
    // Private and uncached: the playbook depends on who is calling.
    cacheHint: { ttlMs: 0, cacheScope: "private" },
  }).attach(server);
}
