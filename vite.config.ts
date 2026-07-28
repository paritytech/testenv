import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import vue from "@vitejs/plugin-vue";
import { defineConfig, type Plugin } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const WEB = fileURLToPath(new URL("web", import.meta.url));
const MODEL = fileURLToPath(new URL("web/model.json", import.meta.url));

/**
 * Inject the generated data document into the page as `#data`.
 *
 * `scripts/gen-data.py` writes web/model.json from the YAML definitions; this
 * puts it in the HTML so the app can read it synchronously without a fetch, which
 * keeps the published page a single file that works offline.
 *
 * `</` is escaped because a literal `</script>` in the payload would close the
 * host element early. `\/` is a valid JSON escape for `/`.
 */
function injectModel(): Plugin {
  return {
    name: "testenv-inject-model",
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        let payload: string;
        try {
          payload = readFileSync(MODEL, "utf8").trim();
        } catch {
          throw new Error(
            "web/model.json is missing — run `scripts/gen-data.py` first " +
              "(or use `just site` / `just dev`, which do it for you).",
          );
        }
        return html.replace(
          "</body>",
          `  <script id="data" type="application/json">${payload.replace(
            /<\//g,
            "<\\/",
          )}</script>\n  </body>`,
        );
      },
    },
  };
}

export default defineConfig({
  root: WEB,
  // Relative asset URLs, so the built page works from any path.
  base: "./",
  plugins: [
    vue(),
    injectModel(),
    // Inlines the JS and CSS into index.html. The published page must be one file
    // with no external requests: strict CSP, works offline, GitHub Pages.
    viteSingleFile({ removeViteModuleLoader: true }),
  ],
  build: {
    outDir: fileURLToPath(new URL("site", import.meta.url)),
    emptyOutDir: true,
    // Most of the bundle is the Vue runtime, which nobody reads. Read the sources
    // in web/ instead — that is the point of them being real files.
    minify: true,
    // Single file, so nothing may be split out.
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    cssCodeSplit: false,
  },
});
