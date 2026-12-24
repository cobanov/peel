import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig, type Plugin } from "vite";

/** Adds the licenses that Vite does not collect, of files that are copied or that only the worker uses. */
const notices: Plugin = {
  name: "notices",
  apply: "build",
  writeBundle({ dir = "dist" }) {
    appendFileSync(join(dir, "licenses.md"), readFileSync("notices.md"));
  },
};

export default defineConfig({
  // Relative, so the build works from any folder.
  base: "./",
  worker: { format: "es" },
  build: { license: { fileName: "licenses.md" } },
  plugins: [notices],
});
