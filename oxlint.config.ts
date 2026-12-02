import cloudflare from "@cloudflare/oxlint-config";
import { defineConfig } from "oxlint";

/**
 * Lint config for this repo: Cloudflare's preset, plus the six anti-slop rules vendored under
 * tools/oxlint/anti-slop. The preset's env and ignorePatterns are repeated here because Oxlint
 * 1.94+ reads them from the root config only. The ignore list adds this repo's agent and tracker
 * folders, which hold no code to lint, and the vendored plugin, which stays as it was copied from
 * anti-slop so that a lint run does not rewrite it (docs/lint.md).
 */
export default defineConfig({
  extends: [cloudflare],
  env: cloudflare.env,
  ignorePatterns: [
    ...cloudflare.ignorePatterns,
    ".beads/**",
    ".archon/**",
    ".gitnexus/**",
    "tools/oxlint/anti-slop/**",
  ],
  jsPlugins: [
    { name: "anti-slop", specifier: "./tools/oxlint/anti-slop/index.ts" },
  ],
  rules: {
    "anti-slop/no-module-mocking": "error",
    "anti-slop/no-runtime-typeof": "error",
    "anti-slop/no-shape-in-symbol-names": "error",
    "anti-slop/no-unknown-parameters": "error",
    "anti-slop/require-readable-spacing": "error",
    "anti-slop/require-safety-comment-for-type-assertion": "error",
  },
});
