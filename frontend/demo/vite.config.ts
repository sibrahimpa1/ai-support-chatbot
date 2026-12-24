/** Builds the static demo: the same app, with its server running in the page. */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const here = import.meta.dirname;
const app = resolve(here, "..");
// Saved demo data only fits the version that wrote it.
const build = createHash("sha256");
for (const file of readdirSync(resolve(here, "server")).sort()) build.update(readFileSync(resolve(here, "server", file)));
build.update(readFileSync(resolve(here, "generated/data.json")));

const out = resolve(app, "demo-dist");

const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'";

export default defineConfig({
  root: app,
  base: "/ai-support-chatbot/",
  define: { __BUILD__: JSON.stringify(build.digest("hex").slice(0, 12)) },
  resolve: { alias: [{ find: /^\.{1,2}\/runtime$/, replacement: resolve(here, "runtime.ts") }] },
  plugins: [
    react(),
    tailwindcss(),
    {
      name: "content-security-policy",
      apply: "build",
      transformIndexHtml: () => [{ tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: CSP }, injectTo: "head-prepend" }],
      // The snippet for other websites needs a server behind it.
      closeBundle: () => ["embed.js", "embed-demo.html", "embed-demo.css"].forEach((file) => rmSync(resolve(out, file), { force: true })),
    },
  ],
  build: { outDir: out, emptyOutDir: true, assetsInlineLimit: 0, sourcemap: false },
});
