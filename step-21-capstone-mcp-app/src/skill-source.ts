import {
  skillEntry,
  type Skill,
  type SkillReadResult,
  type SkillSource
} from "@modelcontextprotocol/server/ext/skills";
import { renderCompanyPlaybookSkill, type CompanyPlaybookView } from "./company-playbook";

export const SHARED_SKILL_PATH = "weekly-reorder-review";
export const COMPANY_SKILL_PATH = "company-playbook";

export type SharedSkillFiles = Record<string, { text: string; mimeType: string }>;

export interface SkillSourceDeps {
  loadPlaybook: () => Promise<CompanyPlaybookView>;
  sharedSkillPath?: string;
  companySkillPath?: string;
  sharedFiles: SharedSkillFiles;
  sharedEntry: Skill;
}

export type { SkillSource };

function sharedFilePath(uri: string, sharedSkillPath: string): string | undefined {
  const prefix = `skill://${sharedSkillPath}/`;
  return uri.startsWith(prefix) ? uri.slice(prefix.length) : undefined;
}

export function createSkillSource(deps: SkillSourceDeps): SkillSource {
  const sharedSkillPath = deps.sharedSkillPath ?? SHARED_SKILL_PATH;
  const companySkillPath = deps.companySkillPath ?? COMPANY_SKILL_PATH;
  let playbookPromise: Promise<CompanyPlaybookView> | undefined;
  const playbook = () => (playbookPromise ??= deps.loadPlaybook());

  const companyEntry = async (): Promise<Skill> => {
    const view = await playbook();
    return skillEntry(companySkillPath, {
      "SKILL.md": renderCompanyPlaybookSkill(view.content, view.updatedAt)
    });
  };

  return {
    async list() {
      return { skills: [deps.sharedEntry, await companyEntry()] };
    },
    async get(uri) {
      if (uri === deps.sharedEntry.uri) return deps.sharedEntry;
      const entry = await companyEntry();
      return uri === entry.uri ? entry : undefined;
    },
    async read(uri): Promise<SkillReadResult | undefined> {
      const path = sharedFilePath(uri, sharedSkillPath);
      if (path !== undefined) {
        const file = deps.sharedFiles[path];
        return file ? { text: file.text, mimeType: file.mimeType } : undefined;
      }
      const entry = await companyEntry();
      if (uri !== entry.uri) return undefined;
      const view = await playbook();
      return {
        mimeType: "text/markdown",
        text: renderCompanyPlaybookSkill(view.content, view.updatedAt)
      };
    }
  };
}
