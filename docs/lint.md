# Lint setup

This repo lints with Oxlint, using two sources of rules:

1. **`@cloudflare/oxlint-config`**, the shared preset, pinned at version 0.2.0 from its
   commit `4dd1bb82e63eac925f31917f22d09a8650b26bd5`. The preset builds on
   `@nkzw/oxlint-config` 4.1.0, and its `quality/*` rules come from that package.
2. **Six anti-slop rules, vendored** into `tools/oxlint/anti-slop/` from
   `dmmulroy/anti-slop` at commit `63dbb09f73438e550a6991dc6d778f979ffbf183` (its
   `package.json` says version 0.1.2). The preset did not turn these on, so this repo
   copies them and owns the copies.

The Human decided on 2026-12-02 (Factory question Q12) that every TypeScript project
lints this way. This file is the record of which anti-slop rules the preset covers, which
ones this repo vendors, and which ones it leaves out.

## Commands

- `npm run lint` runs `oxlint .` with `oxlint.config.ts`. It prints each finding and exits
  non-zero when there are any. At the commit that added this file it reports 166 errors:
  80 from the vendored anti-slop rules and 86 from the preset. Fixing them is separate work;
  the Project Manager files them as Beads.
- `npm test` is still the project check. It does not run the linter yet.

## Anti-slop rules

Each row is one rule in anti-slop's README or `src/`. "Preset rule" is the rule name in
`@cloudflare/oxlint-config` 0.2.0 that covers it. A rule is "covered" when the preset turns
it on under that name, so no vendored copy is needed.

| anti-slop rule | Status | Where it is on |
| --- | --- | --- |
| `oxc/no-accumulating-spread` (native) | Covered | Preset rule `oxc/no-accumulating-spread` |
| `no-array-filter-map` | Covered | Preset rule `quality/no-array-filter-map` |
| `no-reduce-accumulator-copy` | Covered | Preset rule `quality/no-reduce-accumulator-copy` |
| `no-chained-type-assertions` | Covered | Preset rule `quality/no-chained-type-assertions` |
| `no-conditional-empty-object-spread` | Covered | Preset rule `quality/no-conditional-empty-object-spread` |
| `no-known-value-widening` | Covered | Preset rule `quality/no-known-value-widening` |
| `no-object-parameters` | Covered | Preset rule `quality/no-object-parameters` |
| `no-reflect-apply` | Covered | Preset rule `quality/no-reflect-apply` |
| `no-reflect-get` | Covered | Preset rule `quality/no-reflect-get` |
| `no-unknown-returns` | Covered | Preset rule `quality/no-unknown-returns` |
| `no-unknown-type-aliases` | Covered | Preset rule `quality/no-unknown-type-aliases` |
| `no-unsafe-dictionary-type` | Covered | Preset rule `quality/no-unsafe-dictionary-type` |
| `no-widen-then-assert` | Covered | Preset rule `quality/no-widen-then-assert` |
| `no-module-mocking` | Vendored | `tools/oxlint/anti-slop/rules/no-module-mocking.ts`, rule `anti-slop/no-module-mocking` |
| `no-runtime-typeof` | Vendored | `tools/oxlint/anti-slop/rules/no-runtime-typeof.ts`, rule `anti-slop/no-runtime-typeof` |
| `no-shape-in-symbol-names` | Vendored | `tools/oxlint/anti-slop/rules/no-shape-in-symbol-names.ts`, rule `anti-slop/no-shape-in-symbol-names` |
| `no-unknown-parameters` | Vendored | `tools/oxlint/anti-slop/rules/no-unknown-parameters.ts`, rule `anti-slop/no-unknown-parameters` |
| `require-readable-spacing` | Vendored | `tools/oxlint/anti-slop/rules/require-readable-spacing.ts`, rule `anti-slop/require-readable-spacing` |
| `require-safety-comment-for-type-assertion` | Vendored | `tools/oxlint/anti-slop/rules/require-safety-comment-for-type-assertion.ts`, rule `anti-slop/require-safety-comment-for-type-assertion` |
| `no-manual-effect-error-tag`, `no-manual-tag-comparison`, `no-manual-tagged-construction`, `no-service-constructor-imports`, `prefer-effect-match` (the Effect group) | Not vendored | Opt-in rules for projects that use Effect. This repo does not use Effect. |

The preset's `quality/*` rules come from `@nkzw/oxlint-config`, not from anti-slop. The
comparison above matches rule names only. It does not check that the two implementations
agree on every input, so a reader who needs that should compare the rule source.

## Vendored files

The six rules are copied from anti-slop's `src/` with their relative imports unchanged, apart from the local edits listed under Updating:

- `rules/`: the six rule files listed above.
- `shared/scope.ts` and `shared/function-parameters.ts`: helpers that the
  `no-module-mocking` and `no-unknown-parameters` rules import.
- `vendor/eslint-stylistic/`: the `require-readable-spacing` engine, copied from ESLint
  Stylistic at commit `435c3ea0fd26a5fef9042c4b36b6e165fbbf8d08`, with its `LICENSE` and
  `UPSTREAM.md`.
- `LICENSE`: anti-slop's MIT license.
- `index.ts`: registers only the six vendored rules. anti-slop's own `index.ts` registers
  18 generic rules, and the preset already covers 12 of them, so this copy leaves those out.

The anti-slop test files (`src/**/*.test.ts`) are not copied. The `require-readable-spacing`
engine also depends on `@oxlint/plugins`, so that package is a dev dependency at exact
version 1.96.0, matching Oxlint.

## Rules switched off

Three rules are off, each with the reason in a comment in `oxlint.config.ts`:

- `typescript/no-floating-promises` is off for `tests/**`: node:test's `test()`
  returns a promise its own runner tracks, so every test call is flagged (23 findings).
- `eslint/no-control-regex` is off for `tests/**`: the tests read OSC 8 links and
  colour codes out of pi-tui's output, which needs the escape character in regexes
  (4 findings).
- `anti-slop/no-runtime-typeof` is off for the whole repo: the only `typeof` checks
  read JSON from bd and from the provider's wire, where the value is unknown at
  runtime, and this dependency-free package has no schema library to replace them
  (5 findings).

## Choices made when vendoring

- **Effect rules are not vendored.** The Human's decision covers "every TypeScript project",
  but anti-slop's README says to register the Effect rules only in repos that use Effect.
  Vendoring them here would add policy this repo does not follow. If the Human wants them,
  they can be copied from the same commit and enabled under `anti-slop-effect/`.
- **The vendored plugin is in `ignorePatterns`.** Without this entry the preset reports
  style findings inside the copy, such as `curly` on bare `return` bodies in
  `require-safety-comment-for-type-assertion.ts`. The copy is still loaded as a plugin;
  only the preset's rules skip it.
- **Lint scope is the whole repo.** `oxlint .` also covers `tests/` and `extensions/`, which
  the Bead does not ask to change. This means its findings appear in the run output.

## Updating

To update the preset, change the pin in `package.json` and run `npm install`. Then compare
the new rule list with the table above. To update the vendored rules, shallow-clone
anti-slop at the new commit, copy the files again, and record the new commit id at the top
of this file. Copying again overwrites these local edits, so reapply them:

- `rules/no-shape-in-symbol-names.ts` exports `noShapeInSymbolNamesRule`, where the copy
  exported `noForbiddenTermInSymbolNamesRule`, and `index.ts` imports it under the new name.
  Its helper is `isNonComputedMemberProperty`, not `isBorrowedMemberName`.
- `rules/no-module-mocking.ts` checks a computed member name against the `moduleMockMethods`
  set alone. The copy repeated the three names inline as well. Re-check that the preset still covers every row marked "Covered".
