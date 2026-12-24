import { defineConfig } from "vite";

export default defineConfig({
  // Relative, so the build works from any folder.
  base: "./",
  worker: { format: "es" },
  build: { license: { fileName: "licenses.md" } },
});
