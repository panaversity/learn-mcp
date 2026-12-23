// Wrangler imports .html files as text modules (its default rules), so
// `import page from "...html"` gives the file's contents as a string.
declare module "*.html" {
  const html: string;
  export default html;
}
