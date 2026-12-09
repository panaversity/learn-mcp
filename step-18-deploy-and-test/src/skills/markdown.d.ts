// Wrangler bundles .md files as text (the "rules" in wrangler.jsonc), so
// importing one gives its contents as a string.
declare module "*.md" {
  const text: string;
  export default text;
}
