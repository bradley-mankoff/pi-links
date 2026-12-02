import cloudflare from "@cloudflare/oxlint-config";
import { defineConfig } from "oxlint";

/**
 * Lint config for this repo: Cloudflare's preset, plus the six anti-slop rules vendored under
 * tools/oxlint/anti-slop. The preset's env and ignorePatterns are repeated here because Oxlint
 * 1.94+ reads them from the root config only. The ignore list adds this repo's agent and tracker
 * folders, which hold no code to lint, and the vendored plugin, which stays as anti-slop copied it.
 * Without that entry the preset reports style findings inside the copy, such as `curly` on bare
 * `return` bodies, and that code is anti-slop's, not this repo's (docs/lint.md).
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
    // The only typeof checks read JSON from bd and from the provider's wire, where the value is unknown at runtime, and this dependency-free package has no schema library to replace them.
    "anti-slop/no-runtime-typeof": "off",
    "anti-slop/no-shape-in-symbol-names": "error",
    "anti-slop/no-unknown-parameters": "error",
    "anti-slop/require-readable-spacing": "error",
    "anti-slop/require-safety-comment-for-type-assertion": "error",
  },
  overrides: [
    {
      files: ["tests/**"],
      rules: {
        // node:test's test() returns a promise its own runner tracks, so every test call is flagged.
        "typescript/no-floating-promises": "off",
        // The tests read OSC 8 links and colour codes out of pi-tui's output, which needs the escape character in regexes.
        "eslint/no-control-regex": "off",
      },
    },
  ],
});
