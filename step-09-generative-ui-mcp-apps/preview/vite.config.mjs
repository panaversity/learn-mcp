// Dev server for the widget preview host (npm run widgets:preview).
// It is never deployed; it only reads the built widgets from dist/widgets/.
import { defineConfig } from "vite";

export default defineConfig({
  root: import.meta.dirname,
  server: { port: 5199, strictPort: true, fs: { allow: [".."] } },
});
