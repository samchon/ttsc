# `@ttsc/lint`

![banner of @ttsc/lint](https://ttsc.dev/og.jpg)

[![GitHub license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/samchon/ttsc/blob/master/LICENSE) [![NPM Version](https://img.shields.io/npm/v/@ttsc/lint.svg)](https://www.npmjs.com/package/@ttsc/lint) [![NPM Downloads](https://img.shields.io/npm/dm/@ttsc/lint.svg)](https://www.npmjs.com/package/@ttsc/lint) [![Build Status](https://github.com/samchon/ttsc/workflows/test/badge.svg)](https://github.com/samchon/ttsc/actions?query=workflow%3Atest) [![Guide Documents](https://img.shields.io/badge/Guide-Documents-forestgreen)](https://ttsc.dev/docs) [![Discord Badge](https://img.shields.io/badge/discord-samchon-d91965?style=flat&labelColor=5866f2&logo=discord&logoColor=white&link=https://discord.gg/E94XhzrUCZ)](https://discord.gg/E94XhzrUCZ)

A linter and formatter. Co-protagonist of the [`ttsc`](https://ttsc.dev) toolchain, paired with `ttsc`, it replaces `eslint` and covers most of `prettier`.

720+ rules across 21 families. Lint violations surface as `error TSxxxxx` from a single compile pass; the formatter applies via `ttsc format`.

## Demonstration

Given this file:

```typescript
// src/index.ts
var x: number = 3;
let y: number = 4;
const z: string = 5;

console.log(x + y + z);
```

Run `ttsc` with `@ttsc/lint` enabled (see [Setup](#setup)):

```bash
$ pnpm ttsc
src/index.ts:3:7 - error TS2322: Type 'number' is not assignable to type 'string'.

3 const z: string = 5;
        ~

src/index.ts:2:5 - error TS17397: [prefer-const] Use const instead of let.

2 let y: number = 4;
      ~~~~~~~~~~~~~

src/index.ts:1:1 - error TS11966: [no-var] Unexpected var, use let or const instead.

1 var x: number = 3;
  ~~~~~~~~~~~~~~~~~~

Found 3 errors in the same file, starting at: src/index.ts:3
```

Type errors (`TS2322`) and lint violations (`TS17397`, `TS11966`) come out together. No second tool, no second CI step.

## Diagnostic code compatibility

Every built-in rule has a unique positive numeric code in the reserved `TS9000` through `TS17999` band. These assignments are kept in an append-only ledger: adding a built-in rule does not renumber existing rules, and a removed rule's code is not reused. The LSP surface continues to expose the rule ID, such as `no-var`, in its diagnostic `code` field.

The ledger introduction preserved every legacy code that was already unique. For each pre-existing collision group, the alphabetically first rule kept the shared legacy code and every other rule received an available code. Those resolved assignments are now frozen by the same append-only policy.

Rules contributed by another Go package share the same collision-free band. Their codes are deterministic for an unchanged complete set of loaded contributors and do not depend on registration order. Adding or removing a contributor recomputes assignments for that complete contributor set and can change contributor codes, but never changes a built-in assignment.

The Go host API `RuleCode` also accepts an unregistered name and returns a provisional assignment for the loaded set plus that name. This lookup does not register the name or change the cached codes of loaded contributors; register the rule before using its code as a loaded diagnostic identity.

## Setup

```bash
npm install -D ttsc @ttsc/lint typescript
```

Drop a `lint.config.ts` next to your `tsconfig.json`:

```ts
// lint.config.ts
import type { ITtscLintConfig } from "@ttsc/lint";

export default {
  format: {
    printWidth: 100,
    singleQuote: true,
    trailingComma: "all",
  },
  rules: {
    "no-var": "error",
    "prefer-const": "error",
    "typescript/no-explicit-any": "error",
    "typescript/no-floating-promises": "error",
  },
} satisfies ITtscLintConfig;
```

Run your normal `ttsc` or `ttsx`:

```bash
npx ttsc
npx ttsx src/index.ts
```

Errors fail the command; warnings print without affecting the exit code. Under `ttsx`, errors stop the program before your entrypoint runs.

`ttsc fix` applies every autofix the enabled rules offer, lint and format together. Writes results back to disk, then re-runs type-check + lint. `ttsc format` runs the format rule set through the same dataflow.

```bash
npx ttsc fix
npx ttsc format
```

`ttsc fix` is a one-shot project pass and rejects `--watch`, single-file mode, and `--emit`. Fixes are written to disk before the recheck runs, so source stays modified even when the command exits non-zero on remaining errors. Recommended flow: run `ttsc fix` locally, commit, then have CI run `ttsc --noEmit` to gate on zero remaining errors.

## Format

Configure the formatter through the `format` block in `lint.config.ts`. Keys mirror `.prettierrc`; the presence of the block, even empty `format: {}`, enables the always-on format rules at Prettier defaults so `ttsc format` rewrites your source to match.

See [Format scope](https://ttsc.dev/docs/lint/format#scope) for the token spacing and line breaks that `ttsc format` applies.

```ts
// lint.config.ts
import type { ITtscLintConfig } from "@ttsc/lint";

export default {
  format: {
    printWidth: 100,
    singleQuote: true,
    trailingComma: "all",
    sortImports: {
      order: ["<BUILTIN_MODULES>", "", "<THIRD_PARTY_MODULES>", "", "^[./]"],
      unsafeSortRuntimeImports: true, // accepts module evaluation reordering
    },
    sortExports: true,
    jsDoc: true,
  },
  rules: { "no-var": "error" },
} satisfies ITtscLintConfig;
```

`ttsc check` does **not** fail on formatting by default. It surfaces format diagnostics only when you opt in with `format.severity`. `ttsc format` runs the active format rules across the project and writes results to disk regardless of `severity`.

Each `format` key controls one behavior:

| Config key | Effect |
| --- | --- |
| `severity` (default `"off"`) | Check-time diagnostic level for formatting. Does not gate `ttsc format`. |
| `semi` | Insert trailing semicolons on ASI-terminated statements, and own the member separator in interface, type-literal, mapped-type, and class bodies. |
| `singleQuote` | Convert quoted strings to the preferred quote style. |
| `arrowParens` | Add or remove parens around a single arrow parameter. |
| `bracketSpacing` | Spaces inside object and named-import/export braces. |
| `quoteProps` | Quote or unquote object property keys. |
| `trailingComma` | Add trailing commas to multi-line lists. |
| `printWidth`, `tabWidth`, `useTabs`, `endOfLine` | Column-aware line reflow. Object/array literals, call/new arguments, and named import/export clauses break across lines when their flat form overflows the budget. |
| `sortImports` (opt-in) | Sort named specifiers and erased type-only imports. Runtime declaration sorting requires `unsafeSortRuntimeImports`. |
| `sortExports` (opt-in) | Sort named exports and re-exports, and place movable exported declarations first. |
| `jsDoc` (on by default) | Rename JSDoc tag synonyms, and sort tags with `sortTags`. |

Set `sortImports` and `sortExports` to enable either sorter. The `format` block also applies several keyless layout behaviors, including statement splitting, indentation, and whitespace normalization. Set `jsDoc: false` to disable JSDoc normalization.

The safe default preserves the source order of every runtime-bearing import, including default, namespace, named, and bare imports, because each form can evaluate its dependency module. It still alphabetizes named specifiers within one declaration and can sort or merge a block made entirely of erased `import type` declarations. Set `unsafeSortRuntimeImports: true` only when every dependency in the block is order-independent. `combineTypeAndValue` affects a mixed type/value block only under that unsafe opt-in.

Use `sortExports` when re-exported modules can evaluate in any order. Set `sortExports: { exportedFirst: false }` to sort export lists and re-exports while preserving declaration order. See the [format guide](https://ttsc.dev/docs/lint/format#sortexports).

Formatting is configured **only** through the `format` block. The `rules` map is for lint rules; a `format/*` id placed there is ignored with a warning. To turn a format behavior off, set its `format` key (for example `trailingComma: "none"`), not a `rules` entry.

## Rules

Lint rules are off until you enable them in `lint.config.ts`. Severity values: `"error"` fails the build, `"warning"` prints without affecting the exit code, `"off"` disables the rule.

```ts
// lint.config.ts
export default {
  rules: {
    "no-var": "error",
    "eqeqeq": "error",
    "prefer-template": "warning",
    "typescript/no-non-null-assertion": "off",
  },
} satisfies ITtscLintConfig;
```

Rules with options use an ESLint-style tuple such as `["error", { allowElseIf: false }]`. A built-in rule whose typed setting is severity-only accepts no payload, even while it is `"off"`; the engine reports an invalid configuration instead of silently discarding the extra value.

Rule IDs use ESLint-style kebab-case and slash namespaces, `no-var`, `react/jsx-key`, `testing-library/prefer-screen-queries`. The exported `ITtscLintRules` type is the intersection of family-specific interfaces such as `ITtscLintCoreRules`, `ITtscLintTypeScriptRules`, `ITtscLintReactRules`, and `ITtscLintVitestRules`, so users can type a whole config or a narrower family-shaped object.

Each rule below links to its TypeScript fixture under [`packages/lint/test/testdata/corpus/`](https://github.com/samchon/ttsc/tree/master/packages/lint/test/testdata/corpus).

<!--
AGENT INSTRUCTIONS, adding a new rule family or a new rule.

Family section shape (one `### <Family display name>` heading per family, alphabetical
by display name):

    ### <Family display name>

    <One-sentence summary of what this family covers, the "what".>

    <One short paragraph elaborating, the "why" / scope notes / known limits.>

    Source: [`<upstream-package>`](https://github.com/<org>/<repo>), [optional second source](https://…).

    - [`<rule-id>`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/<fixture-name>.ts): <short description ending in a period>.

Rules:

- Bullet shape is `- [\`<rule-id>\`](url): description.`: colon as separator, lowercase
  description, ending in a period. No em-dash separator. Bullets sort alphabetically
  by rule id within the family.
- The fixture path is `packages/lint/test/testdata/corpus/<rule-id>.ts` for core rules,
  `packages/lint/test/testdata/corpus/<family>-<rule-id>.ts(x)` for namespaced families
  (`.tsx` only when the snippet uses JSX). Create the fixture before linking.
- Do NOT put license parentheticals on the `Source:` line (e.g. ` (MIT)`,
  ` (BSD-3-Clause)`). Reader can click the link and see for themselves.
- Do NOT mention Go test files. Every bullet links to a `packages/lint/test/testdata/corpus/`
  fixture; if a fixture does not exist yet, create one before adding the bullet.
- Update both this README **and** `website/src/content/docs/lint/rules/<family>.mdx`
  in the same change. The mdx file uses the same colon form (`- \`<rule-id>\`: <desc>.`)
  with no em-dashes; keep the rule list in sync between the two.
- After landing the bullet, append the upstream plugin link to the `## References`
  section below and update its `### Claim ownership` paragraph if a new family
  joined the family list.
-->

### ESLint core

Generic ESLint-compatible rules that apply to both JavaScript and TypeScript source. Every rule listed here corresponds 1-to-1 with an ESLint core rule of the same kebab-case id, so projects migrating from ESLint can paste their rule severities into `lint.config.ts` without renaming anything. TypeScript-only rules and `@typescript-eslint` extensions live under `typescript/*` in [TypeScript](#typescript), `@ttsc/lint` does not accept legacy bare names or `@typescript-eslint/*` aliases for those.

Source: [ESLint core rules](https://eslint.org/docs/latest/rules/).

- [`camelcase`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/camelcase.ts): reject identifier declarations that aren't camelCase or PascalCase, snake_case bindings are flagged.
- [`complexity`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/complexity.ts): reject function bodies whose cyclomatic complexity exceeds twenty (default ESLint threshold).
- [`consistent-return`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/consistent-return.ts): reject functions where some `return` statements return a value and others fall through without one.
- [`curly`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/curly.ts): require block statements for every `if`, `else`, `while`, `for`, and `do` body. Reject the single-statement shorthand.
- [`default-case`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/default-case.ts): require `switch` statements to include a `default` clause.
- [`default-case-last`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/default-case-last.ts): require the `default` clause of a `switch` statement to appear last.
- [`default-param-last`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/default-param-last.ts): keeps parameters with default values at the end of the list.
- [`dot-notation`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/dot-notation.ts): prefers dot property access when a string-literal key is a valid identifier and the types let a dot read it.
- [`eqeqeq`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/eqeqeq.ts): requires strict equality operators.
- [`for-direction`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/for-direction.ts): catches loop counters updated in the wrong direction.
- [`getter-return`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/getter-return.ts): require a `get` accessor or the `get` of a property descriptor to return a value on every reachable exit.
- [`grouped-accessor-pairs`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/grouped-accessor-pairs.ts): require the `get` and `set` accessors of a property to be declared adjacent in a class body or an object literal.
- [`guard-for-in`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/guard-for-in.ts): require a `for...in` body to be wrapped in an `if` statement (or to skip iterations with a leading `if (...) continue`) so inherited keys are guarded, matching ESLint core's structural check.
- [`id-length`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/id-length.ts): reject identifier names shorter than two characters.
- [`init-declarations`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/init-declarations.ts): require every `var` / `let` declaration to be initialized at its declaration site.
- [`max-classes-per-file`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/max-classes-per-file.ts): reject a source file that declares more than one class.
- [`max-depth`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/max-depth.ts): reject statements nested deeper than four levels in a function or at the top level of a file.
- [`max-lines`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/max-lines.ts): reject a source file whose total line count exceeds three hundred.
- [`max-lines-per-function`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/max-lines-per-function.ts): reject a function that spans more than fifty lines.
- [`max-nested-callbacks`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/max-nested-callbacks.ts): reject callbacks nested deeper than ten levels.
- [`max-params`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/max-params.ts): reject functions and function types with more than three parameters.
- [`max-statements`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/max-statements.ts): reject function bodies whose statement count exceeds ten.
- [`no-alert`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-alert.ts): rejects `alert`, `confirm`, and `prompt`.
- [`no-array-constructor`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-array-constructor.ts): rejects `Array` constructor calls.
- [`no-async-promise-executor`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-async-promise-executor.ts): rejects async Promise executors.
- [`no-await-in-loop`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-await-in-loop.ts): reject explicit and implicit awaits evaluated in repeated loop positions.
- [`no-bitwise`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-bitwise.ts): rejects bitwise operators.
- [`no-caller`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-caller.ts): rejects `arguments.caller` and `arguments.callee`.
- [`no-case-declarations`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-case-declarations.ts): rejects lexical declarations directly inside `case` clauses.
- [`no-class-assign`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-class-assign.ts): rejects reassignment of class declarations.
- [`no-compare-neg-zero`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-compare-neg-zero.ts): rejects comparisons against `-0`.
- [`no-cond-assign`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-cond-assign.ts): rejects assignments inside conditions.
- [`no-console`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-console.ts): rejects every use of a member of the global `console`, called or not.
- [`no-constant-condition`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-constant-condition.ts): rejects constant conditions.
- [`no-constructor-return`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-constructor-return.ts): reject `return X;` (with a value) inside a class constructor.
- [`no-continue`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-continue.ts): rejects `continue` statements.
- [`no-control-regex`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-control-regex.ts): rejects control characters in regular expression literals and `RegExp` strings.
- [`no-debugger`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-debugger.ts): rejects `debugger` statements.
- [`no-delete-var`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-delete-var.ts): rejects deleting variables.
- [`no-dupe-args`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-dupe-args.ts): rejects duplicate function parameters.
- [`no-dupe-class-members`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-dupe-class-members.ts): reject two declarations of the same member on a single class.
- [`no-dupe-else-if`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-dupe-else-if.ts): rejects duplicate or logically covered `else if` conditions.
- [`no-dupe-keys`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-dupe-keys.ts): rejects duplicate object keys.
- [`no-duplicate-case`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-duplicate-case.ts): rejects duplicate `switch` case labels.
- [`no-duplicate-imports`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-duplicate-imports.ts): reject a repeated module specifier when the import declarations could be merged into one; `allowSeparateTypeImports` and `includeExports` match the ESLint options.
- [`no-else-return`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-else-return.ts): reject an `else` block whose preceding `if` branch returns on every path.
- [`no-empty`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-empty.ts): rejects uncommented empty blocks and switches; `allowEmptyCatch` accepts empty catches.
- [`no-empty-character-class`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-empty-character-class.ts): rejects empty regex character classes.
- [`no-empty-function`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-empty-function.ts): rejects uncommented empty functions unless their category is allowed.
- [`no-empty-named-blocks`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-empty-named-blocks.ts): rejects empty named import/export clauses (`import {} from "x"`, `export {}`).
- [`no-empty-pattern`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-empty-pattern.ts): rejects empty destructuring patterns.
- [`no-empty-static-block`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-empty-static-block.ts): rejects uncommented empty class static blocks.
- [`no-eq-null`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-eq-null.ts): rejects loose null comparisons.
- [`no-eval`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-eval.ts): rejects `eval`.
- [`no-ex-assign`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-ex-assign.ts): rejects reassignment of caught exceptions.
- [`no-extend-native`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-extend-native.ts): reject assignments to a built-in prototype such as `Array.prototype.foo = bar`.
- [`no-extra-bind`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-extra-bind.ts): rejects `.bind(thisArg)` on arrows and regular functions that never read their own `this`, while preserving partial application.
- [`no-extra-boolean-cast`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-extra-boolean-cast.ts): rejects redundant boolean casts.
- [`no-fallthrough`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-fallthrough.ts): rejects `switch` cases whose end is reachable and that lack an intentional `// falls through` comment before the next label.
- [`no-func-assign`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-func-assign.ts): rejects reassignment of function declarations.
- [`no-implicit-coercion`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-implicit-coercion.ts): prefer named conversions to `!!x`, `+x`, `-(-x)`, `x * 1`, `x - 0`, and empty-string concatenation, and a comparison to `~list.indexOf(x)`; authors check BigInt acceptance and primitive hints.
- [`no-import-assign`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-import-assign.ts): resolves imported bindings through the checker and rejects assignments, destructuring and loop writes, plus direct namespace mutations such as `ns.x = ...` and `Object.assign(ns, value)`.
- [`no-inner-declarations`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-inner-declarations.ts): rejects block functions with legacy sloppy semantics; `"both"` also checks nested `var` declarations.
- [`no-invalid-this`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-invalid-this.ts): reject `this` references outside any function, method, accessor, class field, or class static block; an arrow function does not count as one.
- [`no-irregular-whitespace`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-irregular-whitespace.ts): rejects irregular whitespace.
- [`no-iterator`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-iterator.ts): rejects `__iterator__`.
- [`no-labels`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-labels.ts): rejects labels.
- [`no-lone-blocks`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-lone-blocks.ts): rejects unnecessary standalone blocks.
- [`no-lonely-if`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-lonely-if.ts): rejects `if` as the only statement in an `else`.
- [`no-loop-func`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-loop-func.ts): reject loop-created closures only when they capture bindings that can change between iterations.
- [`no-loss-of-precision`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-loss-of-precision.ts): rejects number literals that lose precision.
- [`no-magic-numbers`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-magic-numbers.ts): reject inline numeric literals that no `const`, property, or enum member names. `0`, `1`, `-1`, array indices, and the radix of `parseInt` are exempt.
- [`no-misleading-character-class`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-misleading-character-class.ts): rejects regex character classes that spell one visible character with several code points.
- [`no-mixed-operators`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-mixed-operators.ts): reject mixing different operators from one precedence group (e.g. `a && b || c`, `a + b * c`) without parentheses.
- [`no-multi-assign`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-multi-assign.ts): rejects chained assignments.
- [`no-multi-str`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-multi-str.ts): rejects multiline string escapes.
- [`no-negated-condition`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-negated-condition.ts): rejects negated conditions with an `else`.
- [`no-nested-ternary`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-nested-ternary.ts): rejects nested ternary expressions.
- [`no-new`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-new.ts): rejects `new` expressions used only for side effects.
- [`no-new-func`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-new-func.ts): rejects `Function` constructors.
- [`no-new-symbol`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-new-symbol.ts): reject `new Symbol(...)`.
- [`no-new-wrappers`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-new-wrappers.ts): rejects primitive wrapper constructors.
- [`no-obj-calls`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-obj-calls.ts): rejects calling global objects as functions.
- [`no-object-constructor`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-object-constructor.ts): rejects `new Object()`.
- [`no-octal`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-octal.ts): rejects legacy octal literals.
- [`no-octal-escape`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-octal-escape.ts): rejects octal escape sequences.
- [`no-param-reassign`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-param-reassign.ts): rejects writes to parameter bindings, with `props` and property-ignore options matching ESLint.
- [`no-plusplus`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-plusplus.ts): rejects `++` and `--`.
- [`no-promise-executor-return`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-promise-executor-return.ts): rejects values returned by global Promise executors, with an `allowVoid` option for explicit unary `void` returns.
- [`no-proto`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-proto.ts): rejects `__proto__`.
- [`no-prototype-builtins`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-prototype-builtins.ts): rejects direct `Object.prototype` method calls.
- [`no-redeclare`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-redeclare.ts): rejects redeclaring a binding in the same scope.
- [`no-regex-spaces`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-regex-spaces.ts): rejects repeated literal spaces in regexes.
- [`no-restricted-imports`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-restricted-imports.ts): reject static imports and re-exports selected by user-configured exact paths, gitignore-style groups, or regular expressions.
- [`no-restricted-syntax`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-restricted-syntax.ts): reject only syntax matching the project's configured TypeScript-Go AST selectors; no selectors means no restrictions.
- [`no-return-assign`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-return-assign.ts): rejects assignments in `return`.
- [`no-script-url`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-script-url.ts): rejects `javascript:` URLs.
- [`no-self-assign`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-self-assign.ts): rejects assignments to the same value.
- [`no-self-compare`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-self-compare.ts): rejects comparing a value to itself.
- [`no-sequences`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-sequences.ts): rejects comma expressions.
- [`no-setter-return`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-setter-return.ts): rejects returned values from setters, the `set` of a property descriptor included.
- [`no-shadow`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-shadow.ts): reject a nested-scope binding that shadows a same-name binding from an outer scope.
- [`no-shadow-restricted-names`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-shadow-restricted-names.ts): rejects shadowing restricted globals.
- [`no-sparse-arrays`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-sparse-arrays.ts): rejects sparse arrays.
- [`no-template-curly-in-string`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-template-curly-in-string.ts): rejects `${...}` text inside normal strings.
- [`no-this-before-super`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-this-before-super.ts): reject `this` (or `super.x`) references that precede the first `super()` call in a derived constructor.
- [`no-throw-literal`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-throw-literal.ts): rejects throwing an expression that is never an Error.
- [`no-undef-init`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-undef-init.ts): rejects initializing to `undefined`, except for a `var` inside a loop.
- [`no-undefined`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-undefined.ts): rejects the global `undefined` identifier.
- [`no-unneeded-ternary`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-unneeded-ternary.ts): rejects redundant ternary expressions.
- [`no-unreachable`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-unreachable.ts): reject statements that no path reaches, because the one before them returns, throws, breaks, continues or loops for ever on every path.
- [`no-unsafe-finally`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-unsafe-finally.ts): rejects control flow from `finally`.
- [`no-unsafe-negation`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-unsafe-negation.ts): rejects unsafe negation before relational checks.
- [`no-unsafe-optional-chaining`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-unsafe-optional-chaining.ts): reject member access or call expressions that chain off an optional chain without continuing the chain.
- [`no-unused-expressions`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-unused-expressions.ts): rejects expression statements with no effect under ESLint's default semantics, accepting directive prologues (arbitrary text, determined by AST position) and productive expressions such as `void promise()` while rejecting tagged templates and misplaced strings; the upstream options are supported.
- [`no-unused-labels`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-unused-labels.ts): rejects labels that no `break` or `continue` targets.
- [`no-useless-assignment`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-useless-assignment.ts): reject an assignment whose value is immediately overwritten by the very next statement without an intervening read of the same identifier; before a call or an `await`, only for a variable that nothing else can read meanwhile.
- [`no-useless-call`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-useless-call.ts): rejects unnecessary `.call()` and `.apply()`.
- [`no-useless-catch`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-useless-catch.ts): rejects catch blocks that only rethrow.
- [`no-useless-computed-key`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-useless-computed-key.ts): rejects unnecessary computed property keys.
- [`no-useless-concat`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-useless-concat.ts): rejects unnecessary string concatenation.
- [`no-useless-constructor`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-useless-constructor.ts): reject empty base constructors and derived ones that pass every argument on by `super(...args)` or `super(...arguments)`; zero or fixed-prefix derived calls filter caller arguments and remain meaningful.
- [`no-useless-escape`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-useless-escape.ts): rejects backslash escapes that have no effect inside strings or regexes.
- [`no-useless-rename`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-useless-rename.ts): rejects import/export/destructure renames to the same name.
- [`no-useless-return`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-useless-return.ts): reject a bare `return;` whose only effect is to end a function body that would have returned anyway.
- [`no-var`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-var.ts): rejects `var`.
- [`no-with`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-with.ts): rejects `with` statements.
- [`object-shorthand`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/object-shorthand.ts): requires object property and method shorthand where possible.
- [`operator-assignment`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/operator-assignment.ts): prefers compound assignment operators.
- [`prefer-arrow-callback`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/prefer-arrow-callback.ts): reject `function() { ... }` expressions passed as callback arguments. Prefer the arrow form.
- [`prefer-const`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/prefer-const.ts): prefers `const` for lexical `let` bindings that are never reassigned, including declaration-only and destructured bindings with ESLint-compatible options.
- [`prefer-destructuring`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/prefer-destructuring.ts): reject single-property and single-index variable declarations and assignments (`const a = obj.a`, `x = arr[0]`) that destructuring would replace verbatim.
- [`prefer-exponentiation-operator`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/prefer-exponentiation-operator.ts): prefers `**` over `Math.pow`.
- [`prefer-for-of`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/prefer-for-of.ts): prefers `for...of` for simple array iteration.
- [`prefer-named-capture-group`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/prefer-named-capture-group.ts): reject unnamed capturing groups `(...)` of a regex literal or a `RegExp` text. Prefer named groups `(?<name>...)`.
- [`prefer-numeric-literals`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/prefer-numeric-literals.ts): prefer ES2015+ numeric literal forms (`0b…`, `0o…`, `0x…`) over `parseInt(string, 2 | 8 | 16)`.
- [`prefer-object-has-own`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/prefer-object-has-own.ts): prefer `Object.hasOwn(obj, key)` over `Object.prototype.hasOwnProperty.call(obj, key)`.
- [`prefer-object-spread`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/prefer-object-spread.ts): prefer object-spread `{ ...a, ...b }` over `Object.assign({}, a, b)`.
- [`prefer-rest-params`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/prefer-rest-params.ts): reject reading from `arguments` in a non-arrow function body. Prefer the ES2015 rest-parameter form `(...args)`.
- [`prefer-spread`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/prefer-spread.ts): prefers spread arguments over `.apply`.
- [`prefer-template`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/prefer-template.ts): prefers template literals over string concatenation.
- [`radix`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/radix.ts): requires a valid radix argument for `parseInt`.
- [`require-yield`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/require-yield.ts): requires generator functions to contain `yield`.
- [`sort-imports`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/sort-imports.ts): reject import specifiers within a single `import` declaration that aren't alphabetically sorted.
- [`sort-keys`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/sort-keys.ts): reject object-literal property keys that aren't alphabetically sorted.
- [`use-isnan`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/use-isnan.ts): requires `Number.isNaN`/`isNaN` for `NaN` checks.
- [`valid-typeof`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/valid-typeof.ts): restricts `typeof` comparisons to valid strings.
- [`vars-on-top`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/vars-on-top.ts): requires `var` declarations at the top of their scope.
- [`yoda`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/yoda.ts): rejects literal-first comparisons.

### TypeScript

TypeScript-only rules and `@typescript-eslint` plugin equivalents, exposed under the `typescript/*` namespace. Each rule either requires TypeScript syntax (interface, `enum`, `namespace`, `as`, `!`, `import type`, type parameters, declaration merging, parameter properties, triple-slash references) or originates from `@typescript-eslint` as a TS-aware extension that has no counterpart in plain ESLint.

Source: [`typescript-eslint`](https://github.com/typescript-eslint/typescript-eslint).

- [`typescript/adjacent-overload-signatures`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/adjacent-overload-signatures.ts): keeps overload declarations for the same member adjacent.
- [`typescript/array-type`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/array-type.ts): prefers `T[]` and `readonly T[]` over array helper types, `Readonly<T[]>` included.
- [`typescript/await-thenable`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/await-thenable.ts): rejects `await` on a value that is neither a Promise nor a thenable, non-awaitable members passed to native Promise aggregators, `for await...of` over a value that is not async iterable, and `await using` of a resource that is not async disposable (type-aware).
- [`typescript/ban-ts-comment`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/ban-ts-comment.ts): rejects `@ts-ignore` and `@ts-nocheck`, and requires a description after `@ts-expect-error` (upstream recommended defaults; each directive configurable via `boolean`, `"allow-with-description"`, or `{ descriptionFormat }`).
- [`typescript/ban-tslint-comment`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/ban-tslint-comment.ts): rejects obsolete `tslint:` comments.
- [`typescript/class-literal-property-style`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-class-literal-property-style.ts): prefer a `readonly` field over a `get` accessor whose body is a single `return <literal>;`.
- [`typescript/consistent-generic-constructors`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-consistent-generic-constructors.ts): reject the redundant pattern where a variable is annotated with a generic type AND the same generic arguments are repeated on the constructor: `const m: Map<K, V> = new Map<K, V>()`.
- [`typescript/consistent-indexed-object-style`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/consistent-indexed-object-style.ts): prefers `Record` for object types and interfaces with a single index signature, and for mapped types that do not read their key.
- [`typescript/consistent-type-assertions`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/consistent-type-assertions.ts): prefers `as` type assertions over angle-bracket assertions.
- [`typescript/consistent-type-definitions`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/consistent-type-definitions.ts): prefer an `interface` over a `type` alias of an object literal type.
- [`typescript/consistent-type-exports`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-consistent-type-exports.ts): require exports of types, local or from another module, to use `export type { ... }` instead of mixing them with value-level exports (type-aware).
- [`typescript/consistent-type-imports`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/consistent-type-imports/violation.ts): uses `import type` when imported names are type-only.
- [`typescript/explicit-function-return-type`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-explicit-function-return-type.ts): require every function and method declaration to carry an explicit return-type annotation; a typed object literal and a function that only returns an annotated function are accepted.
- [`typescript/explicit-member-accessibility`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-explicit-member-accessibility.ts): require an explicit accessibility modifier (`public`, `private`, or `protected`) on every class member declaration, constructors and parameter properties included.
- [`typescript/method-signature-style`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/method-signature-style.ts): prefers function-property signatures over method shorthand signatures.
- [`typescript/no-array-delete`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-array-delete.ts): rejects `delete` on array elements.
- [`typescript/no-array-for-each`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-array-for-each.ts): prefer `for ... of` over `Array.prototype.forEach()`.
- [`typescript/no-base-to-string`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-base-to-string.ts): rejects string coercion of values whose `toString` resolves to the default `Object.prototype.toString` (type-aware).
- [`typescript/no-confusing-non-null-assertion`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-confusing-non-null-assertion.ts): rejects confusing non-null assertions next to equality checks.
- [`typescript/no-confusing-void-expression`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-confusing-void-expression.ts): reject `void X` expressions used in any position where the surrounding context expects a value, initializer, call argument, `return` operand, conditional, binary, or ternary subexpression.
- [`typescript/no-deprecated`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-deprecated.ts): reject references to declarations annotated `@deprecated` in their JSDoc, the keys of object literals and JSX attributes included, with the deprecation comment surfaced at the reference site (type-aware).
- [`typescript/no-duplicate-enum-values`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-duplicate-enum-values.ts): rejects duplicate enum member values.
- [`typescript/no-dynamic-delete`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-dynamic-delete.ts): rejects `delete` on dynamically computed property keys.
- [`typescript/no-empty-interface`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-empty-interface.ts): rejects empty interfaces.
- [`typescript/no-empty-object-type`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-empty-object-type.ts): rejects empty object type literals.
- [`typescript/no-explicit-any`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-explicit-any.ts): rejects explicit `any`.
- [`typescript/no-extra-non-null-assertion`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-extra-non-null-assertion.ts): rejects repeated non-null assertions.
- [`typescript/no-extraneous-class`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-extraneous-class.ts): reject classes without an instance member.
- [`typescript/no-floating-promises`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-floating-promises.ts): rejects discarded built-in Promises, invalid rejection-handler chains, and Promise-bearing arrays; structural thenables, `void`, async IIFEs, and known-safe calls/types follow the rule's typed options.
- [`typescript/no-for-in-array`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-for-in-array.ts): reject `for (const k in arr)` where `arr` is statically typed as an array, a tuple, or another list with numeric keys and a `length`, such as a typed array, `arguments`, or a string.
- [`typescript/no-import-type-side-effects`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-import-type-side-effects/violation.ts): prefer `import type {}` when every named specifier has an inline `type` modifier.
- [`typescript/no-inferrable-types`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-inferrable-types.ts): rejects type annotations TypeScript can infer.
- [`typescript/no-invalid-void-type`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-invalid-void-type.ts): reject `void` used as anything other than a return type or a type argument.
- [`typescript/no-magic-numbers`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-magic-numbers.ts): reject number and bigint literals inside expressions, except `0`, `1`, `-1`, literal types, constants, enum members and properties.
- [`typescript/no-meaningless-void-operator`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-meaningless-void-operator.ts): reject `void X` where `X` is already statically typed `void`, the operator adds nothing because the operand already evaluates to `undefined` (type-aware).
- [`typescript/no-misused-new`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-misused-new.ts): rejects constructor-like signatures in interfaces.
- [`typescript/no-misused-promises`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-misused-promises.ts): reject thenables in boolean, spread, synchronous-disposal, and void-return contexts using resolved types.
- [`typescript/no-misused-spread`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-misused-spread.ts): reject spread expressions whose operand is syntactically wrong for the surrounding context.
- [`typescript/no-mixed-enums`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-mixed-enums.ts): rejects enums that mix numeric and string members.
- [`typescript/no-namespace`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-namespace.ts): reject namespaces, also `declare namespace` in a `.ts` file.
- [`typescript/no-non-null-asserted-nullish-coalescing`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-non-null-asserted-nullish-coalescing.ts): rejects non-null assertions on the left of `??`.
- [`typescript/no-non-null-asserted-optional-chain`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-non-null-asserted-optional-chain.ts): rejects non-null assertions on optional chains.
- [`typescript/no-non-null-assertion`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-non-null-assertion.ts): rejects postfix non-null assertions.
- [`typescript/no-redundant-type-constituents`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-redundant-type-constituents.ts): reject union and intersection type constituents that the type system absorbs anyway, `string | any` collapses to `any`, `T & never` collapses to `never`, `T & unknown` collapses to `T`, and repeated constituents add nothing.
- [`typescript/no-require-imports`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-require-imports.ts): rejects CommonJS `require` imports.
- [`typescript/no-restricted-types`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-restricted-types.ts): reject exact type spellings from the configured `types` map, with custom messages, automatic replacements, and editor suggestions; no options is a no-op.
- [`typescript/no-this-alias`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-this-alias.ts): rejects aliasing `this` to locals.
- [`typescript/no-unnecessary-boolean-literal-compare`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-unnecessary-boolean-literal-compare.ts): reject direct comparison of a boolean-typed value with `true` / `false` literals, `x === true` is just `x`, `x !== false` is just `x` (type-aware, silent without `strictNullChecks`).
- [`typescript/no-unnecessary-condition`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-unnecessary-condition.ts): reject conditions whose static type proves the runtime truthiness is fixed, `if ({})`, `if (null)`, `while ("")`, `0 && f()` (type-aware, no type is read without `strictNullChecks`).
- [`typescript/no-unnecessary-parameter-property-assignment`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-unnecessary-parameter-property-assignment.ts): rejects constructor assignments already handled by parameter properties.
- [`typescript/no-unnecessary-qualifier`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-unnecessary-qualifier.ts): reject namespace/enum qualifiers that the surrounding scope makes unnecessary (type-aware).
- [`typescript/no-unnecessary-template-expression`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-unnecessary-template-expression.ts): reject template literals and interpolations that a plainer text can replace, in values and in types: a lone `` `${name}` `` around a string-typed value, a literal as in `` `a${"b"}` `` or `` `a${1}` ``, or a plain `` `abc` `` with no escaped backticks (type-aware).
- [`typescript/no-unnecessary-type-arguments`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-unnecessary-type-arguments.ts): reject `Foo<DefaultT>` calls where the supplied generic argument is the same as the parameter's default, the argument adds nothing (type-aware).
- [`typescript/no-unnecessary-type-assertion`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-unnecessary-type-assertion.ts): reject `x as T`, `<T>x`, and `x!` assertions whose target type is the same as `x`'s already-known static type, the assertion adds nothing (type-aware).
- [`typescript/no-unnecessary-type-constraint`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-unnecessary-type-constraint.ts): rejects redundant `extends any` and `extends unknown` constraints; its fix preserves the `<T,>` disambiguation required by single-parameter generic arrows in TSX, MTS, and CTS files.
- [`typescript/no-unsafe-argument`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-unsafe-argument.ts): reject passing an `any`-typed value, or one with a nested `any`, to a parameter whose declared type is concrete, in calls, `new` and tagged templates (type-aware).
- [`typescript/no-unsafe-assignment`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-unsafe-assignment.ts): reject direct and recursively nested `any` values escaping through annotated or inferred variables, reassignments, defaults, class members, contextual properties, spreads, and destructuring; `unknown` receivers remain allowed (type-aware, no options).
- [`typescript/no-unsafe-call`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-unsafe-call.ts): reject calling a value whose static type is `any` or the library's `Function` (type-aware).
- [`typescript/no-unsafe-declaration-merging`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-unsafe-declaration-merging.ts): rejects unsafe class/interface declaration merging.
- [`typescript/no-unsafe-enum-comparison`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-unsafe-enum-comparison.ts): reject equality and ordering comparisons, and `switch` cases, between an enum-typed value and a plain `number` or `string` of the same widened primitive, the comparison silently accepts unrelated enums and raw literals that happen to share the underlying primitive (type-aware).
- [`typescript/no-unsafe-function-type`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-unsafe-function-type.ts): rejects the unsafe `Function` type.
- [`typescript/no-unsafe-member-access`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-unsafe-member-access.ts): reject member access on a value, or by a computed key, whose static type is `any`; a chain is reported at its first access (type-aware).
- [`typescript/no-unsafe-return`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-unsafe-return.ts): reject returning `any`, or a value with a nested `any`, by a `return` or an arrow function without a block, from a function that does not promise `any`, `unknown` or `void`, the `any` leaks past the type boundary and disables every downstream check on the returned value (type-aware).
- [`typescript/no-unsafe-unary-minus`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-unsafe-unary-minus.ts): reject the unary `-` operator applied to an operand whose static type is not number-like or bigint-like, `-x` silently coerces strings, objects, and other shapes via `Number(x)` and almost always indicates a bug (type-aware).
- [`typescript/no-useless-constructor`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-no-useless-constructor.ts): typeScript-aware extension of `no-useless-constructor` that tolerates a constructor existing solely to expose parameter properties.
- [`typescript/no-useless-empty-export`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-useless-empty-export.ts): rejects redundant empty `export {}` declarations in module files.
- [`typescript/no-wrapper-object-types`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/no-wrapper-object-types.ts): rejects boxed object type names such as `String` and `Boolean`.
- [`typescript/non-nullable-type-assertion-style`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/non-nullable-type-assertion-style.ts): reject `x as Foo` and `<Foo>x` assertions whose target type is the non-nullable version of `x`'s static type. Replace with the shorter `x!` non-null assertion.
- [`typescript/only-throw-error`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/only-throw-error.ts): reject `throw X` where `X` is statically known not to derive from `Error`, string literals, numbers, plain object literals, and the like.
- [`typescript/parameter-properties`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-parameter-properties.ts): reject TypeScript parameter-property constructors (`constructor(public foo: T)`). Prefer plain field declarations so the class shape is visible from the member list instead of buried inside the constructor parameter list.
- [`typescript/prefer-as-const`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/prefer-as-const.ts): prefers `as const` over literal type assertions and matching literal type annotations on variables and class properties.
- [`typescript/prefer-enum-initializers`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/prefer-enum-initializers.ts): requires explicit enum member initializers.
- [`typescript/prefer-find`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-prefer-find.ts): prefer `array.find(predicate)` over `array.filter(predicate)[0]` / `.at(0)` when only the first match is needed.
- [`typescript/prefer-function-type`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/prefer-function-type.ts): prefers a function type over an interface or object type literal that only has a call or construct signature.
- [`typescript/prefer-includes`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-prefer-includes.ts): prefer `array.includes(x)` over `array.indexOf(x) !== -1` (and the matching `=== -1`, `>= 0`, `< 0`, `> -1` shapes) on each receiver whose `includes` takes the same parameters, and `text.includes("abc")` over `/abc/.test(text)` (type-aware).
- [`typescript/prefer-literal-enum-member`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/prefer-literal-enum-member.ts): prefers literal enum member initializers over computed expressions.
- [`typescript/prefer-namespace-keyword`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/prefer-namespace-keyword.ts): prefers `namespace` over TypeScript's legacy `module` keyword.
- [`typescript/prefer-nullish-coalescing`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-prefer-nullish-coalescing.ts): prefer `??` over `||` (and `??=` over `||=`, and `??` over the ternary `x ? x : y`) when the intent is to default `null` / `undefined`.
- [`typescript/prefer-optional-chain`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-prefer-optional-chain.ts): prefer an optional chain (`a?.b?.c`) over chained boolean guards such as `a && a.b && a.b.c` or `a != null && a.b`.
- [`typescript/prefer-promise-reject-errors`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-prefer-promise-reject-errors.ts): reject `Promise.reject(value)` where `value` is missing or statically known not to derive from `Error`, type-aware analog of `only-throw-error` for the rejection side of the promise contract.
- [`typescript/prefer-readonly`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-prefer-readonly.ts): consider readonly for private fields and parameter properties with no resolved source-file reassignment outside the constructor (type-aware); aliases, computed keys and destructuring are tracked, while deep object mutation does not replace the field and dynamic or reflective mutation remains a limitation.
- [`typescript/prefer-reduce-type-parameter`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-prefer-reduce-type-parameter.ts): prefer `arr.reduce<T>(..., initial)` over `arr.reduce(..., initial as T)` so the accumulator type is set on the call site instead of widened away inside the assertion (type-aware).
- [`typescript/prefer-regexp-exec`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-prefer-regexp-exec.ts): prefer `regex.exec(str)` over `str.match(regex)` when the regex has no `g` flag.
- [`typescript/prefer-return-this-type`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-prefer-return-this-type.ts): prefer the polymorphic this return type over the class name only when every normal completion returns this, without bare return or fallthrough unless the annotation is a union; nested function returns are excluded.
- [`typescript/prefer-string-starts-ends-with`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-prefer-string-starts-ends-with.ts): prefer `str.startsWith(p)` / `str.endsWith(p)` over `str.indexOf(p) === 0`, `str.indexOf(p, str.length - p.length) !== -1`, `str.lastIndexOf(p) === str.length - p.length`, and the anchored-regex `/^p/.test(str)` / `/p$/.test(str)` idioms (type-aware).
- [`typescript/promise-function-async`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-promise-function-async.ts): require functions whose return type is `Promise<T>` to be declared with the `async` keyword so synchronous throws surface as a rejected Promise (type-aware).
- [`typescript/related-getter-setter-pairs`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-related-getter-setter-pairs.ts): reject a `get` accessor whose declared return type cannot be assigned to the parameter type of its companion `set` accessor, readers should not observe a type the writer cannot accept (type-aware).
- [`typescript/require-array-sort-compare`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-require-array-sort-compare.ts): require `arr.sort()` and `arr.toSorted()` calls to pass an explicit `compareFunction`.
- [`typescript/require-await`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/require-await.ts): reject `async` functions that have no `await` expression and return no promise.
- [`typescript/restrict-plus-operands`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-restrict-plus-operands.ts): rejects `+` expressions whose operands are not both `number`, both `string`, or both `bigint` (type-aware).
- [`typescript/restrict-template-expressions`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-restrict-template-expressions.ts): reject template-literal interpolations whose expression carries a type that does not stringify cleanly, `${obj}` prints `"[object Object]"`, `${null}` prints `"null"`, and so on; `Error`, `RegExp`, `URL`, and `URLSearchParams` are accepted.
- [`typescript/return-await`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/return-await.ts): require `return await promise` where a `catch`, a `finally` or a `using` declaration around the `return` acts on the result.
- [`typescript/sort-type-constituents`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-sort-type-constituents.ts): sort the members of union (`A | B | C`) and intersection (`A & B & C`) types into a canonical order so reorderings don't show up as diffs.
- [`typescript/strict-boolean-expressions`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-strict-boolean-expressions.ts): rejects non-boolean values used in a boolean context such as `if`, `&&`, `||`, or `!` (type-aware).
- [`typescript/switch-exhaustiveness-check`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-switch-exhaustiveness-check.ts): requires every enumerable discriminant member to have an explicit `case` by default; typed options control real/comment defaults and open types (type-aware).
- [`typescript/triple-slash-reference`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/triple-slash-reference/violation.ts): rejects triple-slash reference directives.
- [`typescript/unbound-method`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/typescript-unbound-method.ts): reject referencing a class instance method as a value instead of calling it (`obj.method` passed as a callback, aliased to a variable, or stored on another object).
- [`typescript/use-unknown-in-catch-callback-variable`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/use-unknown-in-catch-callback-variable.ts): require the callback parameter of `.catch(...)` and the second argument of `.then(...)` to be typed `unknown`.

### React

React TSX rules, Hooks correctness, JSX safety, the React Compiler subset, and Fast Refresh export shape. Bundles rules from three upstream plugins under one `react/*` namespace, matching Oxlint's layout. Performance-only rules live in [React performance](#react-performance) because they are opt-in toggles rather than correctness checks.

Source: [`eslint-plugin-react`](https://github.com/jsx-eslint/eslint-plugin-react), [`eslint-plugin-react-hooks`](https://github.com/facebook/react/tree/main/packages/eslint-plugin-react-hooks), [`eslint-plugin-react-refresh`](https://github.com/ArnaudBarre/eslint-plugin-react-refresh).

- [`react/button-has-type`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-button-has-type.tsx): requires explicit valid `type` values on `button` elements, in JSX and in `React.createElement`.
- [`react/component-hook-factories`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-component-hook-factories.tsx): rejects nested component or Hook factories that call Hooks.
- [`react/display-name`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-display-name.tsx): require components wrapped in `React.memo(...)` or `React.forwardRef(...)` to be named, by passing a named function, assigning the call to a variable or property, or exporting it as the default.
- [`react/exhaustive-deps`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-exhaustive-deps.tsx): reports high-confidence missing identifier dependencies in `useEffect`, `useLayoutEffect`, `useInsertionEffect`, `useMemo`, and `useCallback`.
- [`react/iframe-missing-sandbox`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-iframe-missing-sandbox.tsx): requires JSX `iframe` elements to include a sandbox attribute.
- [`react/immutability`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-immutability.tsx): rejects local prop mutation inside components and Hooks.
- [`react/jsx-key`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-jsx-key.tsx): requires `key` props for JSX elements produced by arrays or `.map()`.
- [`react/jsx-no-duplicate-props`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-jsx-no-duplicate-props.tsx): rejects duplicate JSX prop names on the same element.
- [`react/jsx-no-script-url`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-jsx-no-script-url.tsx): rejects `javascript:` URLs in JSX URL-like props.
- [`react/jsx-no-target-blank`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-jsx-no-target-blank.tsx): reject `<a target="_blank">` (or any JSX element with `target="_blank"`) that does not also carry `rel="noreferrer"` (or `rel="noopener noreferrer"`).
- [`react/jsx-no-undef`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-jsx-no-undef.tsx): reject JSX elements whose tag is an uppercase identifier with no value-level declaration anywhere in the source file.
- [`react/jsx-no-useless-fragment`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-jsx-no-useless-fragment.tsx): reject JSX fragments that wrap exactly one element child or have no meaningful content. The child (or nothing) can be returned directly.
- [`react/no-array-index-key`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-no-array-index-key.tsx): rejects the index parameter of an array method as a React key.
- [`react/no-children-prop`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-no-children-prop.tsx): rejects passing children through a JSX `children` prop.
- [`react/no-danger`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-no-danger.tsx): rejects `dangerouslySetInnerHTML`.
- [`react/no-danger-with-children`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-no-danger-with-children.tsx): rejects combining `dangerouslySetInnerHTML` with children, in JSX, a spread object of the file, or `React.createElement`.
- [`react/no-direct-mutation-state`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-no-direct-mutation-state.tsx): rejects direct writes to `this.state` outside constructor initialization.
- [`react/no-find-dom-node`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-no-find-dom-node.tsx): rejects `findDOMNode` calls.
- [`react/no-is-mounted`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-no-is-mounted.tsx): rejects `isMounted` calls.
- [`react/no-string-refs`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-no-string-refs.tsx): rejects string JSX refs.
- [`react/no-unescaped-entities`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-no-unescaped-entities.tsx): rejects unescaped `>`, `"`, `'`, and `}` in JSX text.
- [`react/only-export-components`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-only-export-components.tsx): keeps React Fast Refresh component modules from exporting non-components.
- [`react/refs`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-refs.tsx): rejects reading or writing `ref.current` during render.
- [`react/rules-of-hooks`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-rules-of-hooks.tsx): rejects Hooks called outside components or custom Hooks, in nested callbacks, or in conditional/loop control flow.
- [`react/set-state-in-effect`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-set-state-in-effect.tsx): rejects synchronous setter calls inside `useEffect`, `useLayoutEffect`, and `useInsertionEffect`.
- [`react/set-state-in-render`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-set-state-in-render.tsx): rejects `useState` / `useReducer` setters called during render.
- [`react/style-prop-object`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-style-prop-object.tsx): rejects a text, number, or truth value as the `style` prop, also through a constant or `React.createElement`.
- [`react/use-memo`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-use-memo.tsx): rejects block-bodied `useMemo` callbacks that do not return a value.
- [`react/void-dom-elements-no-children`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-void-dom-elements-no-children.tsx): rejects children and HTML injection props on void DOM elements.

### React performance

Detects freshly-allocated reference values (arrays, objects, functions, JSX elements) passed as JSX props. A new reference invalidates `React.memo` / `useMemo` shallow checks on every render. Useful for performance-critical render paths; usually unnecessary for top-level pages. Diagnostics only fire on `.tsx` source files, JSX heuristics rely on the file extension, so `.ts` files are skipped even when they contain JSX-like syntax.

Source: [`eslint-plugin-react-perf`](https://github.com/cvazac/eslint-plugin-react-perf).

- [`react-perf/jsx-no-jsx-as-prop`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-perf-jsx-no-jsx-as-prop.tsx): rejects freshly-created JSX elements or fragments passed as JSX props.
- [`react-perf/jsx-no-new-array-as-prop`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-perf-jsx-no-new-array-as-prop.tsx): rejects freshly-created arrays passed as JSX props.
- [`react-perf/jsx-no-new-function-as-prop`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-perf-jsx-no-new-function-as-prop.tsx): rejects freshly-created functions passed as JSX props.
- [`react-perf/jsx-no-new-object-as-prop`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/react-perf-jsx-no-new-object-as-prop.tsx): rejects freshly-created objects passed as JSX props.

### JSX accessibility

JSX accessibility rules applied to TSX (and JSX-in-TS) sources. Checks the static structure of JSX elements against WAI-ARIA authoring guidance, interactive controls should be focusable, labels should reference a control, ARIA properties should match the element role, and so on. Runtime accessibility issues require live audits; this family catches the statically-decidable subset. The rules take no options, so a component such as `<Link>` cannot be registered as an anchor. They offer no fix.

Source: [`eslint-plugin-jsx-a11y`](https://github.com/jsx-eslint/eslint-plugin-jsx-a11y).

- [`jsx-a11y/alt-text`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-alt-text.tsx): requires image-like JSX elements to expose alt text or an ARIA label.
- [`jsx-a11y/anchor-ambiguous-text`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-anchor-ambiguous-text.tsx): rejects `<a>` elements whose visible text is a phrase that carries no information out of context.
- [`jsx-a11y/anchor-has-content`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-anchor-has-content.tsx): rejects empty JSX anchors with no accessible content.
- [`jsx-a11y/anchor-is-valid`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-anchor-is-valid.tsx): rejects anchors with missing, `#`-only, empty, or `javascript:` `href` values.
- [`jsx-a11y/aria-activedescendant-has-tabindex`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-aria-activedescendant-has-tabindex.tsx): requires `tabIndex` on any element carrying `aria-activedescendant` that is not focusable by default.
- [`jsx-a11y/aria-props`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-aria-props.tsx): rejects `aria-*` JSX attribute names that are not part of the WAI-ARIA spec.
- [`jsx-a11y/aria-proptypes`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-aria-proptypes.tsx): validates literal ARIA property values against the type the spec declares for them.
- [`jsx-a11y/aria-role`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-aria-role.tsx): requires `role` values to be a concrete, non-abstract WAI-ARIA role.
- [`jsx-a11y/aria-unsupported-elements`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-aria-unsupported-elements.tsx): rejects ARIA roles and attributes on elements that do not support them.
- [`jsx-a11y/autocomplete-valid`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-autocomplete-valid.tsx): validates literal `autocomplete` tokens against the HTML spec and the surrounding input `type`.
- [`jsx-a11y/click-events-have-key-events`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-click-events-have-key-events.tsx): requires keyboard handlers alongside `onClick` on non-interactive JSX elements.
- [`jsx-a11y/control-has-associated-label`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-control-has-associated-label.tsx): requires interactive controls to have an accessible label.
- [`jsx-a11y/heading-has-content`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-heading-has-content.tsx): rejects empty JSX headings.
- [`jsx-a11y/html-has-lang`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-html-has-lang.tsx): requires `<html>` JSX elements to declare a non-empty `lang` attribute.
- [`jsx-a11y/iframe-has-title`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-iframe-has-title.tsx): requires every `<iframe>` JSX element to declare a non-empty `title`.
- [`jsx-a11y/img-redundant-alt`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-img-redundant-alt.tsx): rejects redundant words such as _image_, _photo_, or _picture_ inside the `alt` attribute of an `<img>`.
- [`jsx-a11y/interactive-supports-focus`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-interactive-supports-focus.tsx): requires elements with interactive ARIA roles to be focusable.
- [`jsx-a11y/label-has-associated-control`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-label-has-associated-control.tsx): requires `<label>` elements to wrap a form control or reference one via `htmlFor`.
- [`jsx-a11y/label-has-for`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-label-has-for.tsx): deprecated predecessor of `label-has-associated-control` that checks the same nesting / `htmlFor` association requirement.
- [`jsx-a11y/lang`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-lang.tsx): requires the `<html lang>` value to be a valid IETF BCP-47 tag.
- [`jsx-a11y/media-has-caption`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-media-has-caption.tsx): requires `<audio>` and `<video>` elements to provide a `<track kind="captions">` child.
- [`jsx-a11y/mouse-events-have-key-events`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-mouse-events-have-key-events.tsx): requires `onMouseOver` / `onMouseOut` handlers to have `onFocus` / `onBlur` parity.
- [`jsx-a11y/no-access-key`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-no-access-key.tsx): rejects the `accessKey` JSX attribute.
- [`jsx-a11y/no-aria-hidden-on-focusable`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-no-aria-hidden-on-focusable.tsx): rejects `aria-hidden` on focusable JSX elements.
- [`jsx-a11y/no-autofocus`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-no-autofocus.tsx): rejects `autoFocus` / `autofocus` JSX attributes.
- [`jsx-a11y/no-distracting-elements`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-no-distracting-elements.tsx): rejects `<blink>` and `<marquee>` elements whose motion cannot be paused.
- [`jsx-a11y/no-interactive-element-to-noninteractive-role`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-no-interactive-element-to-noninteractive-role.tsx): rejects non-interactive ARIA roles applied to natively interactive elements.
- [`jsx-a11y/no-noninteractive-element-interactions`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-no-noninteractive-element-interactions.tsx): rejects interaction event handlers on known non-interactive elements without a role override.
- [`jsx-a11y/no-noninteractive-element-to-interactive-role`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-no-noninteractive-element-to-interactive-role.tsx): rejects interactive ARIA roles applied to non-interactive elements.
- [`jsx-a11y/no-noninteractive-tabindex`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-no-noninteractive-tabindex.tsx): rejects `tabIndex` on non-interactive JSX elements that have no interactive role.
- [`jsx-a11y/no-redundant-roles`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-no-redundant-roles.tsx): rejects explicit `role` attributes that duplicate the native semantics of the element.
- [`jsx-a11y/no-static-element-interactions`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-no-static-element-interactions.tsx): requires static elements with interaction handlers to declare a `role`.
- [`jsx-a11y/prefer-tag-over-role`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-prefer-tag-over-role.tsx): prefers native JSX tags over `div` / `span` plus an equivalent `role`.
- [`jsx-a11y/role-has-required-aria-props`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-role-has-required-aria-props.tsx): requires ARIA properties that the chosen role mandates.
- [`jsx-a11y/role-supports-aria-props`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-role-supports-aria-props.tsx): rejects ARIA properties that the role does not support.
- [`jsx-a11y/scope`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-scope.tsx): restricts the `scope` attribute to `<th>` cells.
- [`jsx-a11y/tabindex-no-positive`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsx-a11y-tabindex-no-positive.tsx): rejects `tabIndex` values greater than zero.

### Next.js

Next.js framework rules applied to TypeScript and TSX sources inside Next.js apps. Cover static TS/TSX Next.js source patterns the framework's runtime treats as load-bearing, pages/app routing, `<Head>` placement, font and script loading, image and link components, and common data export typos. Rules that need non-TypeScript files or runtime filesystem route discovery are intentionally conservative.

Source: [`@next/eslint-plugin-next`](https://github.com/vercel/next.js/tree/canary/packages/eslint-plugin-next).

- [`nextjs/google-font-display`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/nextjs-google-font-display.tsx): require `font-display` query on Google Font `<link>` URLs so initial render is not blocked.
- [`nextjs/google-font-preconnect`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/nextjs-google-font-preconnect.tsx): require `rel="preconnect"` for `fonts.gstatic.com` links to shave latency off Google Font fetches.
- [`nextjs/inline-script-id`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/nextjs-inline-script-id.tsx): require an `id` attribute on inline `<Script>` components from `next/script`.
- [`nextjs/next-script-for-ga`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/nextjs-next-script-for-ga.tsx): prefer the Next.js Google Analytics integration over hand-written `gtag` script tags.
- [`nextjs/no-assign-module-variable`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/nextjs-no-assign-module-variable.ts): reject local declarations named `module`, which shadow the CommonJS `module` binding Next.js relies on.
- [`nextjs/no-async-client-component`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/nextjs-no-async-client-component.tsx): reject `async` function bodies on React Client Components.
- [`nextjs/no-before-interactive-script-outside-document`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/nextjs-no-before-interactive-script-outside-document.tsx): restrict the `next/script` `strategy="beforeInteractive"` option to `pages/_document.tsx`.
- [`nextjs/no-css-tags`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/nextjs-no-css-tags.tsx): reject raw `<link rel="stylesheet">` tags.
- [`nextjs/no-document-import-in-page`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/nextjs-no-document-import-in-page.tsx): restrict `next/document` imports to `pages/_document.tsx`.
- [`nextjs/no-duplicate-head`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/nextjs-no-duplicate-head.tsx): reject more than one `<Head>` element from `next/document` in `pages/_document.tsx`.
- [`nextjs/no-head-element`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/nextjs-no-head-element.tsx): reject raw `<head>` elements outside the `app/` directory.
- [`nextjs/no-head-import-in-document`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/nextjs-no-head-import-in-document.tsx): reject `next/head` imports inside `pages/_document.tsx`.
- [`nextjs/no-html-link-for-pages`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/nextjs-no-html-link-for-pages.tsx): prefer `next/link` for internal anchors with a static `href`.
- [`nextjs/no-img-element`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/nextjs-no-img-element.tsx): prefer `next/image` over raw `<img>` elements so the framework can optimize the asset.
- [`nextjs/no-page-custom-font`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/nextjs-no-page-custom-font.tsx): reject Google font `<link>` tags inside regular pages files.
- [`nextjs/no-script-component-in-head`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/nextjs-no-script-component-in-head.tsx): reject `next/script` inside `next/head`.
- [`nextjs/no-styled-jsx-in-document`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/nextjs-no-styled-jsx-in-document.tsx): reject styled-jsx tags inside `pages/_document.tsx`.
- [`nextjs/no-sync-scripts`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/nextjs-no-sync-scripts.tsx): require `async` or `defer` on external raw `<script>` tags.
- [`nextjs/no-title-in-document-head`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/nextjs-no-title-in-document-head.tsx): reject `<title>` inside `Head` from `next/document`.
- [`nextjs/no-typos`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/nextjs-no-typos.ts): catch near-miss typos in Next.js data-fetching export names (`getStaticProps`, `getStaticPaths`, `getServerSideProps`).
- [`nextjs/no-unwanted-polyfillio`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/nextjs-no-unwanted-polyfillio.tsx): reject Polyfill.io script URLs.

### Solid

Solid TSX rules. Solid components compile to fine-grained reactivity, so patterns that look correct in React (destructuring props, calling `useEffect`-style hooks with array deps) silently break reactivity in Solid. The rules judge only files that import from a Solid package.

Source: [`eslint-plugin-solid`](https://github.com/solidjs-community/eslint-plugin-solid).

- [`solid/components-return-once`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/solid-components-return-once.tsx): reject early and conditional returns inside Solid components that break the once-only setup contract.
- [`solid/event-handlers`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/solid-event-handlers.tsx): reject event handlers with a name that Solid does not use, or with a value that it renders as an attribute.
- [`solid/imports`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/solid-imports.tsx): require Solid APIs to be imported from their canonical modules.
- [`solid/jsx-no-duplicate-props`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/solid-jsx-no-duplicate-props.tsx): reject duplicate JSX attributes on the same element.
- [`solid/jsx-no-script-url`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/solid-jsx-no-script-url.tsx): reject `javascript:` URLs in JSX attributes.
- [`solid/jsx-no-undef`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/solid-jsx-no-undef.tsx): reject JSX component tags and `use:` directives with no in-scope binding.
- [`solid/no-array-handlers`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/solid-no-array-handlers.tsx): reject array-form `[handler, data]` event handlers easily confused with React dep arrays.
- [`solid/no-destructure`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/solid-no-destructure.tsx): reject destructured component props that lose reactive accessor wiring.
- [`solid/no-innerhtml`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/solid-no-innerhtml.tsx): reject `innerHTML` JSX props whose value is no constant HTML.
- [`solid/no-proxy-apis`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/solid-no-proxy-apis.tsx): reject APIs that need `Proxy`: `new Proxy(...)`, `Proxy.revocable`, `solid-js/store`, and the `mergeProps` arguments and JSX spreads that Solid turns into one.
- [`solid/no-react-deps`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/solid-no-react-deps.tsx): reject React-style dependency arrays passed to `createEffect` and `createMemo`.
- [`solid/no-react-specific-props`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/solid-no-react-specific-props.tsx): reject React-only JSX prop names like `className`, `htmlFor`, and `key` on DOM elements.
- [`solid/no-unknown-namespaces`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/solid-no-unknown-namespaces.tsx): reject JSX namespaced attributes outside Solid's known prefixes.
- [`solid/prefer-classlist`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/solid-prefer-classlist.tsx): prefer the `classList` JSX prop over `clsx`/`classnames` calls.
- [`solid/prefer-for`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/solid-prefer-for.tsx): prefer the `<For>` component over `Array#map` for JSX list rendering.
- [`solid/prefer-show`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/solid-prefer-show.tsx): prefer the `<Show>` component over `cond && <JSX />` conditionals.
- [`solid/reactivity`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/solid-reactivity.tsx): reject async functions where Solid tracks a synchronous one, signals that JSX renders without a call, and destructured props or stores.
- [`solid/self-closing-comp`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/solid-self-closing-comp.tsx): require empty JSX components to use the self-closing form.
- [`solid/style-prop`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/solid-style-prop.tsx): reject string styles, camelCased CSS keys and lengths without a unit in JSX `style`.
- [`solid/validate-jsx-nesting`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/solid-validate-jsx-nesting.tsx): reject an element right inside another one that the HTML parser does not keep there, such as a block in `<p>`, `<a>` in `<a>` or `<button>` in `<button>`.

### Jest

Jest test source rules. Apply to TypeScript test files that use the Jest runner (`describe`, `test`/`it`, `expect`, lifecycle hooks). Guard test-quality patterns the type system cannot detect, unended assertions, focused tests left behind, duplicate hook calls.

Source: [`eslint-plugin-jest`](https://github.com/jest-community/eslint-plugin-jest).

- [`jest/expect-expect`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jest-expect-expect.ts): require every Jest test body to contain at least one `expect(...)` call.
- [`jest/max-expects`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jest-max-expects.ts): limit the number of `expect(...)` calls inside a single Jest test body.
- [`jest/no-conditional-expect`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jest-no-conditional-expect.ts): reject `expect(...)` calls under conditional branches in Jest tests.
- [`jest/no-conditional-in-test`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jest-no-conditional-in-test.ts): reject conditional logic (`if`/`switch`/ternary) inside Jest test bodies.
- [`jest/no-disabled-tests`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jest-no-disabled-tests.ts): reject `test.skip` / `it.skip` / `describe.skip` and `xit` / `xtest` / `xdescribe`.
- [`jest/no-done-callback`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jest-no-done-callback.ts): reject `done` callback parameters in Jest tests and lifecycle hooks.
- [`jest/no-duplicate-hooks`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jest-no-duplicate-hooks.ts): reject duplicate setup/teardown hook calls in the same `describe`.
- [`jest/no-export`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jest-no-export.ts): reject exports from files that declare a Jest test.
- [`jest/no-focused-tests`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jest-no-focused-tests.ts): reject `test.only` / `it.only` / `describe.only`.
- [`jest/no-hooks`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jest-no-hooks.ts): reject Jest `beforeEach` / `afterEach` / `beforeAll` / `afterAll` hooks.
- [`jest/no-identical-title`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jest-no-identical-title.ts): reject duplicate Jest test or `describe` titles within the same suite scope.
- [`jest/no-standalone-expect`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jest-no-standalone-expect.ts): reject `expect(...)` calls outside Jest tests and hooks.
- [`jest/no-test-prefixes`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jest-no-test-prefixes.ts): reject the legacy `f`/`x` test prefixes (`fit`, `xit`, `fdescribe`, `xdescribe`).
- [`jest/no-test-return-statement`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jest-no-test-return-statement.ts): reject `return` statements with a value in the callback of a Jest test.
- [`jest/prefer-to-have-length`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jest-prefer-to-have-length.ts): prefer `expect(value).toHaveLength(n)` over asserting on `value.length` with `toBe`, `toEqual`, or `toStrictEqual`.
- [`jest/require-to-throw-message`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jest-require-to-throw-message.ts): require a message argument on `expect(...).toThrow(...)`.
- [`jest/valid-describe-callback`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jest-valid-describe-callback.ts): validate the shape of Jest `describe` callbacks.
- [`jest/valid-expect`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jest-valid-expect.ts): validate `expect(...)` arity and matcher chaining: exactly one argument, terminated by a matcher call, and async matchers properly awaited.
- [`jest/valid-title`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jest-valid-title.ts): require non-empty Jest test and `describe` titles that show their text, without spaces around it or the name of the function in front.

### Vitest

Vitest test source rules. Vitest reuses much of Jest's testing surface but ships its own runner and configuration. These rules mirror the ergonomic subset of `eslint-plugin-jest` adapted for Vitest semantics, focused or disabled tests, duplicate titles, missing or conditional assertions, standalone `expect` calls, done callbacks, invalid `expect` chains, invalid titles, returned test values, and `.length` assertions that should use `toHaveLength`.

Source: [`@vitest/eslint-plugin`](https://github.com/vitest-dev/eslint-plugin-vitest).

- [`vitest/expect-expect`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/vitest-expect-expect.ts): require every Vitest test body to contain an assertion by `expect`, `expectTypeOf` or `assert`.
- [`vitest/no-conditional-expect`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/vitest-no-conditional-expect.ts): reject `expect(...)` calls under conditional branches in Vitest tests.
- [`vitest/no-conditional-tests`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/vitest-no-conditional-tests.ts): reject `test`, `it` and `describe` declarations inside loops, `if` and `switch`.
- [`vitest/no-disabled-tests`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/vitest-no-disabled-tests.ts): reject `test.skip`, `it.skip`, `describe.skip`, the `.todo` variants, and `xit`, `xtest`, `xdescribe`.
- [`vitest/no-done-callback`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/vitest-no-done-callback.ts): reject `done` callback parameters in Vitest tests and lifecycle hooks.
- [`vitest/no-focused-tests`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/vitest-no-focused-tests.ts): reject `test.only`, `it.only`, `describe.only`, `fit` and `fdescribe`.
- [`vitest/no-identical-title`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/vitest-no-identical-title.ts): reject duplicate Vitest test or `describe` titles within the same suite scope.
- [`vitest/no-standalone-expect`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/vitest-no-standalone-expect.ts): reject `expect(...)` and `assert` calls outside Vitest tests and hooks.
- [`vitest/no-test-return-statement`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/vitest-no-test-return-statement.ts): reject `return` statements with a value in the callback of a Vitest test.
- [`vitest/prefer-to-have-length`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/vitest-prefer-to-have-length.ts): prefer `expect(value).toHaveLength(n)` over asserting on `value.length` with `toBe`.
- [`vitest/valid-describe-callback`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/vitest-valid-describe-callback.ts): validate the shape of Vitest `describe` callbacks.
- [`vitest/valid-expect`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/vitest-valid-expect.ts): validate `expect(...)` arity and matcher chaining: a value with an optional message, terminated by a matcher call, and async matchers properly awaited.
- [`vitest/valid-title`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/vitest-valid-title.ts): require non-empty Vitest test and `describe` titles that show their text, without spaces around it or the name of the function in front.

### Testing Library

Testing Library test source rules for TS/TSX test files. AST-only. The rules report only in a file that imports a Testing Library package, except `testing-library/consistent-data-testid`, which reads every file with JSX.

Source: [`eslint-plugin-testing-library`](https://github.com/testing-library/eslint-plugin-testing-library).

- [`testing-library/await-async-events`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-await-async-events.ts): require Promise-returning user-event methods to be awaited.
- [`testing-library/await-async-queries`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-await-async-queries.ts): require `findBy*` queries to be awaited.
- [`testing-library/await-async-utils`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-await-async-utils.ts): require `waitFor` and `waitForElementToBeRemoved` to be awaited.
- [`testing-library/no-await-sync-events`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-no-await-sync-events.ts): reject `await` on synchronous `fireEvent.*` calls.
- [`testing-library/no-await-sync-queries`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-no-await-sync-queries.ts): reject `await` on synchronous `getBy*` and `queryBy*` queries.
- [`testing-library/no-container`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-no-container.ts): reject calls of the methods of a render result's `container`, such as `container.querySelector(...)`.
- [`testing-library/no-node-access`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-no-node-access.ts): reject DOM traversal (`parentElement`, `children`, ...) off a query result, and its `click()`, `select()`, and `submit()`.
- [`testing-library/prefer-screen-queries`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-prefer-screen-queries.ts): prefer `screen.*` queries over render-result query functions.
- [`testing-library/no-debugging-utils`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-no-debugging-utils.ts): reject committed debug helpers such as `debug()`, `prettyFormat()`, and `logTestingPlaygroundURL()`.
- [`testing-library/no-dom-import`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-no-dom-import.ts): reject direct imports from `@testing-library/dom` in favor of the framework adapter.
- [`testing-library/no-manual-cleanup`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-no-manual-cleanup.ts): reject manual `cleanup()` calls and hooks that take it, as in `afterEach(cleanup)`.
- [`testing-library/no-test-id-queries`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-no-test-id-queries.ts): reject `*ByTestId` queries in favor of accessibility-driven queries.
- [`testing-library/no-wait-for-multiple-assertions`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-no-wait-for-multiple-assertions.ts): reject a further assertion on the same value inside a single `waitFor` callback.
- [`testing-library/no-wait-for-side-effects`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-no-wait-for-side-effects.ts): reject mutating calls (e.g. `fireEvent.*`) inside a `waitFor` callback.
- [`testing-library/no-wait-for-snapshot`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-no-wait-for-snapshot.ts): reject `toMatchSnapshot` / `toMatchInlineSnapshot` inside a `waitFor` callback.
- [`testing-library/prefer-find-by`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-prefer-find-by.ts): prefer `findBy*` over `waitFor(() => getBy*(...))`.
- [`testing-library/prefer-query-by-disappearance`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-prefer-query-by-disappearance.ts): prefer `queryBy*` when waiting for an element to disappear.
- [`testing-library/prefer-user-event`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-prefer-user-event.ts): prefer `user-event` interactions over the `fireEvent.*` calls that have a counterpart.
- [`testing-library/prefer-user-event-setup`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-prefer-user-event-setup.ts): require direct user-event interactions to go through `userEvent.setup()`.
- [`testing-library/no-promise-in-fire-event`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-no-promise-in-fire-event.ts): reject a Promise passed to `fireEvent.*` as the element.
- [`testing-library/no-render-in-lifecycle`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-no-render-in-lifecycle.ts): reject `render()` calls inside `beforeEach`, `beforeAll`, `afterEach`, and `afterAll`.
- [`testing-library/no-unnecessary-act`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-no-unnecessary-act.ts): reject wrapping Testing Library calls or an empty callback in `act(...)`.
- [`testing-library/consistent-data-testid`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-consistent-data-testid.tsx): require `data-testid` values to match the configured `testIdPattern`.
- [`testing-library/no-global-regexp-flag-in-query`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-no-global-regexp-flag-in-query.ts): reject `/g` regex flags inside Testing Library query arguments.
- [`testing-library/prefer-explicit-assert`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-prefer-explicit-assert.ts): reject standalone `getBy*` and `findBy*` queries used as implicit assertions.
- [`testing-library/prefer-implicit-assert`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-prefer-implicit-assert.ts): reject redundant presence matchers such as `toBeInTheDocument()` around `getBy*` and `findBy*` queries.
- [`testing-library/prefer-presence-queries`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-prefer-presence-queries.ts): require presence assertions to use `getBy*` and absence assertions to use `queryBy*`.
- [`testing-library/prefer-query-matchers`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-prefer-query-matchers.ts): reject `toBeNull`, `toBeTruthy`, and `toBeFalsy` around Testing Library queries in favor of document matchers.
- [`testing-library/render-result-naming-convention`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/testing-library-render-result-naming-convention.ts): require `render()` results to be named `view`, `utils`, or `renderResult`, or to be destructured.

### Playwright

Playwright end-to-end test rules applied to TypeScript test files driven by the `@playwright/test` runner. Guard Playwright-specific patterns, locator usage, web-first assertions, focused/slowed tests. That would otherwise compile and run silently.

Source: [`eslint-plugin-playwright`](https://github.com/playwright-community/eslint-plugin-playwright).

- [`playwright/expect-expect`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-expect-expect.ts): require every Playwright test body to contain at least one `expect(...)` call.
- [`playwright/max-expects`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-max-expects.ts): limit the assertion count inside a single Playwright test body.
- [`playwright/no-conditional-expect`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-no-conditional-expect.ts): reject `expect(...)` calls under conditional branches in Playwright tests.
- [`playwright/no-conditional-in-test`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-no-conditional-in-test.ts): reject conditional logic inside Playwright test bodies.
- [`playwright/no-duplicate-hooks`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-no-duplicate-hooks.ts): reject duplicate Playwright setup/teardown hook calls in the same `test.describe`.
- [`playwright/no-duplicate-slow`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-no-duplicate-slow.ts): reject repeated `test.slow()` calls inside the same test.
- [`playwright/no-element-handle`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-no-element-handle.ts): reject the legacy `ElementHandle`-style Playwright API (`page.$`, `page.$$`, `elementHandle()`, `elementHandles()`).
- [`playwright/no-eval`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-no-eval.ts): reject `page.$eval` and `page.$$eval`.
- [`playwright/no-focused-test`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-no-focused-test.ts): reject `test.only`, `test.describe.only`, and similar focused Playwright tests.
- [`playwright/no-force-option`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-no-force-option.ts): reject Playwright `{ force: true }` options on actionable commands.
- [`playwright/no-get-by-title`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-no-get-by-title.ts): reject `getByTitle(...)` locators.
- [`playwright/no-hooks`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-no-hooks.ts): reject Playwright `test.beforeEach` / `test.afterEach` / etc.
- [`playwright/no-nested-step`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-no-nested-step.ts): reject nested `test.step(...)` calls.
- [`playwright/no-networkidle`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-no-networkidle.ts): reject the `networkidle` load-state in `page.waitForLoadState` and navigation options.
- [`playwright/no-nth-methods`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-no-nth-methods.ts): reject `.first()`, `.last()`, and `.nth(...)` on locators.
- [`playwright/no-page-pause`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-no-page-pause.ts): reject `page.pause()` debugging calls.
- [`playwright/no-skipped-test`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-no-skipped-test.ts): reject `test.skip`, `test.describe.skip`, `test.step.skip`, and the conditional `test.skip()` annotation.
- [`playwright/no-slowed-test`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-no-slowed-test.ts): reject `test.slow()` marks on Playwright tests.
- [`playwright/no-standalone-expect`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-no-standalone-expect.ts): reject `expect(...)` calls outside the body of a Playwright test or lifecycle hook.
- [`playwright/no-wait-for-navigation`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-no-wait-for-navigation.ts): reject `page.waitForNavigation`.
- [`playwright/no-wait-for-selector`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-no-wait-for-selector.ts): reject `page.waitForSelector`.
- [`playwright/no-wait-for-timeout`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-no-wait-for-timeout.ts): reject `page.waitForTimeout(ms)` sleeps.
- [`playwright/prefer-locator`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-prefer-locator.ts): prefer locator-based Playwright APIs over page-level convenience methods.
- [`playwright/prefer-to-have-count`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-prefer-to-have-count.ts): prefer `expect(locator).toHaveCount(n)` over asserting on `await locator.count()`.
- [`playwright/prefer-to-have-length`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-prefer-to-have-length.ts): prefer `expect(value).toHaveLength(n)` over asserting on `value.length` directly.
- [`playwright/prefer-web-first-assertions`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-prefer-web-first-assertions.ts): prefer Playwright web-first assertions over asserting on a value that a locator returned once.
- [`playwright/require-to-pass-timeout`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-require-to-pass-timeout.ts): require an explicit `timeout` option on `expect(...).toPass(...)`.
- [`playwright/require-to-throw-message`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-require-to-throw-message.ts): require a message argument on `expect(...).toThrow(...)`.
- [`playwright/valid-describe-callback`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-valid-describe-callback.ts): validate the shape of Playwright `test.describe` callbacks.
- [`playwright/valid-expect`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-valid-expect.ts): validate the arguments of `expect(...)`.
- [`playwright/valid-title`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/playwright-valid-title.ts): require non-empty Playwright test, `describe` and step titles, without spaces around them or the name of the function in front, reading a `const` behind a name.

### Cypress

Cypress end-to-end test rules. Apply to TypeScript/TSX sources that use the Cypress runner (`cy.*` commands and Mocha-style `describe`/`it` blocks). Detect Cypress-specific anti-patterns such as async test bodies, missing assertions before screenshots, or deprecated XPath selectors.

Source: [`eslint-plugin-cypress`](https://github.com/cypress-io/eslint-plugin-cypress).

- [`cypress/assertion-before-screenshot`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/cypress-assertion-before-screenshot.ts): require a Cypress assertion directly before each `cy.screenshot()`.
- [`cypress/no-and`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/cypress-no-and.ts): prefer `.should()` over `.and()` when starting Cypress assertion chains.
- [`cypress/no-assigning-return-values`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/cypress-no-assigning-return-values.ts): reject assigning the return value of Cypress commands.
- [`cypress/no-async-before`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/cypress-no-async-before.ts): reject async `before` and `beforeEach` callbacks.
- [`cypress/no-async-tests`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/cypress-no-async-tests.ts): reject async Cypress test callbacks.
- [`cypress/no-chained-get`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/cypress-no-chained-get.ts): reject chained `.get()` calls.
- [`cypress/no-debug`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/cypress-no-debug.ts): reject `cy.debug()` and chained `.debug()` commands.
- [`cypress/no-force`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/cypress-no-force.ts): reject `{ force: true }` on Cypress action commands.
- [`cypress/no-pause`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/cypress-no-pause.ts): reject `cy.pause()` and chained `.pause()` commands.
- [`cypress/no-unnecessary-waiting`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/cypress-no-unnecessary-waiting.ts): reject numeric `cy.wait(...)` sleeps.
- [`cypress/no-xpath`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/cypress-no-xpath.ts): reject deprecated `cy.xpath()` selectors.
- [`cypress/require-data-selectors`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/cypress-require-data-selectors.ts): require statically known `cy.get()` selectors to target `data-*` attributes.
- [`cypress/unsafe-to-chain-command`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/cypress-unsafe-to-chain-command.ts): reject chaining more commands after Cypress action commands.

### Storybook

Storybook CSF and configuration rules. Apply to `*.stories.ts(x)` and `.storybook/main.ts` files. Cover CSF metadata shape, named story exports, deprecated `storiesOf`, interaction-test imports, direct renderer-package imports, and addon installation checks. `storybook/no-uninstalled-addons` accepts `{ packageJsonLocation?: string; ignore?: string[] }`; without an explicit path it walks upward from the linted Storybook config file to find `package.json`.

Source: [`eslint-plugin-storybook`](https://github.com/storybookjs/eslint-plugin-storybook).

- [`storybook/await-interactions`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/storybook-await-interactions.ts): require play-function interactions to be awaited.
- [`storybook/context-in-play-function`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/storybook-context-in-play-function.ts): require forwarding the play-function `context` argument when invoking another story's `play` function.
- [`storybook/csf-component`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/storybook-csf-component.ts): require the CSF default meta object to declare a `component`.
- [`storybook/default-exports`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/storybook-default-exports.ts): require every story file to provide the CSF default export.
- [`storybook/hierarchy-separator`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/storybook-hierarchy-separator.ts): reject the legacy `|` separator in Storybook story titles.
- [`storybook/meta-inline-properties`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/storybook-meta-inline-properties.ts): require `title` and `args` in CSF meta to be inline literals.
- [`storybook/meta-satisfies-type`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/storybook-meta-satisfies-type.ts): require CSF meta objects to type-check with `satisfies Meta<…>` rather than a `: Meta<…>` annotation or `as` cast.
- [`storybook/no-redundant-story-name`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/storybook-no-redundant-story-name.ts): reject `name` metadata on a story when it matches Storybook's auto-derived name from the export identifier.
- [`storybook/no-renderer-packages`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/storybook-no-renderer-packages.ts): reject direct imports from Storybook renderer packages.
- [`storybook/no-stories-of`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/storybook-no-stories-of.ts): reject the legacy `storiesOf(...)` builder API.
- [`storybook/no-title-property-in-meta`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/storybook-no-title-property-in-meta.ts): reject the `title` property in CSF meta when the project uses Storybook's auto-title generation.
- [`storybook/no-uninstalled-addons`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/storybook-no-uninstalled-addons.ts): validate Storybook addon names against the project's dependencies.
- [`storybook/prefer-pascal-case`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/storybook-prefer-pascal-case.ts): require named story exports to use PascalCase.
- [`storybook/story-exports`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/storybook-story-exports.ts): require every story file to export at least one named story alongside the default meta.
- [`storybook/use-storybook-expect`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/storybook-use-storybook-expect.ts): require `expect` to be imported from `@storybook/test`, `storybook/test` or `@storybook/jest` in play functions.
- [`storybook/use-storybook-testing-library`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/storybook-use-storybook-testing-library.ts): reject direct Testing Library imports inside story files; use the Storybook-bundled re-exports.

### TanStack Query

TanStack Query rules. Guard the ergonomic and correctness contracts of TanStack Query (`useQuery`, `useMutation`, query-options factories) inside React TypeScript sources.

Source: [`@tanstack/eslint-plugin-query`](https://github.com/TanStack/query/tree/main/packages/eslint-plugin-query).

- [`tanstack-query/exhaustive-deps`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/tanstack-query-exhaustive-deps.ts): require `queryKey` arrays to enumerate every reactive identifier the `queryFn` reads.
- [`tanstack-query/infinite-query-property-order`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/tanstack-query-infinite-query-property-order.ts): require `queryFn` to come before `getPreviousPageParam` and `getNextPageParam` in infinite query options.
- [`tanstack-query/mutation-property-order`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/tanstack-query-mutation-property-order.ts): require `useMutation` callbacks to declare `onMutate` before `onError` and `onSettled`.
- [`tanstack-query/no-rest-destructuring`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/tanstack-query-no-rest-destructuring.ts): reject `...rest` destructuring on TanStack Query hook results.
- [`tanstack-query/no-unstable-deps`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/tanstack-query-no-unstable-deps.ts): reject passing entire TanStack Query hook results into React dependency arrays.
- [`tanstack-query/no-void-query-fn`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/tanstack-query-no-void-query-fn.ts): reject `queryFn` callbacks that resolve to `void` or `undefined`.
- [`tanstack-query/prefer-query-options`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/tanstack-query-prefer-query-options.ts): prefer wrapping query options in the `queryOptions()` helper.
- [`tanstack-query/stable-query-client`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/tanstack-query-stable-query-client.ts): reject creating a `QueryClient` inside a React component or hook body.

### Promise

Promise correctness and style rules. Check the chain shape of Promise-using code: every chain ends with `catch`, no callback inside a `then`, no nested `.then().then()`, and so on. AST-local only, type-aware Promise checks belong with `typescript/*` checker rules.

Source: [`eslint-plugin-promise`](https://github.com/eslint-community/eslint-plugin-promise).

- [`promise/always-return`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/promise-always-return.ts): require `.then(...)` callbacks to return a value or throw.
- [`promise/avoid-new`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/promise-avoid-new.ts): reject every `new Promise(...)` construction.
- [`promise/catch-or-return`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/promise-catch-or-return.ts): require unreturned promise chains to terminate with `catch()`.
- [`promise/no-callback-in-promise`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/promise-no-callback-in-promise.ts): reject a call of `callback`, `cb`, `next`, or `done` inside a `then()` or `catch()` handler.
- [`promise/no-multiple-resolved`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/promise-no-multiple-resolved.ts): detect a resolve/reject call that a path of a Promise executor reaches after another one.
- [`promise/no-native`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/promise-no-native.ts): require every file that uses `Promise` to import or require the implementation explicitly.
- [`promise/no-nesting`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/promise-no-nesting.ts): reject nested `then()`/`catch()` calls inside the body of a Promise callback.
- [`promise/no-new-statics`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/promise-no-new-statics.ts): reject `new` applied to Promise statics such as `new Promise.resolve(x)`.
- [`promise/no-promise-in-callback`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/promise-no-promise-in-callback.ts): reject building a promise chain inside the body of an error-first callback.
- [`promise/no-return-in-finally`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/promise-no-return-in-finally.ts): reject a `return` with a value inside a `finally()` callback.
- [`promise/no-return-wrap`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/promise-no-return-wrap.ts): reject `return Promise.resolve(x)` and `return Promise.reject(x)` inside promise callbacks.
- [`promise/param-names`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/promise-param-names.ts): enforce canonical parameter names (`resolve`, `reject`) on Promise executor functions.
- [`promise/prefer-await-to-callbacks`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/promise-prefer-await-to-callbacks.ts): flag continuation-passing callback shapes and suggest an `async`/`await` rewrite.
- [`promise/prefer-await-to-then`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/promise-prefer-await-to-then.ts): prefer `await` over explicit `.then()`/`.catch()`/`.finally()` chains.
- [`promise/prefer-catch`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/promise-prefer-catch.ts): prefer `.catch(handler)` over the two-argument form `.then(onFulfilled, onRejected)`.
- [`promise/spec-only`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/promise-spec-only.ts): reject members of `Promise` and `Promise.prototype` that the spec does not define, such as `Promise.done` or `Promise.prototype.spread`.
- [`promise/valid-params`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/promise-valid-params.ts): enforce the argument counts the Promise spec defines for each method.

### Unicorn

Modernization and style rules spanning array iteration, string and regex idioms, Node.js APIs, error handling, module syntax, DOM APIs, and code shape. Rewrite legacy patterns into their modern counterparts (`for...of` over `forEach`, `Array#flatMap` over `map().flat()`, `String#replaceAll` over a global-regex `replace`, `Math.trunc` over `| 0`), forbid known anti-patterns (`null` literals, abusive `eslint-disable`, `new Buffer`, `process.exit`, `instanceof Array`), and pin a consistent style for things [ESLint core](#eslint-core) and [TypeScript](#typescript) leave underspecified (filename case, numeric separators, catch-binding names, expiring TODOs, escape-sequence case, switch-case braces). Most rules are pure AST checks; binding-aware rules use the TypeScript checker when lexical identity is part of the contract.

Source: [`eslint-plugin-unicorn`](https://github.com/sindresorhus/eslint-plugin-unicorn).

- [`unicorn/better-regex`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-better-regex.ts): rewrite regex literals into shorter, consistent, and safer form (character-class shorthands, redundant ranges).
- [`unicorn/catch-error-name`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-catch-error-name.ts): enforce a canonical parameter name (`error`) in `catch` clauses.
- [`unicorn/consistent-assert`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-consistent-assert.ts): prefer `assert.strictEqual` / `assert.notStrictEqual` over `assert.equal` / `assert.notEqual` of `node:assert`.
- [`unicorn/consistent-date-clone`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-consistent-date-clone.ts): prefer passing a `Date` directly to the `Date` constructor when cloning, not `date.getTime()`.
- [`unicorn/consistent-destructuring`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-consistent-destructuring.ts): once a property is destructured from an object, require subsequent reads to use the destructured binding.
- [`unicorn/consistent-empty-array-spread`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-consistent-empty-array-spread.ts): reject a ternary spread inside an array literal with an array literal in one branch and visibly no array in the other.
- [`unicorn/consistent-existence-index-check`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-consistent-existence-index-check.ts): compare a `const` bound to `indexOf` / `lastIndexOf` / `findIndex` / `findLastIndex` against the `-1` sentinel (`=== -1` / `!== -1`) rather than against zero (`< 0`, `>= 0`, `> -1`).
- [`unicorn/consistent-function-scoping`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-consistent-function-scoping.ts): report a function that captures nothing from the scope around it and can move out of it.
- [`unicorn/consistent-template-literal-escape`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-consistent-template-literal-escape.ts): enforce the `\${` spelling over `$\{` when escaping `${` in template literals.
- [`unicorn/custom-error-definition`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-custom-error-definition.ts): require the constructor of an `Error` subclass to call `super(...)`.
- [`unicorn/empty-brace-spaces`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-empty-brace-spaces.ts): reject whitespace inside empty `{}` braces.
- [`unicorn/error-message`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-error-message.ts): require a non-empty text as the `message` of a built-in `Error`.
- [`unicorn/escape-case`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-escape-case.ts): require uppercase values in the escape sequences of strings, templates and regular expressions (`\xA9` over `\xa9`).
- [`unicorn/expiring-todo-comments`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-expiring-todo-comments.ts): require a `[condition]` after every `TODO`/`FIXME`/`XXX` marker of a comment.
- [`unicorn/explicit-length-check`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-explicit-length-check.ts): require explicit comparison of `.length` / `.size` instead of relying on truthy coercion.
- [`unicorn/filename-case`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-filename-case.ts): enforce a single case style (kebab/camel/snake/pascal) for source filenames and directory names.
- [`unicorn/import-style`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-import-style.ts): restrict each module's allowed import styles (named only, default only, namespace only); supports per-module `styles` maps, default-table extension, and per-syntax-family check toggles.
- [`unicorn/isolated-functions`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-isolated-functions.ts): reject references to outer-scope variables inside functions marked as isolated (e.g., the body of a web worker).
- [`unicorn/new-for-builtins`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-new-for-builtins.ts): require `new` when calling builtin constructors like `Error`, `Map`, `Set`, `Date`, and forbid `new` on primitive wrappers like `String`, `Number`, `Boolean`.
- [`unicorn/no-abusive-eslint-disable`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-abusive-eslint-disable.ts): require every `eslint-disable*` or `lint-disable*` directive to name the rules it disables.
- [`unicorn/no-accessor-recursion`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-accessor-recursion.ts): reject recursive reads on `this.<prop>` inside the getter / setter for `<prop>`.
- [`unicorn/no-anonymous-default-export`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-anonymous-default-export.ts): require a name on every default-exported function or class, also in `module.exports = …`.
- [`unicorn/no-array-callback-reference`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-array-callback-reference.ts): reject passing a function reference directly as the callback to `map`/`filter`/`forEach`/etc., which silently leaks extra index/array arguments.
- [`unicorn/no-array-for-each`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-array-for-each.ts): prefer `for...of` over `Array.prototype.forEach`.
- [`unicorn/no-array-method-this-argument`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-array-method-this-argument.ts): reject the second `thisArg` argument to array methods and the third one to `Array.from` / `Array.fromAsync`; use an explicit closure instead.
- [`unicorn/no-array-reduce`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-array-reduce.ts): reject `Array#reduce` / `Array#reduceRight` in favor of explicit loops or other helpers; a callback that only returns one operation is accepted by default.
- [`unicorn/no-array-reverse`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-array-reverse.ts): prefer `Array#toReversed` over the mutating `Array#reverse`.
- [`unicorn/no-array-sort`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-array-sort.ts): prefer `Array#toSorted` over the mutating `Array#sort`.
- [`unicorn/no-await-expression-member`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-await-expression-member.ts): reject member access on an awaited expression, `(await x).y` and `(await x)[0]`.
- [`unicorn/no-await-in-promise-methods`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-await-in-promise-methods.ts): reject `await` inside arrays passed to `Promise.all`/`Promise.allSettled`/`Promise.race`/`Promise.any`. The awaits serialize the calls.
- [`unicorn/no-console-spaces`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-console-spaces.ts): reject leading or trailing spaces in arguments to `console.log` and friends, `console` already inserts spaces between arguments.
- [`unicorn/no-document-cookie`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-document-cookie.ts): reject assignments to `document.cookie`; use the Cookie Store API or a wrapper.
- [`unicorn/no-empty-file`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-empty-file.ts): reject source files with nothing but comments, directives, empty statements and empty blocks.
- [`unicorn/no-for-loop`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-for-loop.ts): prefer `for...of` over index-based `for` loops that only read the current element.
- [`unicorn/no-hex-escape`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-hex-escape.ts): prefer Unicode escape (`\u00A9`) over hexadecimal escape (`\xA9`) in strings, templates and regular expressions.
- [`unicorn/no-immediate-mutation`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-immediate-mutation.ts): reject changing a variable directly after its assignment (`const a = [1]; a.push(2);`); write the change into the assigned value.
- [`unicorn/no-instanceof-builtins`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-instanceof-builtins.ts): reject `instanceof` with a built-in constructor, which fails across realms and for primitives.
- [`unicorn/no-invalid-fetch-options`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-invalid-fetch-options.ts): reject GET / HEAD `fetch()` calls that also set a request `body`, which throws at runtime.
- [`unicorn/no-invalid-remove-event-listener`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-invalid-remove-event-listener.ts): reject `removeEventListener` calls whose handler argument is a fresh function reference and therefore matches no registered listener.
- [`unicorn/no-keyword-prefix`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-keyword-prefix.ts): reject identifiers that start with a reserved word (`newFoo`, `classBar`) where they are declared.
- [`unicorn/no-lonely-if`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-lonely-if.ts): reject `if` as the only statement inside an `if` without `else`; join the conditions with `&&`. The core `no-lonely-if` covers `else` blocks.
- [`unicorn/no-magic-array-flat-depth`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-magic-array-flat-depth.ts): reject magic-number depth arguments to `Array#flat`; require `Infinity`, a named constant or a comment.
- [`unicorn/no-named-default`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-named-default.ts): reject `import { default as a }` and `export { a as default }`; use the default forms.
- [`unicorn/no-negated-condition`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-negated-condition.ts): reject negated conditions in `if`/`else` and ternaries when the positive form is shorter.
- [`unicorn/no-negation-in-equality-check`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-negation-in-equality-check.ts): reject `!a === b`; require `a !== b` or `!(a === b)`.
- [`unicorn/no-nested-ternary`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-nested-ternary.ts): reject ternaries nested inside other ternaries; one nested level in parentheses is accepted.
- [`unicorn/no-new-array`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-new-array.ts): reject the `new Array(...)` constructor; use array literals or `Array.from` / `Array.of`.
- [`unicorn/no-new-buffer`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-new-buffer.ts): reject the deprecated `new Buffer()` constructor; use `Buffer.from` or `Buffer.alloc`.
- [`unicorn/no-null`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-null.ts): reject the `null` literal in favor of `undefined`; strict comparisons are accepted by default.
- [`unicorn/no-object-as-default-parameter`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-object-as-default-parameter.ts): reject inline object literals as default values for function parameters.
- [`unicorn/no-process-exit`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-process-exit.ts): reject `process.exit()` outside commands, worker threads and `process.on` handlers; throw or return a non-zero status instead.
- [`unicorn/no-single-promise-in-promise-methods`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-single-promise-in-promise-methods.ts): reject `Promise.all`/`Promise.race`/`Promise.any` called with a single-element array; the wrapper is redundant.
- [`unicorn/no-static-only-class`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-static-only-class.ts): reject classes whose every member is `static`; use a plain module-level namespace instead.
- [`unicorn/no-thenable`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-thenable.ts): reject defining a property named `then` on objects, modules, or classes, `await` and Promise resolution accidentally invoke it.
- [`unicorn/no-this-assignment`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-this-assignment.ts): reject `const self = this` and similar aliases; capture via arrow functions instead.
- [`unicorn/no-typeof-undefined`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-typeof-undefined.ts): reject `typeof x === "undefined"`; compare against `undefined` directly.
- [`unicorn/no-unnecessary-array-flat-depth`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-unnecessary-array-flat-depth.ts): reject `1` as the explicit depth argument of `Array#flat`; the default is already `1`.
- [`unicorn/no-unnecessary-array-splice-count`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-unnecessary-array-splice-count.ts): reject a repeated receiver length or Infinity count in exactly two-argument splice/toSpliced calls; insertion arguments and other receiver lengths are retained.
- [`unicorn/no-unnecessary-await`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-unnecessary-await.ts): reject `await` on an expression that cannot be a promise, such as a literal or another `await`.
- [`unicorn/no-unnecessary-polyfills`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-unnecessary-polyfills.ts): reject polyfill imports for APIs already available in the project's targeted Node/browser baseline.
- [`unicorn/no-unnecessary-slice-end`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-unnecessary-slice-end.ts): reject a repeated receiver length or Infinity as the end of a two-argument slice; another receiver's bound is retained.
- [`unicorn/no-unreadable-array-destructuring`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-unreadable-array-destructuring.ts): reject destructuring patterns with long hole runs (`[,,,,a]`); use a named index instead.
- [`unicorn/no-unreadable-iife`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-unreadable-iife.ts): reject an immediately called arrow whose body is an expression in parentheses.
- [`unicorn/no-unused-properties`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-unused-properties.ts): reject object properties that are never read after definition.
- [`unicorn/no-useless-collection-argument`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-useless-collection-argument.ts): reject useless initializer arguments (`new Map([])`, `new Set(undefined)`, `new Set(a ?? [])`) on collection constructors.
- [`unicorn/no-useless-error-capture-stack-trace`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-useless-error-capture-stack-trace.ts): reject `Error.captureStackTrace(this, MyError)` in the constructor of a class that extends a built-in error; another function as second argument, or none, is accepted.
- [`unicorn/no-useless-fallback-in-spread`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-useless-fallback-in-spread.ts): reject empty fallbacks in object spread; array and call-argument spread retain their iterable fallback.
- [`unicorn/no-useless-iterator-to-array`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-useless-iterator-to-array.ts): reject `iterator.toArray()` where the iterator can be consumed directly (e.g., inside `for...of`).
- [`unicorn/no-useless-length-check`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-useless-length-check.ts): reject an `arr.length` check beside `arr.some()`, `arr.every()` or an `arr.forEach()` whose result nothing reads, which already handle an empty array.
- [`unicorn/no-useless-promise-resolve-reject`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-useless-promise-resolve-reject.ts): reject returning or yielding `Promise.resolve(x)` / `Promise.reject(e)` inside `async` functions and callbacks of `then`, `catch` and `finally`, `return x` and `throw e` work identically.
- [`unicorn/no-useless-spread`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-useless-spread.ts): reject spreads that build a collection only to take it apart (`[a, ...[b]]`, `new Set([...a])`, `[...a.toSorted()]`).
- [`unicorn/no-useless-switch-case`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-useless-switch-case.ts): reject every empty `case` clause in the run directly above `default`, whose body executes for them.
- [`unicorn/no-useless-undefined`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-useless-undefined.ts): reject explicit `undefined` returns in functions without a return type.
- [`unicorn/no-zero-fractions`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-no-zero-fractions.ts): reject `1.0` / `1.` / `1.50` in favor of `1`, `1`, and `1.5`.
- [`unicorn/number-literal-case`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-number-literal-case.ts): enforce one consistent case for a numeric literal's radix prefix, hex digits, and exponent (`0xFF` over `0xff`, `1e10` over `1E10`).
- [`unicorn/numeric-separators-style`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-numeric-separators-style.ts): enforce `_` separator grouping (every 3 digits for decimal, every 4 for hex) in numeric literals that already use `_`.
- [`unicorn/prefer-add-event-listener`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-add-event-listener.ts): prefer `addEventListener` / `removeEventListener` over assigning to `on*` properties.
- [`unicorn/prefer-array-find`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-array-find.ts): prefer `Array#find` and `Array#findLast` over a `filter(...)` of which one element is read.
- [`unicorn/prefer-array-flat`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-array-flat.ts): prefer `Array#flat` over legacy flattening idioms (`[].concat(...arrs)`, `reduce` with `concat`).
- [`unicorn/prefer-array-flat-map`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-array-flat-map.ts): prefer `Array#flatMap` over `map(...).flat()`.
- [`unicorn/prefer-array-index-of`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-array-index-of.ts): prefer `indexOf` / `lastIndexOf` over `findIndex` / `findLastIndex` when matching by `===`.
- [`unicorn/prefer-array-some`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-array-some.ts): prefer `Array#some` over `filter(...).length > 0`, a tested `find(...)` and `findIndex(...) !== -1`.
- [`unicorn/prefer-at`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-at.ts): prefer `Array#at` / `String#at` over index arithmetic from the end, `slice(-1)[0]` and `_.last(list)`.
- [`unicorn/prefer-bigint-literals`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-bigint-literals.ts): prefer integer bigint literals for safe integer Number operands or exact decimal integer strings; literal spelling requires author normalization.
- [`unicorn/prefer-blob-reading-methods`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-blob-reading-methods.ts): prefer `Blob#arrayBuffer()` / `Blob#text()` over `FileReader#readAsArrayBuffer` / `readAsText`.
- [`unicorn/prefer-class-fields`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-class-fields.ts): prefer class field declarations over the literal assignments to `this.field` that start a constructor.
- [`unicorn/prefer-classlist-toggle`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-classlist-toggle.ts): prefer `Element#classList.toggle(name, condition)` over manual `add`/`remove` branches and over choosing the method by a condition.
- [`unicorn/prefer-code-point`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-code-point.ts): prefer `String#codePointAt` / `String.fromCodePoint` over `charCodeAt` / `fromCharCode`.
- [`unicorn/prefer-date-now`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-date-now.ts): prefer `Date.now()` over every conversion of a `new Date()` without arguments to a number.
- [`unicorn/prefer-default-parameters`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-default-parameters.ts): suggest parameter defaults for first-statement nullish assignments; authors check the different null policy.
- [`unicorn/prefer-dom-node-append`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-dom-node-append.ts): prefer `Node#append` over `Node#appendChild`.
- [`unicorn/prefer-dom-node-dataset`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-dom-node-dataset.ts): prefer `Element#dataset` over the attribute methods for `data-*` attributes.
- [`unicorn/prefer-dom-node-remove`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-dom-node-remove.ts): prefer `ChildNode#remove` over `parent.removeChild(child)`.
- [`unicorn/prefer-dom-node-text-content`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-dom-node-text-content.ts): prefer `Node#textContent` over `HTMLElement#innerText`, also in a destructuring.
- [`unicorn/prefer-event-target`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-event-target.ts): prefer `EventTarget` over Node's `EventEmitter` when the code is shared between Node and the browser.
- [`unicorn/prefer-export-from`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-export-from.ts): prefer `export ... from` over importing-then-re-exporting in two statements for a named import without a rename.
- [`unicorn/prefer-global-this`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-global-this.ts): prefer `globalThis` over `window`, `self`, and `global`.
- [`unicorn/prefer-import-meta-properties`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-import-meta-properties.ts): prefer `import.meta.dirname` / `import.meta.filename` over computing them by `fileURLToPath` and `path.dirname`.
- [`unicorn/prefer-includes`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-includes.ts): prefer `String#includes` / `Array#includes` over `indexOf(...) !== -1` and `some(x => x === value)`.
- [`unicorn/prefer-json-parse-buffer`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-json-parse-buffer.ts): prefer passing a `Buffer` directly to `JSON.parse` (Node 21+) instead of decoding it by `toString()` first.
- [`unicorn/prefer-keyboard-event-key`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-keyboard-event-key.ts): prefer `KeyboardEvent#key` over the deprecated `KeyboardEvent#keyCode` / `charCode` / `which`.
- [`unicorn/prefer-logical-operator-over-ternary`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-logical-operator-over-ternary.ts): suggest logical operators for `a ? a : b` and `!a ? b : a`; authors check evaluation count and fallback policy.
- [`unicorn/prefer-math-min-max`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-math-min-max.ts): prefer `Math.min` / `Math.max` over ternaries computing the same value.
- [`unicorn/prefer-math-trunc`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-math-trunc.ts): prefer `Math.trunc` over `~~x` / `x | 0` for integer truncation.
- [`unicorn/prefer-modern-dom-apis`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-modern-dom-apis.ts): prefer `before` / `after` / `replaceWith` over `insertBefore` / `replaceChild` / `insertAdjacentText`.
- [`unicorn/prefer-modern-math-apis`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-modern-math-apis.ts): prefer `Math.log10` / `Math.log2` / `Math.hypot` / `Math.abs` over their legacy approximations.
- [`unicorn/prefer-module`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-module.ts): prefer ES modules (`import` / `export`) over CommonJS (`require` / `module.exports` / `__dirname` / `__filename`).
- [`unicorn/prefer-native-coercion-functions`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-native-coercion-functions.ts): prefer the bare `String` / `Number` / `Boolean` / `BigInt` / `Symbol` functions over functions that only wrap one.
- [`unicorn/prefer-negative-index`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-negative-index.ts): prefer a tail-relative index argument over one derived from the length of the same receiver; offsets exceeding length require author review.
- [`unicorn/prefer-node-protocol`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-node-protocol.ts): prefer `node:fs` / `node:path` / etc. over the bare Node builtin specifier in imports, `require` and `process.getBuiltinModule`.
- [`unicorn/prefer-number-properties`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-number-properties.ts): prefer `Number.isNaN` / `Number.parseInt` / `Number.NaN` over their global counterparts.
- [`unicorn/prefer-object-from-entries`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-object-from-entries.ts): prefer `Object.fromEntries` over a reducer that only adds one property per element, and over lodash's `fromPairs`.
- [`unicorn/prefer-optional-catch-binding`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-optional-catch-binding.ts): prefer `catch { ... }` over `catch (e) { ... }` when `e` is unused.
- [`unicorn/prefer-prototype-methods`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-prototype-methods.ts): prefer borrowing prototype methods (`Array.prototype.slice.call`) over `[].slice.call` empty-instance lookups and the global `hasOwnProperty.call`.
- [`unicorn/prefer-query-selector`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-query-selector.ts): prefer `Document#querySelector` over `getElementById`, `getElementsByClassName`, and `getElementsByTagName`.
- [`unicorn/prefer-reflect-apply`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-reflect-apply.ts): prefer `Reflect.apply(fn, thisArg, args)` over `fn.apply(null, [...])` and `Function.prototype.apply.call(fn, thisArg, args)`.
- [`unicorn/prefer-regexp-test`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-regexp-test.ts): prefer `RegExp#test` over `String#match` / `RegExp#exec` when only a boolean is needed.
- [`unicorn/prefer-response-static-json`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-response-static-json.ts): prefer `Response.json(value)` over `new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } })`.
- [`unicorn/prefer-set-has`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-set-has.ts): prefer `Set#has` over `Array#includes` for an array that is only searched, and more than once.
- [`unicorn/prefer-set-size`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-set-size.ts): prefer `Set#size` over `[...set].length`.
- [`unicorn/prefer-simple-condition-first`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-simple-condition-first.ts): place identifier and strict-comparison gates before complex conditions in boolean `&&`/`||` chains.
- [`unicorn/prefer-single-call`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-single-call.ts): prefer a single `push`, `unshift`, `classList.add`, `classList.remove` or `importScripts` with several arguments over consecutive calls.
- [`unicorn/prefer-spread`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-spread.ts): suggest spread for single-argument `Array.from` calls when the input is iterable.
- [`unicorn/prefer-string-raw`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-string-raw.ts): prefer `String.raw` for path literals and other strings that would otherwise need backslash escapes.
- [`unicorn/prefer-string-replace-all`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-string-replace-all.ts): prefer `String#replaceAll(literal, replacement)` over `replace(/literal/g, replacement)` for fixed patterns without case-insensitive or sticky flags.
- [`unicorn/prefer-string-slice`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-string-slice.ts): prefer `String#slice` over the deprecated `substr` / `substring`.
- [`unicorn/prefer-string-starts-ends-with`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-string-starts-ends-with.ts): prefer `String#startsWith` / `String#endsWith` over tests of a fixed pattern with one anchor, and over slice-then-compare when the fixed bound equals the literal's JavaScript UTF-16 length, including surrogate pairs and lone surrogates.
- [`unicorn/prefer-string-trim-start-end`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-string-trim-start-end.ts): prefer `String#trimStart` / `String#trimEnd` over the deprecated `trimLeft` / `trimRight`.
- [`unicorn/prefer-structured-clone`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-structured-clone.ts): prefer `structuredClone(x)` over `JSON.parse(JSON.stringify(x))` and `_.cloneDeep(x)` for deep cloning.
- [`unicorn/prefer-switch`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-switch.ts): prefer `switch` over chains of three or more `if` / `else if` branches comparing the same discriminant.
- [`unicorn/prefer-ternary`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-ternary.ts): prefer a ternary over `if` / `else` whose two branches differ only in the right-hand side of a common assignment or in the value of a `return`, `throw`, `await` or `yield`.
- [`unicorn/prefer-top-level-await`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-top-level-await.ts): prefer top-level `await` over `.then`, `.catch` and `.finally` chains, async IIFEs and bare calls of an async function of the file in ES modules.
- [`unicorn/prefer-type-error`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prefer-type-error.ts): require throwing `TypeError` (not a bare `Error`) when the surrounding `if` is a runtime type check.
- [`unicorn/prevent-abbreviations`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-prevent-abbreviations.ts): apply the canonical word-replacement table to bindings, compound names, opt-in property checks, and filenames. This compatibility ID retains the final upstream behavior from before the rule was renamed to `name-replacements`.
- [`unicorn/relative-url-style`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-relative-url-style.ts): remove a leading `./` only when it retains the relative path meaning. Scheme-like and network-path references are retained; empty, query and fragment references require a literal directory base.
- [`unicorn/require-array-join-separator`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-require-array-join-separator.ts): require an explicit separator argument to `Array#join` instead of relying on the default `","`.
- [`unicorn/require-module-attributes`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-require-module-attributes.ts): require non-empty `with` / `assert` options on `import` / `export` statements and `import()` calls that use them at all.
- [`unicorn/require-module-specifiers`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-require-module-specifiers.ts): reject `import {} from "x"` and `export {} from "x"`.
- [`unicorn/require-number-to-fixed-digits-argument`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-require-number-to-fixed-digits-argument.ts): require an explicit digits argument to `Number#toFixed`.
- [`unicorn/require-post-message-target-origin`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-require-post-message-target-origin.ts): require an explicit `targetOrigin` argument to `window.postMessage`.
- [`unicorn/string-content`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-string-content.ts): rewrite configured `patterns` inside string literals and template quasis (e.g., curly quotes for straight ones); no default patterns, per-pattern `suggest` / `fix` / `caseSensitive` / `message`, and AST-selector targeting.
- [`unicorn/switch-case-braces`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-switch-case-braces.ts): require `{}` braces around the statements of a `case` or `default` clause, and reject them in an empty one.
- [`unicorn/switch-case-break-position`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-switch-case-break-position.ts): require a terminating `break`, `continue`, `return`, or `throw` to sit inside a `case` clause's sole block instead of immediately after it.
- [`unicorn/template-indent`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-template-indent.ts): normalize selected multiline template bodies while preserving substitutions and raw escapes; supports tag, function, block-comment, AST-selector, and explicit indentation options.
- [`unicorn/text-encoding-identifier-case`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-text-encoding-identifier-case.ts): enforce a canonical case for text-encoding identifiers — the dash-less `"utf8"` by default (`"UTF-8"` / `"utf-8"` report toward `"utf8"`); the dashed `"utf-8"` is enforced only in `new TextDecoder(...)` / JSX `<meta charset>` / `<form accept-charset>` or under `withDash`, and only `fs.readFile` encodings are autofixed.
- [`unicorn/throw-new-error`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/unicorn-throw-new-error.ts): require `throw new Error(...)` over `throw Error(...)`.

### Regular expressions

Regex-shape rules. Check the structure of regex literals, emptiness, uselessness, flag ordering, shorthand classes, Unicode support. Some rules supersede the regex-related rules in [ESLint core](#eslint-core); both ids exist so projects can keep the legacy ESLint names alongside the regexp-plugin variants.

Source: [`eslint-plugin-regexp`](https://github.com/ota-meshi/eslint-plugin-regexp).

- [`regexp/no-control-character`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/regexp-no-control-character.ts): reject control characters (`\x00`–`\x1F`) embedded in regex literals.
- [`regexp/no-dupe-characters-character-class`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/regexp-no-dupe-characters-character-class.ts): reject duplicate decoded literal characters in simple classes; u/v use Unicode code points and legacy mode uses UTF-16 code units, while ranges and set notation remain conservative.
- [`regexp/no-empty-alternative`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/regexp-no-empty-alternative.ts): reject empty alternatives in a disjunction (`/a||b/`).
- [`regexp/no-empty-capturing-group`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/regexp-no-empty-capturing-group.ts): reject empty capturing groups such as `/()/`.
- [`regexp/no-empty-character-class`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/regexp-no-empty-character-class.ts): reject empty regex character classes (`[]`).
- [`regexp/no-empty-group`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/regexp-no-empty-group.ts): reject empty non-capturing groups such as `/(?:)/`.
- [`regexp/no-empty-lookarounds-assertion`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/regexp-no-empty-lookarounds-assertion.ts): reject empty lookaround assertions such as `/(?=)/` or `/(?!)/`.
- [`regexp/no-misleading-unicode-character`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/regexp-no-misleading-unicode-character.ts): reject a visible character of several parts in a regex class or before a quantifier.
- [`regexp/no-useless-character-class`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/regexp-no-useless-character-class.ts): reject character classes of one member such as `/[x]/`, `/[.]/`, or `/[\d]/`.
- [`regexp/no-useless-escape`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/regexp-no-useless-escape.ts): reject unnecessary escapes inside regex literals.
- [`regexp/no-useless-flag`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/regexp-no-useless-flag.ts): reject regex flags that the literal does not exercise.
- [`regexp/no-useless-quantifier`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/regexp-no-useless-quantifier.ts): reject quantifiers without which the literal matches the same text, such as `/a{1}/`, `/(?:a+|b*)?/`, or `/(?:\b)+/`.
- [`regexp/no-useless-two-nums-quantifier`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/regexp-no-useless-two-nums-quantifier.ts): reject equal min/max quantifiers (`/a{2,2}/`) in favor of `/a{2}/`.
- [`regexp/no-zero-quantifier`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/regexp-no-zero-quantifier.ts): reject zero-repeat quantifiers (`/a{0}/`, `/a{0,0}/`).
- [`regexp/prefer-d`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/regexp-prefer-d.ts): prefer `\d` over `[0-9]` in regex literals.
- [`regexp/prefer-plus-quantifier`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/regexp-prefer-plus-quantifier.ts): prefer `+` over `{1,}` in regex literals.
- [`regexp/prefer-question-quantifier`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/regexp-prefer-question-quantifier.ts): prefer `?` over `{0,1}` in regex literals.
- [`regexp/prefer-star-quantifier`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/regexp-prefer-star-quantifier.ts): prefer `*` over `{0,}` in regex literals.
- [`regexp/prefer-w`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/regexp-prefer-w.ts): prefer `\w` over `[A-Za-z0-9_]` in regex literals.
- [`regexp/require-unicode-regexp`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/regexp-require-unicode-regexp.ts): require regex literals to use the `u` or `v` flag.
- [`regexp/require-unicode-sets-regexp`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/regexp-require-unicode-sets-regexp.ts): require regex literals to use the `v` flag specifically.
- [`regexp/sort-flags`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/regexp-sort-flags.ts): require regex flags to appear in canonical alphabetical order (`dgimsuvy`).

### Security

Security-focused TypeScript source rules. Report likely security smells, non-literal sinks for eval, file I/O, regex construction, child-process spawning, cryptographic primitives. That warrant human review even if no exploit is statically provable. Treat findings as _hints_, not proofs.

Source: [`eslint-plugin-security@4.0.0`](https://github.com/eslint-community/eslint-plugin-security).

- [`security/detect-bidi-characters`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/security-detect-bidi-characters.ts): detect Trojan Source bidi control characters.
- [`security/detect-buffer-noassert`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/security-detect-buffer-noassert.ts): detect Buffer reads/writes with `noAssert` set to true.
- [`security/detect-child-process`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/security-detect-child-process.ts): detect unnamed `child_process` requires and non-literal `exec` commands.
- [`security/detect-disable-mustache-escape`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/security-detect-disable-mustache-escape.ts): detect assignments of `false` to a member named `escapeMarkup`.
- [`security/detect-eval-with-expression`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/security-detect-eval-with-expression.ts): detect `eval` calls whose argument the source does not fix.
- [`security/detect-new-buffer`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/security-detect-new-buffer.ts): detect `new Buffer` with non-literal input.
- [`security/detect-no-csrf-before-method-override`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/security-detect-no-csrf-before-method-override.ts): detect `express.csrf()` called before `express.methodOverride()`.
- [`security/detect-non-literal-fs-filename`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/security-detect-non-literal-fs-filename.ts): detect filesystem calls with non-literal filename arguments.
- [`security/detect-non-literal-regexp`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/security-detect-non-literal-regexp.ts): detect RegExp construction from non-literal patterns.
- [`security/detect-non-literal-require`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/security-detect-non-literal-require.ts): detect `require` calls with non-literal module specifiers.
- [`security/detect-object-injection`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/security-detect-object-injection.ts): detect dynamic bracket access sinks.
- [`security/detect-possible-timing-attacks`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/security-detect-possible-timing-attacks.ts): detect direct equality comparisons involving secret-like identifiers.
- [`security/detect-pseudoRandomBytes`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/security-detect-pseudoRandomBytes.ts): detect `crypto.pseudoRandomBytes`.
- [`security/detect-unsafe-regex`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/security-detect-unsafe-regex.ts): detect high-confidence catastrophic backtracking regex shapes.

### JSDoc

Documentation-comment validation rules. Bundles `eslint-plugin-jsdoc` content checks (tag names, parameter coverage, descriptions) with the lone `eslint-plugin-tsdoc` syntax check (`jsdoc/tsdoc-syntax`). Both target `/** ... */` comments. Formatting concerns (alignment, indentation) are configured through the top-level [`format`](#format) block, not here.

Source: [`eslint-plugin-jsdoc`](https://github.com/gajus/eslint-plugin-jsdoc), [`eslint-plugin-tsdoc`](https://github.com/microsoft/tsdoc).

- [`jsdoc/check-tag-names`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsdoc-check-tag-names.ts): reject unknown JSDoc block tag names.
- [`jsdoc/check-values`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsdoc-check-values.ts): validate closed-set JSDoc tag values such as `@access`.
- [`jsdoc/empty-tags`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsdoc-empty-tags.ts): reject content on marker-only JSDoc tags such as `@async`.
- [`jsdoc/no-types`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsdoc-no-types.ts): reject redundant JSDoc type braces in TypeScript source comments.
- [`jsdoc/reject-any-type`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsdoc-reject-any-type.ts): reject `any` and `*` inside JSDoc type braces.
- [`jsdoc/reject-function-type`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsdoc-reject-function-type.ts): reject the unsafe `Function` type inside JSDoc type braces.
- [`jsdoc/require-description`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsdoc-require-description.ts): require JSDoc blocks to include block-level description text.
- [`jsdoc/require-param-description`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsdoc-require-param-description.ts): require every `@param` tag with a name to include a description.
- [`jsdoc/require-param-name`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsdoc-require-param-name.ts): require every `@param` tag to include a parameter name.
- [`jsdoc/require-property-description`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsdoc-require-property-description.ts): require every `@property` tag with a name to include a description.
- [`jsdoc/require-property-name`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsdoc-require-property-name.ts): require every `@property` tag to include a property name.
- [`jsdoc/require-returns-description`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsdoc-require-returns-description.ts): require every `@returns` tag to include a description.
- [`jsdoc/tsdoc-syntax`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/jsdoc-tsdoc-syntax.ts): validate malformed TSDoc block tags and inline tags in `/** ... */` comments.

### Functional

Functional-programming policy rules. Push code toward immutability, side-effect-free expressions, and expression-style control flow. Most rules are useful in pieces, projects rarely enable the whole family at `"error"`. Enabling the whole set together expresses a strict functional-core / imperative-shell discipline. Diagnostic-only: `ttsc fix` does not rewrite mutation, classes, exceptions, loops, or branching into a functional design.

Source: [`eslint-plugin-functional`](https://github.com/eslint-functional/eslint-plugin-functional).

Recommended preset for projects committing to the discipline:

```ts
// lint.config.ts
export default {
  rules: {
    "functional/no-let": "error",
    "functional/no-loop-statements": "error",
    "functional/no-conditional-statements": "error",
    "functional/no-throw-statements": "error",
    "functional/no-try-statements": "error",
    "functional/no-classes": "error",
    "functional/immutable-data": "error",
    "functional/prefer-readonly-type": "error",
    "functional/type-declaration-immutability": ["error", {
      rules: [{ identifiers: ".*" }],
    }],
  },
} satisfies ITtscLintConfig;
```

- [`functional/functional-parameters`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/functional-functional-parameters.ts): rejects rest parameters, `arguments`, and optionally zero-parameter functions.
- [`functional/immutable-data`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/functional-immutable-data.ts): rejects writes through object/array members and mutable collection methods.
- [`functional/no-class-inheritance`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/functional-no-class-inheritance.ts): rejects class inheritance and abstract classes.
- [`functional/no-classes`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/functional-no-classes.ts): rejects class declarations and expressions.
- [`functional/no-conditional-statements`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/functional-no-conditional-statements.ts): rejects `if` and `switch` statements.
- [`functional/no-expression-statements`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/functional-no-expression-statements.ts): rejects every expression statement except a `yield` and a directive such as `"use strict"`.
- [`functional/no-let`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/functional-no-let.ts): rejects `let` declarations.
- [`functional/no-loop-statements`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/functional-no-loop-statements.ts): rejects imperative loop statements.
- [`functional/no-mixed-types`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/functional-no-mixed-types.ts): rejects type/interface declarations that mix functions with other members.
- [`functional/no-promise-reject`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/functional-no-promise-reject.ts): rejects `Promise.reject(...)`.
- [`functional/no-return-void`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/functional-no-return-void.ts): rejects void returns and void-returning declarations.
- [`functional/no-this-expressions`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/functional-no-this-expressions.ts): rejects `this` expressions.
- [`functional/no-throw-statements`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/functional-no-throw-statements.ts): rejects `throw` statements.
- [`functional/no-try-statements`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/functional-no-try-statements.ts): rejects `try`/`catch`/`finally` statements.
- [`functional/prefer-immutable-types`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/functional-prefer-immutable-types.ts): prefers readonly/immutable type annotations.
- [`functional/prefer-property-signatures`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/functional-prefer-property-signatures.ts): prefers function-property signatures over method signatures.
- [`functional/prefer-readonly-type`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/functional-prefer-readonly-type.ts): requires readonly arrays, tuples, properties, class fields, index signatures, and mapped types.
- [`functional/prefer-tacit`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/functional-prefer-tacit.ts): reports simple one-argument forwarding wrappers.
- [`functional/readonly-type`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/functional-readonly-type.ts): enforces the configured readonly type spelling.
- [`functional/type-declaration-immutability`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/functional-type-declaration-immutability.ts): requires matching type declarations to expose readonly member shapes.

### Architecture boundaries

Architecture-boundary rules enforce import direction and module visibility between configured source-path _elements_ (layers, features, apps in a monorepo). Every rule operates on the _resolved file_ of an import. Relative imports and `paths` aliases are followed to the real `.ts`/`.tsx`/`.d.ts` file before classification. Boundary diagnostics do not offer autofixes, a violation usually needs an API or architecture decision, not a mechanical import rewrite.

Source: ported from [`eslint-plugin-boundaries`](https://github.com/javierbrea/eslint-plugin-boundaries).

Example configuration:

```ts
// lint.config.ts
export default {
  rules: {
    "boundaries/element-types": ["error", {
      elements: [
        { type: "app", pattern: "src/app/**" },
        { type: "domain", pattern: "src/domain/**", entry: "index.ts", private: "internal/**" },
      ],
      rules: [{ from: "app", disallow: "domain" }],
    }],
    "boundaries/entry-point": ["error", {
      elements: [{ type: "domain", pattern: "src/domain/**", entry: "index.ts" }],
    }],
    "boundaries/no-private": ["error", {
      elements: [{ type: "domain", pattern: "src/domain/**", private: "internal/**" }],
    }],
    "boundaries/no-unknown": ["error", {
      elements: [
        { type: "app", pattern: "src/app/**" },
        { type: "domain", pattern: "src/domain/**" },
      ],
    }],
    "boundaries/external": ["error", { disallow: ["@legacy/sdk"] }],
  },
} satisfies ITtscLintConfig;
```

- [`boundaries/dependencies`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/boundaries-dependencies.ts): unified dependency-direction rule from upstream `eslint-plugin-boundaries`, intended to replace `element-types` / `entry-point` / `external` / `no-private` / `no-unknown` with a single policy block.
- [`boundaries/element-types`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/boundaries-element-types.ts): enforces allowed dependency directions between configured source-path element types.
- [`boundaries/entry-point`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/boundaries-entry-point.ts): requires imports into an element to target its configured public entry files.
- [`boundaries/external`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/boundaries-external.ts): restricts external package imports by package/specifier pattern.
- [`boundaries/no-private`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/boundaries-no-private.ts): rejects imports of configured private files from outside their element.
- [`boundaries/no-unknown`](https://github.com/samchon/ttsc/blob/master/packages/lint/test/testdata/corpus/boundaries-no-unknown.ts): rejects imports of a project file that matches no configured element.

## Third-party rule plugins

Other npm packages can ship lint rules that compile into the same `@ttsc/lint` binary and report through the same diagnostic stream as built-ins. Declare them in `lint.config.ts`:

```ts
// lint.config.ts
import demoPlugin from "ttsc-lint-plugin-demo";
import type { ITtscLintConfig } from "@ttsc/lint";

export default {
  plugins: { demo: demoPlugin },
  rules: { "demo/no-todo-comment": "error" },
} satisfies ITtscLintConfig;
```

`ttsc` copies each declared contributor's Go source into a sub-package of `@ttsc/lint`'s module at build time, so the resulting binary has both built-in and contributor rules registered before `main`. Authoring instructions and the public Go API live in the [`@ttsc/lint` walkthrough → How a contributor package ships](https://ttsc.dev/docs/development/walkthroughs/lint#how-a-contributor-package-ships).

Contributor rules emit autofixes the same way built-ins do, call `ctx.ReportFix(node, message, edits...)` or `ctx.ReportRangeFix(pos, end, message, edits...)`. The `rule/astutil` package re-exports the byte-range helpers built-ins use (`NodeText`, `KeywordStart`, `FindKeyword`, `TokenRange`). See the [contributor autofix path](https://ttsc.dev/docs/development/walkthroughs/lint#the-contributor-autofix-path) section for the full contract and an example.

Contributor lint rules run on declaration files (`.d.ts`, `.d.mts`, `.d.cts`) by default. The engine skips built-in rules whose inspected grammar is not relevant there, but it cannot infer a third-party rule's shape, so contributors keep the conservative default. A lint rule that only inspects executable code can implement the optional `rule.DeclarationFileRule` marker (`VisitsDeclarationFiles() bool { return false }`) to skip those inputs. A true `rule.FormatRule` marker takes precedence over this opt-out: formatting rules always visit declaration files.

Contributor rules also keep accepting options by default because `rule.Context.Options` predates the options-capability contract. A contributor that is genuinely optionless can implement `rule.OptionsRule` with `AcceptsTtscLintOptions() bool { return false }`; the host then rejects any payload before calling the rule. The domain-specific method name avoids capturing an unrelated `AcceptsOptions` method on an existing contributor. The same marker applies to `rule.ProjectRule` implementations.

A contributor rule that declares nothing else runs over every file again on each save of a watch or editor session. A rule whose findings depend only on the visited file implements `rule.CacheableFileRule` with `FileCacheScope()` returning `rule.FileCacheAST`, beside `NeedsTypeChecker() bool { return false }`; then only changed files run. `rule.FileCacheTypes` is the scope for a rule that also uses the types a file can see. Leave the declaration out when the rule reads the disk, the environment, or `ctx.ProjectResult`. See [Keep findings between watch cycles](https://ttsc.dev/docs/development/walkthroughs/lint#keep-findings-between-watch-cycles).

A typed contributor package publishes an ordinary exported interface that maps each rule name to its options object, or to `void` for a severity-only rule. The user passes it, or an intersection of several, as the generic argument of `ITtscLintConfig`; the listed rules then get exact option checking and a payload on a `void` rule is rejected. A namespace that is not passed keeps the open fallback that accepts an unknown payload.

```ts
// the contributor package
export interface IDemoLintRules {
  "demo/no-marker-comment": { markers?: readonly string[] };
  "demo/capitalize-exports": void;
}

// lint.config.ts
import type { ITtscLintConfig } from "@ttsc/lint";
import type { IDemoLintRules } from "ttsc-lint-plugin-demo";

export default {
  rules: { "demo/no-marker-comment": ["error", { markers: ["TODO"] }] },
} satisfies ITtscLintConfig<IDemoLintRules>;
```

Packages that already augment `ITtscLintRuleOptionsMap` or `ITtscLintContributorRules` with `declare module "@ttsc/lint"` keep compiling; the exported-interface form needs no ambient declaration.

### Project-scoped contributor rules

Contributors that validate the loaded Program rather than individual AST nodes can register a public `rule.ProjectRule`:

```go
type noCycles struct{}

func (noCycles) Name() string { return "architecture/no-cycles" }
func (noCycles) Check(ctx *rule.ProjectContext) {
  // ctx.Sources is the user-source set the host read: the tsconfig file list
  // plus every TypeScript source the Program reached through an import, and it
  // may be empty. ctx.Checker is the Program checker, and ctx.Identity keeps
  // logical and physical project paths separate.
  if cycle := findCycle(ctx.Sources, ctx.Checker); cycle != "" {
    ctx.Report(cycle)
  }
}

func init() { rule.RegisterProject(noCycles{}) }
```

Each project rule runs once per project evaluation cycle, before file rules. A resident request can evaluate a new cycle while reusing the loaded Program. `ctx.Identity` includes the invocation cwd, logical and physical config paths and roots, an optional explicit project root, the plugin-config origin, and a lifecycle id. `Report` marks the rule failed and emits one project finding; `Fail` marks it failed without a finding. Later file rules can call `ctx.ProjectResult(name)` and distinguish `absent`, `off`, `not_evaluated`, `passed`, and `failed`.

`ctx.ReportSeverity(rule.SeverityWarn, message)` overrides the level of one project finding. An off rule or off finding remains silent. A warning still marks the project result failed, while only an error fails the command. Snapshots retain each finding's severity, and duplicate messages keep the strongest reported level. Hosts implementing only `ProjectReporter` receive the message at the rule's configured level; `ProjectSeverityReporter` is the optional extension for individual levels.

When a project rule reads local files outside the TypeScript Program, implement `rule.ProjectInputRule` so watch and editor hosts can observe exactly those inputs:

```go
func (evidenceRule) ProjectInputs(ctx *rule.ProjectInputContext) []rule.ProjectInput {
  var options struct {
    Markdown []string `json:"markdown"`
    OpenAPI  string   `json:"openapi"`
  }
  if err := ctx.DecodeOptions(&options); err != nil {
    panic(err)
  }
  inputs := []rule.ProjectInput{{
    Kind: rule.ProjectInputFile,
    Pattern: options.OpenAPI,
  }}
  for _, pattern := range options.Markdown {
    inputs = append(inputs, rule.ProjectInput{
      Kind: rule.ProjectInputGlob,
      Pattern: pattern,
    })
  }
  return inputs
}
```

Relative patterns are anchored to `ctx.Identity.PhysicalProjectRoot`. Exact files remain dependencies while missing, and globs remain populations while they match nothing, so later create, rename, and repair events are observable. The host normalizes symlink aliases and shares duplicate declarations before publishing one snapshot. Declare configured topology rather than only files a successful `Check` happened to read; `ProjectInputs` runs after options and project identity are resolved but before a TypeScript Program is loaded. HTTP(S) URLs are not filesystem inputs and require a contributor-owned polling or conditional-revalidation policy.

For reusable check results, read external inputs through the optional `ctx.Inputs` reader and implement `rule.ProjectInputObservationRule` with `UsesProjectInputReader() bool` returning `true`. The reader belongs to the current Program: its `ReadFile` returns raw bytes and its native directory/path operations preserve their normal results. Keep the existing OS operations when `ctx.Inputs == nil`, as in manually constructed contexts. Call `ctx.Inputs.Unavailable()` when an external bridge or other operation consumes inputs the reader cannot observe. The capability declaration and `ProjectInputs` topology do not certify consumed bytes; unsupported, conflicting or incomplete observations prevent reuse of that check result.

A project rule runs again on each save of a watch or editor session, unless it implements `rule.ProjectResultReuseRule`. The host then asks `ReuseProjectState(state, changes)` whether the last result still holds for the sources that moved, repeats the reads made through `ctx.Inputs`, and skips `Check` when both stand. Such a rule also returns `false` from `NeedsTypeChecker` and `true` from `UsesProjectInputReader`. See [Keep a project result between watch cycles](https://ttsc.dev/docs/development/walkthroughs/lint#keep-a-project-result-between-watch-cycles).

Use `ctx.SetState(value)` when a later file rule needs the exact project binding selected during that check. The host returns the same value without interpreting or serializing it:

```go
type projectBinding struct { /* contributor-owned fields */ }

func (projectGuard) Check(ctx *rule.ProjectContext) {
  ctx.SetState(loadProjectBinding(ctx.Identity))
}

func (guardedFileRule) Check(ctx *rule.Context, node *ast.Node) {
  result := ctx.ProjectResult("demo/project-guard")
  if result.Status != rule.ProjectRulePassed {
    return
  }
  binding, ok := result.State.(*projectBinding)
  if !ok {
    return
  }
  if err := binding.Revalidate(); err != nil {
    result.Report(err.Error())
    return
  }
  useGuardedResource(binding, node)
}
```

`ProjectResult` is a snapshot of the current status and findings, while its `Report` and `Fail` methods remain live until file dispatch finishes. Call `ctx.ProjectResult(name)` again to observe a failure reported by an earlier helper. Equal messages are deduplicated, distinct messages are sorted, and finalized project findings stay ahead of file findings. `absent`, `off`, and `not_evaluated` results expose no state and their mutation methods do nothing.

State belongs to one project evaluation cycle. When a resident request evaluates project rules, it starts a new cycle even if it reuses the loaded Program. The host does not carry it into a watch or LSP rebuild: the new project check attaches that cycle's value and receives a new reporter. Only a `rule.ProjectResultReuseRule` hands its state on. A reporter retained past file dispatch is inert. The host synchronizes status changes and finding deduplication across concurrent files. The contributor must create any required fresh state and synchronize mutable data inside its own value.

Project rules use the normal `rules` map and `extends` order, but only global config entries may configure them. Any entry that contains `files`, including `files: []` or an `off` value, is rejected. Global `ignores` remain source-file filters rather than project-rule selectors. A later bare severity preserves the last explicit tuple options while replacing severity.

CLI, API, watch, and LSP runs carry the same project identity into the native host. Structured API findings use `file: null`. LSP publishes project findings once at the logical config URI with a zero range and no document version; project findings never provide fixes or code actions.

## Sponsors

[![Sponsors](https://raw.githubusercontent.com/samchon/sponsor-images/refs/heads/master/public/circle.svg)](https://github.com/sponsors/samchon)

Thanks for your support.

Your [donation](https://github.com/sponsors/samchon) encourages `ttsc` development.

## References

<!--
AGENT INSTRUCTIONS, adding a new upstream reference.

When you add a new rule family to [Rules](#rules), do all of:

1. Append one bullet to the list immediately below. Shape:
       - [\`<upstream-package>\`](https://github.com/<org>/<repo>)
   Use the npm package name in backticks. Drop the leading `eslint-plugin-` only
   when the rule family namespace itself drops it (e.g. `@next/eslint-plugin-next`,
   `@vitest/eslint-plugin`).
2. If the family namespace inside `@ttsc/lint` (`react/*`, `jest/*`, …) is a port of
   that single upstream, mention the namespace in `### Claim ownership` so the
   maintainers know the port belongs to their family. The paragraph already lists
   `react/*, jest/*, playwright/*, tanstack-query/*, promise/*, and the other family
   namespaces`, extend that list naturally; do not start a new sentence per family.
3. Do NOT put license parentheticals (`(MIT)`, `(BSD-3-Clause)`, etc.) after the
   link. Reader clicks through if they need the license.
4. Order is roughly the same as the family ordering in [Rules](#rules); insert at
   the matching position rather than appending blindly at the end.
-->

`@ttsc/lint` ports the rule semantics from each of the following upstream projects. Each family in [Rules](#rules) cites its origin under a `Source:` line; this section is the consolidated index.

- [ESLint core rules](https://eslint.org/docs/latest/rules/)
- [`typescript-eslint`](https://github.com/typescript-eslint/typescript-eslint)
- [`eslint-plugin-react`](https://github.com/jsx-eslint/eslint-plugin-react)
- [`eslint-plugin-react-hooks`](https://github.com/facebook/react/tree/main/packages/eslint-plugin-react-hooks)
- [`eslint-plugin-react-refresh`](https://github.com/ArnaudBarre/eslint-plugin-react-refresh)
- [`eslint-plugin-react-perf`](https://github.com/cvazac/eslint-plugin-react-perf)
- [`eslint-plugin-jsx-a11y`](https://github.com/jsx-eslint/eslint-plugin-jsx-a11y)
- [`@next/eslint-plugin-next`](https://github.com/vercel/next.js/tree/canary/packages/eslint-plugin-next)
- [`eslint-plugin-solid`](https://github.com/solidjs-community/eslint-plugin-solid)
- [`eslint-plugin-jest`](https://github.com/jest-community/eslint-plugin-jest)
- [`@vitest/eslint-plugin`](https://github.com/vitest-dev/eslint-plugin-vitest)
- [`eslint-plugin-testing-library`](https://github.com/testing-library/eslint-plugin-testing-library)
- [`eslint-plugin-playwright`](https://github.com/playwright-community/eslint-plugin-playwright)
- [`eslint-plugin-cypress`](https://github.com/cypress-io/eslint-plugin-cypress)
- [`eslint-plugin-storybook`](https://github.com/storybookjs/eslint-plugin-storybook)
- [`@tanstack/eslint-plugin-query`](https://github.com/TanStack/query/tree/main/packages/eslint-plugin-query)
- [`eslint-plugin-promise`](https://github.com/eslint-community/eslint-plugin-promise)
- [`eslint-plugin-regexp`](https://github.com/ota-meshi/eslint-plugin-regexp)
- [`eslint-plugin-security@4.0.0`](https://github.com/eslint-community/eslint-plugin-security)
- [`eslint-plugin-jsdoc`](https://github.com/gajus/eslint-plugin-jsdoc)
- [`eslint-plugin-tsdoc`](https://github.com/microsoft/tsdoc)
- [`eslint-plugin-functional`](https://github.com/eslint-functional/eslint-plugin-functional)
- [`eslint-plugin-boundaries`](https://github.com/javierbrea/eslint-plugin-boundaries)

### Claim ownership

To the maintainers of every plugin listed above: the rule semantics under `react/*`, `jest/*`, `playwright/*`, `tanstack-query/*`, `promise/*`, and the other family namespaces inside `@ttsc/lint` are a Go re-implementation of your work for the TypeScript-Go Checker. The intent is convenience, projects on `ttsc` get your rules without standing up a separate ESLint process, not ownership.

If you would prefer to publish a first-party `@ttsc/lint` plugin for your family yourself, you are welcome to take the Go sources under [`packages/lint/linthost/rules_*.go`](https://github.com/samchon/ttsc/tree/master/packages/lint/linthost) and the fixtures under [`packages/lint/test/testdata/corpus/`](https://github.com/samchon/ttsc/tree/master/packages/lint/test/testdata/corpus) and ship them as your own contributor plugin. Open an issue at [samchon/ttsc](https://github.com/samchon/ttsc/issues) when the upstream package is ready, and I will retire the in-tree port and add a redirect line under [Rules](#rules) pointing at your package. Same offer for partial coverage. Name a subset and I will remove just those rules.

The contributor-plugin walkthrough is the [`@ttsc/lint` development guide](https://ttsc.dev/docs/development/walkthroughs/lint).
