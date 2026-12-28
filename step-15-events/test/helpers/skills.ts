import { createHash } from "node:crypto";
import { postMcp, readBody } from "./mcp";

// Step 10: calling the skills methods on /mcp as a client would.

export type SkillEntry = {
  uri: string;
  frontmatter: { name: string; description: string; [key: string]: unknown };
  resources: { uri: string; digest: string; size: number }[];
};
export type ListResult = { skills: SkillEntry[]; cacheScope: string; ttlMs: number };
export type GetResult = { skill: SkillEntry; cacheScope: string };
export type ReadResult = { contents: { uri: string; text?: string; mimeType?: string }[]; cacheScope?: string };

export async function rpc<T>(token: string, method: string, params: Record<string, unknown> = {}, name?: string): Promise<{ result?: T; error?: { code: number; message: string } }> {
  const body = await readBody(await postMcp(token, method, params, name));
  return body as unknown as { result?: T; error?: { code: number; message: string } };
}

export const listSkills = (token: string) => rpc<ListResult>(token, "skills/list");
export const getSkill = (token: string, uri: string) => rpc<GetResult>(token, "skills/get", { uri });
export const readFile = (token: string, uri: string) => rpc<ReadResult>(token, "resources/read", { uri }, uri);

/** sha256:<hex> of the text's UTF-8 bytes, the digest a client checks every file against. */
export function digestOf(text: string): string {
  return `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
}
