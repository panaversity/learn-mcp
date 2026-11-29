/** Vite imports a file's text with the `?raw` suffix; this test-only import needs the type. */
declare module "*?raw" {
  const content: string;
  export default content;
}
