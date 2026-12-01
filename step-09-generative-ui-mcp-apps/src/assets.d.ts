/**
 * Wrangler imports `.html` files as text (see the `rules` entry in
 * wrangler.jsonc), so the built widget pages arrive in the Worker as strings.
 * This declaration tells TypeScript the same thing.
 */
declare module "*.html" {
  const html: string;
  export default html;
}
