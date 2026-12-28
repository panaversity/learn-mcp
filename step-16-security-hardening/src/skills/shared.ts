import { skillEntry, type Skill } from "@modelcontextprotocol/server/ext/skills";
import skillMd from "../../skills/monthly-sales-review/SKILL.md";
import widgetsMd from "../../skills/monthly-sales-review/references/widgets.md";

/**
 * The skills every company gets: plain files in skills/, versioned in Git next
 * to the tools they describe (the `metadata.version` in each SKILL.md says
 * which version of the playbook it is). They hold no company's data, so they
 * read the same for everyone; the tools they call are what scope the data.
 */

/** Every served skill URI starts with this: skill://stockroom/<skill>/<file>. */
export const SKILL_BASE_URI = "skill://";
export const SKILL_PREFIX = "stockroom";

export interface ServedSkill {
  entry: Skill;
  /** File path inside the skill folder (SKILL.md, references/...) → its text. */
  files: Record<string, string>;
}

const SHARED_FILES: Record<string, Record<string, string>> = {
  "monthly-sales-review": {
    "SKILL.md": skillMd,
    "references/widgets.md": widgetsMd,
  },
};

/**
 * Builds the shared skills' entries: a digest and size for every file, and the
 * frontmatter read from SKILL.md. skillEntry also checks the Agent Skills rules
 * (the name matches the folder, a description is there) and throws if not.
 * It is cheap (two small files), so it runs per request rather than being kept
 * in the Worker's memory.
 */
export async function sharedSkills(): Promise<ServedSkill[]> {
  return Promise.all(
    Object.entries(SHARED_FILES).map(async ([name, files]) => ({
      entry: await skillEntry(`${SKILL_PREFIX}/${name}`, files, { baseUri: SKILL_BASE_URI }),
      files,
    })),
  );
}
