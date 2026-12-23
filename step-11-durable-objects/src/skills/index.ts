import type { McpServer } from "@modelcontextprotocol/server";
import { SkillsExtension, type SkillSource } from "@modelcontextprotocol/server/ext/skills";
import type { TenantContext } from "../tenant";
import { companyPlaybookSkill } from "./company-playbook";
import { SKILL_BASE_URI, sharedSkills, type ServedSkill } from "./shared";

/**
 * Step 10: Skills over MCP (io.modelcontextprotocol/skills).
 *
 * The SDK's SkillsExtension does the protocol work: it declares the extension
 * in the server's capabilities, answers skills/list and skills/get, and serves
 * each skill's files through resources/read on skill:// URIs. We give it a
 * SkillSource: the three questions "which skills?", "this one?" and "this
 * file?", answered for THIS request's tenant.
 *
 * The server is built per request (server.ts), so the source is too, and the
 * answers can depend on who is calling.
 */

/**
 * Results are cached only by the caller's own client ("private"), never by a
 * shared cache, because what is listed depends on who asks. 60 seconds is
 * short enough that a changed skill is picked up quickly.
 */
const CACHE_HINT = { ttlMs: 60_000, cacheScope: "private" } as const;

function skillSource(load: () => Promise<ServedSkill[]>): SkillSource {
  return {
    async list() {
      return { skills: (await load()).map((s) => s.entry) };
    },
    async get(uri) {
      return (await load()).find((s) => s.entry.uri === uri)?.entry;
    },
    async read(uri) {
      for (const skill of await load()) {
        // The entry's folder: skill://stockroom/<name>/ (SKILL.md's URI minus the file name).
        const folder = skill.entry.uri.slice(0, -"SKILL.md".length);
        if (!uri.startsWith(folder)) continue;
        const text = skill.files[uri.slice(folder.length)];
        if (text === undefined) return undefined;
        return { text, mimeType: "text/markdown" };
      }
      return undefined;
    },
  };
}

/**
 * The shared skills (the same for everyone) plus this company's playbook.
 * The tenant comes from the verified token (server.ts), never from a request
 * parameter: skills/list and skills/get take no company, and a skill URI names
 * no company, so there is nothing a caller could change to see another one.
 */
export function registerSkills(server: McpServer, kv: KVNamespace, databaseUrl: string, tenant: TenantContext): void {
  const load = async () => [...(await sharedSkills()), await companyPlaybookSkill(kv, databaseUrl, tenant)];
  const extension = new SkillsExtension({
    source: skillSource(load),
    baseUri: SKILL_BASE_URI,
    cacheHint: CACHE_HINT,
  });
  extension.attach(server);
}
