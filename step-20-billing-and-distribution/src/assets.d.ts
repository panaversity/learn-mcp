/**
 * Wrangler imports `.html` files as text (see the `rules` entry in
 * wrangler.jsonc), so the built widget pages arrive in the Worker as strings.
 * This declaration tells TypeScript the same thing.
 */
declare module "*.html" {
  const html: string;
  export default html;
}

/**
 * Step 10: the shared skill is a real `SKILL.md` in `skills/`, imported as text
 * through the same kind of Wrangler rule, so the repository holds the file a
 * person can read rather than a string buried in TypeScript.
 */
declare module "*.md" {
  const markdown: string;
  export default markdown;
}
