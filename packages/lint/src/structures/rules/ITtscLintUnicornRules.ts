import type {
  TtscLintRuleOptionsSetting,
  TtscLintRuleSetting,
} from "../TtscLintRuleSetting";
import type {
  ITtscLintUnicornBetterRegexRuleOptions,
  ITtscLintUnicornCatchErrorNameRuleOptions,
  ITtscLintUnicornConsistentFunctionScopingRuleOptions,
  ITtscLintUnicornExplicitLengthCheckRuleOptions,
  ITtscLintUnicornFilenameCaseRuleOptions,
  ITtscLintUnicornImportStyleRuleOptions,
  ITtscLintUnicornIsolatedFunctionsRuleOptions,
  ITtscLintUnicornNoArrayReduceRuleOptions,
  ITtscLintUnicornNoInstanceofBuiltinsRuleOptions,
  ITtscLintUnicornNoNullRuleOptions,
  ITtscLintUnicornNoTypeofUndefinedRuleOptions,
  ITtscLintUnicornNoUnnecessaryPolyfillsRuleOptions,
  ITtscLintUnicornNumericSeparatorsStyleRuleOptions,
  ITtscLintUnicornPreferExportFromRuleOptions,
  ITtscLintUnicornPreferNumberPropertiesRuleOptions,
  ITtscLintUnicornPreventAbbreviationsRuleOptions,
  ITtscLintUnicornStringContentRuleOptions,
  ITtscLintUnicornTemplateIndentRuleOptions,
  ITtscLintUnicornTextEncodingIdentifierCaseRuleOptions,
} from "./ITtscLintUnicornRuleOptions";

/**
 * Modernization and style rules from `eslint-plugin-unicorn`.
 *
 * Span array iteration, string and regex idioms, Node.js APIs, error handling,
 * module syntax, DOM APIs, and code shape. Rewrite legacy patterns into modern
 * counterparts, forbid known anti-patterns, and pin a consistent style for
 * things ESLint core and `typescript/*` leave underspecified.
 *
 * Most rules are native AST policies over recognized syntax and names.
 * Binding-aware rules use the TypeScript checker where their native matcher
 * requires lexical identity. References identify the upstream policy; they do
 * not promise complete upstream option support or runtime equivalence of every
 * suggested modernization.
 *
 * @reference https://github.com/sindresorhus/eslint-plugin-unicorn
 *
 * @evidence contracts/common.md#principled-implementation Explicit optional unicorn identifiers preserve severity-only settings and the dedicated options interfaces, keeping distinct policy values tied to their rule names.
 * @evidence contracts/common.md#clear-and-simple-design The modernization family shares severity tuple construction while separate option schemas own filename, import, source-pattern and target-environment policies.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Public and retained legacy identifiers are documented configuration keys; the map contains no generic built-in options fallback or fixture-specific setting.
 * @evidence contracts/common.md#meaningful-documentation Native comments identify modernization intent, default-free string patterns and retained legacy naming; family context, paragraphs and member spacing follow documentation guidance.
 */
export interface ITtscLintUnicornRules {
  /**
   * Rewrite regex literals into shorter, consistent, and safer form
   * (character-class shorthands, redundant ranges).
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/better-regex.md
   */
  "unicorn/better-regex"?: TtscLintRuleOptionsSetting<ITtscLintUnicornBetterRegexRuleOptions>;

  /**
   * Enforce one parameter name (`error`) in `catch` clauses and in the handlers
   * of `promise.catch(handler)` and `promise.then(done, handler)`. A name that
   * ends in `error` or `Error` passes, and so does an unused `_`. The fix
   * renames the parameter with its uses.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/catch-error-name.md
   */
  "unicorn/catch-error-name"?: TtscLintRuleOptionsSetting<ITtscLintUnicornCatchErrorNameRuleOptions>;

  /**
   * Prefer `assert.ok(value)` over the bare call `assert(value)` of the
   * function that `node:assert` exports. The fix adds `.ok`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/consistent-assert.md
   */
  "unicorn/consistent-assert"?: TtscLintRuleSetting;

  /**
   * Prefer passing a `Date` directly to the `Date` constructor when cloning,
   * not `date.getTime()`. An optional `date?.getTime()` is ignored, since a
   * `null` handed over directly gives another date.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/consistent-date-clone.md
   */
  "unicorn/consistent-date-clone"?: TtscLintRuleSetting;

  /**
   * Once a property is destructured from an object, require subsequent reads to
   * use the destructured binding. A property that is written, called or deleted
   * through the object is ignored.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/consistent-destructuring.md
   */
  "unicorn/consistent-destructuring"?: TtscLintRuleSetting;

  /**
   * Report a ternary spread inside an array literal when one branch is an array
   * literal and the other is visibly no array, such as a string, a number or an
   * object literal. A name or a call is ignored, since it may be an array.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/consistent-empty-array-spread.md
   */
  "unicorn/consistent-empty-array-spread"?: TtscLintRuleSetting;

  /**
   * Compare a `const` bound to `indexOf` / `lastIndexOf` / `findIndex` /
   * `findLastIndex` against the `-1` sentinel (`=== -1` / `!== -1`) rather than
   * against zero (`< 0`, `>= 0`, `> -1`).
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/consistent-existence-index-check.md
   */
  "unicorn/consistent-existence-index-check"?: TtscLintRuleSetting;

  /**
   * Report a function that captures nothing from the scope around it and can
   * move out of it.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/consistent-function-scoping.md
   */
  "unicorn/consistent-function-scoping"?: TtscLintRuleOptionsSetting<ITtscLintUnicornConsistentFunctionScopingRuleOptions>;

  /**
   * Enforce the `\${` spelling over `$\{` when escaping `${` in template
   * literals.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/consistent-template-literal-escape.md
   */
  "unicorn/consistent-template-literal-escape"?: TtscLintRuleSetting;

  /**
   * Report explicit constructor bodies in source-named built-in Error
   * subclasses when no own `super(...)` call exists. Message arguments, name
   * assignments and stack initialization are not validated.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/custom-error-definition.md
   */
  "unicorn/custom-error-definition"?: TtscLintRuleSetting;

  /**
   * Reject whitespace inside the empty `{}` braces of a block, an object
   * literal or a class.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/empty-brace-spaces.md
   */
  "unicorn/empty-brace-spaces"?: TtscLintRuleSetting;

  /**
   * Require a non-empty `message` argument when constructing a built-in
   * `Error`. A message that is an array, an object or a constant other than a
   * text is reported too.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/error-message.md
   */
  "unicorn/error-message"?: TtscLintRuleSetting;

  /**
   * Require uppercase values in the escape sequences of strings, templates and
   * regular expressions (`\xA9` over `\xa9`, `\u00B5` over `\u00b5`). A regular
   * expression also has control letters (`\cJ` over `\cj`).
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/escape-case.md
   */
  "unicorn/escape-case"?: TtscLintRuleSetting;

  /**
   * Report a comment with a `TODO`/`FIXME`/`XXX` marker that no `[` follows
   * before the next marker. Dates and package-version expressions are not
   * parsed.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/expiring-todo-comments.md
   */
  "unicorn/expiring-todo-comments"?: TtscLintRuleSetting;

  /**
   * Require `xs.length === 0` and `xs.length > 0` where code asks whether a
   * `.length` or `.size` is zero. A bare number as a condition, a `!` or
   * `Boolean()` around it, and comparisons in another spelling are rewritten.
   *
   * The number in `text.length || 80` is ignored, and so are `this.length` and
   * a member of an optional chain.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/explicit-length-check.md
   */
  "unicorn/explicit-length-check"?: TtscLintRuleOptionsSetting<ITtscLintUnicornExplicitLengthCheckRuleOptions>;

  /**
   * Enforce a single case style (kebab / camel / snake / pascal) for source
   * filenames and directory names.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/filename-case.md
   */
  "unicorn/filename-case"?: TtscLintRuleOptionsSetting<ITtscLintUnicornFilenameCaseRuleOptions>;

  /**
   * Restrict each module's allowed import styles (named only, default only,
   * namespace only).
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/import-style.md
   */
  "unicorn/import-style"?: TtscLintRuleOptionsSetting<ITtscLintUnicornImportStyleRuleOptions>;

  /**
   * Reject references to outer-scope variables (and `this` / `super`) inside
   * functions that run outside their defining context (e.g., the body of a web
   * worker or a `page.evaluate` payload).
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/isolated-functions.md
   */
  "unicorn/isolated-functions"?: TtscLintRuleOptionsSetting<ITtscLintUnicornIsolatedFunctionsRuleOptions>;

  /**
   * Require `new` when calling builtin constructors like `Error`, `Map`, `Set`,
   * `Date` — and forbid `new` on primitive wrappers like `String`, `Number`,
   * `Boolean`.
   *
   * Members of `Intl`, `Temporal` and `WebAssembly` count, and so does a
   * built-in read from `globalThis`. `Object(x) === x`, which asks whether `x`
   * is an object, is ignored.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/new-for-builtins.md
   */
  "unicorn/new-for-builtins"?: TtscLintRuleSetting;

  /**
   * Require every `eslint-disable*` or `lint-disable*` directive to name the
   * rules it disables. A directive without names does not suppress this rule.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-abusive-eslint-disable.md
   */
  "unicorn/no-abusive-eslint-disable"?: TtscLintRuleSetting;

  /**
   * Reject recursive reads on `this.<prop>` inside the getter / setter for
   * `<prop>`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-accessor-recursion.md
   */
  "unicorn/no-accessor-recursion"?: TtscLintRuleSetting;

  /**
   * Require a name on every default-exported function or class, also when it is
   * assigned to `module.exports` or `exports`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-anonymous-default-export.md
   */
  "unicorn/no-anonymous-default-export"?: TtscLintRuleSetting;

  /**
   * Reject passing a function reference directly as the callback to `map` /
   * `filter` / `forEach` / `reduce` / etc., which silently leaks extra
   * index/array arguments to the callee.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-array-callback-reference.md
   */
  "unicorn/no-array-callback-reference"?: TtscLintRuleSetting;

  /**
   * Prefer `for...of` over `Array.prototype.forEach`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-array-for-each.md
   */
  "unicorn/no-array-for-each"?: TtscLintRuleSetting;

  /**
   * Reject the second `thisArg` argument to array methods and the third one to
   * `Array.from` / `Array.fromAsync`; use an explicit closure instead.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-array-method-this-argument.md
   */
  "unicorn/no-array-method-this-argument"?: TtscLintRuleSetting;

  /**
   * Reject `Array#reduce` / `Array#reduceRight` in favor of explicit loops or
   * other helpers. A callback that only returns one operation, such as `(a, b)
   * => a + b`, is accepted by default.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-array-reduce.md
   */
  "unicorn/no-array-reduce"?: TtscLintRuleOptionsSetting<ITtscLintUnicornNoArrayReduceRuleOptions>;

  /**
   * Prefer `Array#toReversed` over the mutating `Array#reverse` where the
   * result is used. A statement `xs.reverse();` is not reported.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-array-reverse.md
   */
  "unicorn/no-array-reverse"?: TtscLintRuleSetting;

  /**
   * Prefer `Array#toSorted` over the mutating `Array#sort` where the result is
   * used. A statement `xs.sort();` is not reported. Neither is a call whose
   * argument is no comparator, as in `query.sort({ age: 1 })`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-array-sort.md
   */
  "unicorn/no-array-sort"?: TtscLintRuleSetting;

  /**
   * Reject member access on an awaited expression, `(await x).y` and `(await
   * x)[0]`; assign the awaited value to a variable first.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-await-expression-member.md
   */
  "unicorn/no-await-expression-member"?: TtscLintRuleSetting;

  /**
   * Reject `await` inside arrays passed to `Promise.all` / `Promise.allSettled`
   * / `Promise.race` / `Promise.any` — the awaits serialize the calls.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-await-in-promise-methods.md
   */
  "unicorn/no-await-in-promise-methods"?: TtscLintRuleSetting;

  /**
   * Reject a leading or trailing space in arguments to `console.log` and
   * friends where it meets the one that `console` inserts. A space written as
   * an escape is ignored. Unlike upstream, `console.trace` is checked too.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-console-spaces.md
   */
  "unicorn/no-console-spaces"?: TtscLintRuleSetting;

  /**
   * Reject assignments to `document.cookie`; use the Cookie Store API or a
   * wrapper. Reading it is accepted.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-document-cookie.md
   */
  "unicorn/no-document-cookie"?: TtscLintRuleSetting;

  /**
   * Reject source files with nothing but comments, directives such as `"use
   * strict"`, empty statements and empty blocks. A triple-slash directive is
   * content.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-empty-file.md
   */
  "unicorn/no-empty-file"?: TtscLintRuleSetting;

  /**
   * Prefer `for...of` over index-based `for` loops over arrays, also where the
   * loop keeps the length, as in `let i = 0, n = xs.length`. A loop without a
   * block as body, one that uses the array for more than reading the current
   * element, and one that assigns the index or the kept length are accepted.
   *
   * So is a loop over a name that stands for a string or an object literal,
   * which is no array. Upstream reports such an object when it holds a value
   * that is not constant.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-for-loop.md
   */
  "unicorn/no-for-loop"?: TtscLintRuleSetting;

  /**
   * Prefer Unicode escape (`\u00A9`) over hexadecimal escape (`\xA9`) in
   * strings, templates and regular expressions.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-hex-escape.md
   */
  "unicorn/no-hex-escape"?: TtscLintRuleSetting;

  /**
   * Reject changing a variable directly after its assignment (`const a = [1];
   * a.push(2);`); write the change into the assigned value.
   *
   * Covers array and object literals and new Set, WeakSet, Map and WeakMap. A
   * change that reads the variable itself is retained.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-immediate-mutation.md
   */
  "unicorn/no-immediate-mutation"?: TtscLintRuleSetting;

  /**
   * Reject `instanceof` with a constructor whose instances it cannot tell
   * reliably: an array of another realm is no instance of `Array`, and no
   * primitive is an instance of its wrapper. `Array`, `Function` and the
   * wrappers are reported by default; the options select more constructors.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-instanceof-builtins.md
   */
  "unicorn/no-instanceof-builtins"?: TtscLintRuleOptionsSetting<ITtscLintUnicornNoInstanceofBuiltinsRuleOptions>;

  /**
   * Reject GET / HEAD `fetch()` calls and `new Request()` that also set a
   * request `body`, which throws at runtime. No method means GET.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-invalid-fetch-options.md
   */
  "unicorn/no-invalid-fetch-options"?: TtscLintRuleSetting;

  /**
   * Reject `removeEventListener` calls whose handler argument is a fresh
   * function, a literal or `f.bind(...)`, and therefore matches no registered
   * listener.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-invalid-remove-event-listener.md
   */
  "unicorn/no-invalid-remove-event-listener"?: TtscLintRuleSetting;

  /**
   * Reject identifiers that start with a reserved word (`newFoo`, `classBar`)
   * where they are declared.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-keyword-prefix.md
   */
  "unicorn/no-keyword-prefix"?: TtscLintRuleSetting;

  /**
   * Reject `if` as the only statement inside an `if` without `else`; join the
   * conditions with `&&`. The core `no-lonely-if` covers `else` blocks.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-lonely-if.md
   */
  "unicorn/no-lonely-if"?: TtscLintRuleSetting;

  /**
   * Reject magic-number depth arguments to `Array#flat`; require `Infinity`, a
   * named constant or a comment inside the parentheses.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-magic-array-flat-depth.md
   */
  "unicorn/no-magic-array-flat-depth"?: TtscLintRuleSetting;

  /**
   * Reject the import specifier `default as name` and the export specifier
   * `name as default`; prefer a default import and `export default`. Re-exports
   * from another module and type-only exports are accepted.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-named-default.md
   */
  "unicorn/no-named-default"?: TtscLintRuleSetting;

  /**
   * Reject negated conditions in `if`/`else` and ternaries when the positive
   * form is shorter.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-negated-condition.md
   */
  "unicorn/no-negated-condition"?: TtscLintRuleSetting;

  /**
   * Reject `!a === b`; require `a !== b` or `!(a === b)`. `!!a === b` and `(!a)
   * === b` are accepted.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-negation-in-equality-check.md
   */
  "unicorn/no-negation-in-equality-check"?: TtscLintRuleSetting;

  /**
   * Reject ternaries nested inside other ternaries. One nested level in
   * parentheses is accepted.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-nested-ternary.md
   */
  "unicorn/no-nested-ternary"?: TtscLintRuleSetting;

  /**
   * Reject the `new Array(...)` constructor; use array literals or `Array.from`
   * / `Array.of`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-new-array.md
   */
  "unicorn/no-new-array"?: TtscLintRuleSetting;

  /**
   * Reject the deprecated `new Buffer()` constructor; use `Buffer.from` or
   * `Buffer.alloc`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-new-buffer.md
   */
  "unicorn/no-new-buffer"?: TtscLintRuleSetting;

  /**
   * Reject the `null` literal in favor of `undefined`. Strict comparisons,
   * `Object.create(null)`, `useRef(null)` and `insertBefore(node, null)` are
   * accepted by default.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-null.md
   */
  "unicorn/no-null"?: TtscLintRuleOptionsSetting<ITtscLintUnicornNoNullRuleOptions>;

  /**
   * Reject inline object literals as default values for function parameters.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-object-as-default-parameter.md
   */
  "unicorn/no-object-as-default-parameter"?: TtscLintRuleSetting;

  /**
   * Reject `process.exit()`; throw or return a non-zero status instead. Files
   * with a hashbang, files that load `worker_threads` and handlers of
   * `process.on` / `process.once` are accepted. Unlike upstream, a name
   * imported from the `process` module is read as `process`, because it is that
   * object.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-process-exit.md
   */
  "unicorn/no-process-exit"?: TtscLintRuleSetting;

  /**
   * Reject `Promise.all` / `Promise.race` / `Promise.any` called with a
   * single-element array; the wrapper is redundant. `Promise.allSettled` never
   * rejects and is accepted.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-single-promise-in-promise-methods.md
   */
  "unicorn/no-single-promise-in-promise-methods"?: TtscLintRuleSetting;

  /**
   * Reject classes whose every member is `static`; use a plain module-level
   * namespace instead.
   *
   * A class with a base, a decorator, or a `private`, `protected`, `readonly`,
   * `declare` or `#name` member is accepted, because no object literal has
   * these.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-static-only-class.md
   */
  "unicorn/no-static-only-class"?: TtscLintRuleSetting;

  /**
   * Reject defining a property named `then` on objects, modules, or classes —
   * `await` and Promise resolution accidentally invoke it. An assignment,
   * `Object.defineProperty` and `Object.fromEntries` define it too, and a
   * computed key counts when it is a name for the text `"then"`.
   *
   * Unlike upstream, an exported `enum then` and `export * as then` count,
   * because `await import()` resolves a namespace that has the name from them.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-thenable.md
   */
  "unicorn/no-thenable"?: TtscLintRuleSetting;

  /**
   * Reject `const self = this` and similar aliases; capture via arrow functions
   * instead.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-this-assignment.md
   */
  "unicorn/no-this-assignment"?: TtscLintRuleSetting;

  /**
   * Reject `typeof x === "undefined"`; compare against `undefined` directly.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-typeof-undefined.md
   */
  "unicorn/no-typeof-undefined"?: TtscLintRuleOptionsSetting<ITtscLintUnicornNoTypeofUndefinedRuleOptions>;

  /**
   * Reject `1` as the explicit depth argument of `Array#flat`; the default is
   * already `1`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-unnecessary-array-flat-depth.md
   */
  "unicorn/no-unnecessary-array-flat-depth"?: TtscLintRuleSetting;

  /**
   * Reject `.length` / `Infinity` as the deleteCount argument to `splice` /
   * `toSpliced`; omit it to delete to the end.
   *
   * Only exactly two arguments are considered, and a length must belong to the
   * same structural receiver. Calls with insertion arguments are retained.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-unnecessary-array-splice-count.md
   */
  "unicorn/no-unnecessary-array-splice-count"?: TtscLintRuleSetting;

  /**
   * Reject `await` on an expression that cannot be a promise: a literal, a
   * function, a class, JSX, the result of an operator or of another `await`.
   *
   * Object literals with `then`, spreads, computed keys or a prototype setter
   * are excluded. Removing `await` can still change scheduling.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-unnecessary-await.md
   */
  "unicorn/no-unnecessary-await"?: TtscLintRuleSetting;

  /**
   * Reject polyfill imports for APIs already available in the project's
   * targeted Node / browser baseline.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-unnecessary-polyfills.md
   */
  "unicorn/no-unnecessary-polyfills"?: TtscLintRuleOptionsSetting<ITtscLintUnicornNoUnnecessaryPolyfillsRuleOptions>;

  /**
   * Reject `.length` / `Infinity` as the end argument to `slice`; omit it to
   * slice to the end.
   *
   * The length must belong to the same structural receiver; another receiver's
   * bound and effectful repeated receiver calls are retained.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-unnecessary-slice-end.md
   */
  "unicorn/no-unnecessary-slice-end"?: TtscLintRuleSetting;

  /**
   * Reject destructuring patterns with long hole runs (`[,,,,a]`); use a named
   * index instead.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-unreadable-array-destructuring.md
   */
  "unicorn/no-unreadable-array-destructuring"?: TtscLintRuleSetting;

  /**
   * Reject an immediately called arrow whose body is an expression in
   * parentheses, such as `(a => (a ? b : c))(d)`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-unreadable-iife.md
   */
  "unicorn/no-unreadable-iife"?: TtscLintRuleSetting;

  /**
   * Reject object properties that are never read after definition.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-unused-properties.md
   */
  "unicorn/no-unused-properties"?: TtscLintRuleSetting;

  /**
   * Reject `null`, `undefined`, `[]` and `""` as the argument of the global
   * Set/Map/WeakSet/WeakMap constructors, also as the fallback in `x ?? []`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-useless-collection-argument.md
   */
  "unicorn/no-useless-collection-argument"?: TtscLintRuleSetting;

  /**
   * Reject `Error.captureStackTrace(this, MyError)` in the constructor of a
   * class that extends a built-in error, which captures the stack already. The
   * second argument must be the class itself, `new.target` or
   * `this.constructor`; a call without it, or with another function, keeps
   * other frames and is accepted.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-useless-error-capture-stack-trace.md
   */
  "unicorn/no-useless-error-capture-stack-trace"?: TtscLintRuleSetting;

  /**
   * Reject `...(x ?? {})` and similar fallbacks in object spread, where `null`
   * / `undefined` contributes no properties. Array and argument spread require
   * iterables and retain their fallbacks.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-useless-fallback-in-spread.md
   */
  "unicorn/no-useless-fallback-in-spread"?: TtscLintRuleSetting;

  /**
   * Reject `iterator.toArray()` where the iterator works directly: in
   * `for...of`, a spread, `yield*`, a call that takes an iterable, and before a
   * method that iterators have as well.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-useless-iterator-to-array.md
   */
  "unicorn/no-useless-iterator-to-array"?: TtscLintRuleSetting;

  /**
   * Reject `arr.length` checks that the iteration method itself already
   * handles.
   *
   * Reports `a.length > 0 && a.some(f)` and `a.length === 0 || a.every(f)`, in
   * either order. A check before `a.forEach(f)` is reported only where nothing
   * reads more than its truth, because the call returns undefined.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-useless-length-check.md
   */
  "unicorn/no-useless-length-check"?: TtscLintRuleSetting;

  /**
   * Report `Promise.resolve` / `Promise.reject` calls that an async function
   * returns or an async generator yields, also as the body of an arrow. A
   * callback written in `then`, `catch` or `finally` counts like an async
   * function. The suggestion does not certify scheduling, overridden Promise
   * methods or rejection-reason equivalence.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-useless-promise-resolve-reject.md
   */
  "unicorn/no-useless-promise-resolve-reject"?: TtscLintRuleSetting;

  /**
   * Reject spreading a literal into a literal or into arguments (`[a, ...[b]]`,
   * `{...{ a: 1 }}`), an iterable into an array that is only iterated (`new
   * Set([...a])`), and an array that a call just created (`[...a.toSorted()]`).
   * A plain copy such as `[...a]` is accepted, and no edit is offered.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-useless-spread.md
   */
  "unicorn/no-useless-spread"?: TtscLintRuleSetting;

  /**
   * Reject every empty `case` clause in the run directly above `default`, whose
   * body executes for them.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-useless-switch-case.md
   */
  "unicorn/no-useless-switch-case"?: TtscLintRuleSetting;

  /**
   * Report explicit `return undefined` and `return void 0` statements in
   * functions without a return type. Default initializers and call arguments
   * are not checked by this rule.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-useless-undefined.md
   */
  "unicorn/no-useless-undefined"?: TtscLintRuleSetting;

  /**
   * Reject `1.0` / `1.` / `1.50` in favor of `1`, `1`, and `1.5`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-zero-fractions.md
   */
  "unicorn/no-zero-fractions"?: TtscLintRuleSetting;

  /**
   * Enforce one consistent case for a numeric literal's radix prefix, hex
   * digits, and exponent (`0xFF` over `0xff`, `1e10` over `1E10`).
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/number-literal-case.md
   */
  "unicorn/number-literal-case"?: TtscLintRuleSetting;

  /**
   * Enforce `_` between groups of digits: three for a decimal number from five
   * digits on, four for a binary and an octal one, two for a hexadecimal one. A
   * literal without `_` is reported too, unless an option leaves it alone.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/numeric-separators-style.md
   */
  "unicorn/numeric-separators-style"?: TtscLintRuleOptionsSetting<ITtscLintUnicornNumericSeparatorsStyleRuleOptions>;

  /**
   * Prefer `addEventListener` / `removeEventListener` over assigning to `on*`
   * properties.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-add-event-listener.md
   */
  "unicorn/prefer-add-event-listener"?: TtscLintRuleSetting;

  /**
   * Prefer `Array#find` over a `filter(...)` of which one element is read. It
   * reports `[0]`, `at(0)` and `shift()`, `at(-1)` and `pop()` in favor of
   * `findLast`, the destructuring `[x] = list.filter(f)`, and a variable whose
   * every use reads the first element. A `filter` of a library such as lodash,
   * or with an argument that is no callback, is ignored.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-array-find.md
   */
  "unicorn/prefer-array-find"?: TtscLintRuleSetting;

  /**
   * Prefer `Array#flat` over legacy flattening idioms (`[].concat(...arrs)`,
   * `reduce` with `concat`).
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-array-flat.md
   */
  "unicorn/prefer-array-flat"?: TtscLintRuleSetting;

  /**
   * Prefer `Array#flatMap` over `map(...).flat()`. `React.Children.map(...)` is
   * ignored, since `Children` has no `flatMap`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-array-flat-map.md
   */
  "unicorn/prefer-array-flat-map"?: TtscLintRuleSetting;

  /**
   * Prefer `indexOf` / `lastIndexOf` over `findIndex` / `findLastIndex` when
   * matching by `===`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-array-index-of.md
   */
  "unicorn/prefer-array-index-of"?: TtscLintRuleSetting;

  /**
   * Prefer `Array#some` over `filter(...).length > 0` or a nonzero-length
   * comparison, over a `find(...)` or `findLast(...)` that is only tested or
   * compared with `undefined`, and over a comparison of `findIndex(...)` or
   * `findLastIndex(...)` with `-1` or `0` that only asks for the presence. The
   * always-true `length >= 0` is excluded. So is a method of a library such as
   * lodash, or with an argument that is no callback.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-array-some.md
   */
  "unicorn/prefer-array-some"?: TtscLintRuleSetting;

  /**
   * Prefer `Array#at` / `String#at` over index arithmetic from the end, as in
   * `list[list.length - 1]` and `text.charAt(text.length - 1)`, over one
   * element of a slice from the end, as in `list.slice(-1)[0]`, and over
   * `_.last(list)`. A write and the lists without such a method, `arguments`,
   * `children` and `childNodes`, are ignored.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-at.md
   */
  "unicorn/prefer-at"?: TtscLintRuleSetting;

  /**
   * Prefer `1n` over `BigInt(1)` and `BigInt("1")`.
   *
   * Numeric operands must be safe integers. Decimal integer strings can carry
   * arbitrary precision; the author must normalize their literal spelling.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-bigint-literals.md
   */
  "unicorn/prefer-bigint-literals"?: TtscLintRuleSetting;

  /**
   * Prefer `Blob#arrayBuffer()` / `Blob#text()` over
   * `FileReader#readAsArrayBuffer` / `readAsText`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-blob-reading-methods.md
   */
  "unicorn/prefer-blob-reading-methods"?: TtscLintRuleSetting;

  /**
   * Prefer class field declarations over the assignments of a literal to
   * `this.field` with which a constructor starts. The first other statement,
   * `super()` included, ends the check.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-class-fields.md
   */
  "unicorn/prefer-class-fields"?: TtscLintRuleSetting;

  /**
   * Prefer `Element#classList.toggle(name, condition)` over manual `add` /
   * `remove` branches of an `if` or a conditional expression. Both have to read
   * the same element and class without a call. The choice of the method,
   * `classList[on ? "add" : "remove"](name)`, is reported too.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-classlist-toggle.md
   */
  "unicorn/prefer-classlist-toggle"?: TtscLintRuleSetting;

  /**
   * Prefer `String#codePointAt` / `String.fromCodePoint` over `charCodeAt` /
   * `fromCharCode`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-code-point.md
   */
  "unicorn/prefer-code-point"?: TtscLintRuleSetting;

  /**
   * Prefer `Date.now()` over `new Date().getTime()` / `+new Date()` and over
   * every other conversion of a `new Date()` to a number: `valueOf()`,
   * `Number()`, `BigInt()`, unary `-` and the operators `-`, `*`, `/`, `%` and
   * `**`.
   *
   * Only zero-argument Date construction is considered. Explicit arguments
   * select another instant and are retained.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-date-now.md
   */
  "unicorn/prefer-date-now"?: TtscLintRuleSetting;

  /**
   * Prefer default parameter syntax over an `x = x ?? literal` that starts a
   * function body, where `x` is the last parameter. The assignment also handles
   * null, while a parameter default handles only undefined. No edit is
   * supplied.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-default-parameters.md
   */
  "unicorn/prefer-default-parameters"?: TtscLintRuleSetting;

  /**
   * Prefer `Node#append` over `Node#appendChild`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-dom-node-append.md
   */
  "unicorn/prefer-dom-node-append"?: TtscLintRuleSetting;

  /**
   * Prefer `Element#dataset` over `getAttribute`, `setAttribute`,
   * `removeAttribute` and `hasAttribute` for `data-*` attributes. An awaited
   * `getAttribute`, which belongs to a browser driver, is ignored.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-dom-node-dataset.md
   */
  "unicorn/prefer-dom-node-dataset"?: TtscLintRuleSetting;

  /**
   * Prefer `ChildNode#remove` over `parent.removeChild(child)`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-dom-node-remove.md
   */
  "unicorn/prefer-dom-node-remove"?: TtscLintRuleSetting;

  /**
   * Prefer `Node#textContent` over `HTMLElement#innerText`, also in a
   * destructuring such as `const { innerText } = element`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-dom-node-text-content.md
   */
  "unicorn/prefer-dom-node-text-content"?: TtscLintRuleSetting;

  /**
   * Report `new EventEmitter(...)` and `class A extends EventEmitter` by the
   * bare name, and suggest considering EventTarget. The `EventEmitter` of
   * another library is ignored. The check does not determine deployment targets
   * or prove that the two event APIs are interchangeable.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-event-target.md
   */
  "unicorn/prefer-event-target"?: TtscLintRuleSetting;

  /**
   * Prefer `export { a } from "b"` over importing a name and exporting it
   * again, by `export { a }`, `export default a` or `export const c = a`. The
   * fix moves the name, and takes the import away with its last use.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-export-from.md
   */
  "unicorn/prefer-export-from"?: TtscLintRuleOptionsSetting<ITtscLintUnicornPreferExportFromRuleOptions>;

  /**
   * Prefer `globalThis` over `window`, `self`, and `global`.
   *
   * A use that depends on the runtime is accepted: `typeof window`, a computed
   * member, and what only a window or only a worker has, as
   * `window.innerWidth`, `window.addEventListener("resize", f)` or
   * `self.postMessage(a)`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-global-this.md
   */
  "unicorn/prefer-global-this"?: TtscLintRuleSetting;

  /**
   * Prefer `import.meta.dirname` / `import.meta.filename` over
   * `fileURLToPath(import.meta.url)`, `fileURLToPath(new URL(".",
   * import.meta.url))` and `path.dirname(...)` of the file name of the module.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-import-meta-properties.md
   */
  "unicorn/prefer-import-meta-properties"?: TtscLintRuleSetting;

  /**
   * Prefer `String#includes` / `Array#includes` over comparisons of
   * `indexOf(...)` or `lastIndexOf(...)` with `-1` or `0`, and over `some(x =>
   * x === value)`. `_.indexOf(list, x)` is ignored.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-includes.md
   */
  "unicorn/prefer-includes"?: TtscLintRuleSetting;

  /**
   * Prefer reading a file without the encoding UTF-8 when its text is only
   * handed to `JSON.parse`, which decodes a `Buffer` itself. The types of
   * TypeScript let `JSON.parse` take a string only, so the rewrite is a
   * suggestion.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-json-parse-buffer.md
   */
  "unicorn/prefer-json-parse-buffer"?: TtscLintRuleSetting;

  /**
   * Prefer `KeyboardEvent#key` over the deprecated `KeyboardEvent#keyCode` /
   * `charCode` / `which`. A method such as `shell.which("node")` is ignored.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-keyboard-event-key.md
   */
  "unicorn/prefer-keyboard-event-key"?: TtscLintRuleSetting;

  /**
   * Suggest logical operators for `a ? a : b` and `!a ? b : a` shapes. This
   * textual baseline does not prove stable reads: a logical operator evaluates
   * a once, while the ternary can evaluate it twice. Authors choose truthiness
   * or nullish behavior; no edit is supplied.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-logical-operator-over-ternary.md
   */
  "unicorn/prefer-logical-operator-over-ternary"?: TtscLintRuleSetting;

  /**
   * Prefer `Math.min` / `Math.max` over ternaries computing the same value. A
   * BigInt literal is ignored, since the functions throw for it.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-math-min-max.md
   */
  "unicorn/prefer-math-min-max"?: TtscLintRuleSetting;

  /**
   * Prefer `Math.trunc` over `~~x`, `x | 0`, `x ^ 0`, `x >> 0`, `x << 0` and
   * their assignments for integer truncation.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-math-trunc.md
   */
  "unicorn/prefer-math-trunc"?: TtscLintRuleSetting;

  /**
   * Prefer `before` / `after` / `replaceWith` over `insertBefore` /
   * `replaceChild` / `insertAdjacentText` / `insertAdjacentElement`.
   * `insertBefore(node, null)` appends and is ignored.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-modern-dom-apis.md
   */
  "unicorn/prefer-modern-dom-apis"?: TtscLintRuleSetting;

  /**
   * Prefer `Math.log10` / `Math.log2` over a scaled `Math.log(x)`, `Math.hypot`
   * over `Math.sqrt(a ** 2 + b ** 2)` and `Math.abs` over `Math.sqrt(a ** 2)`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-modern-math-apis.md
   */
  "unicorn/prefer-modern-math-apis"?: TtscLintRuleSetting;

  /**
   * Prefer ES modules (`import` / `export`) over CommonJS (`require` /
   * `module.exports` / `__dirname` / `__filename`). A name that the file
   * declares is ignored, and so are `.cjs` and `.cts` files.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-module.md
   */
  "unicorn/prefer-module"?: TtscLintRuleSetting;

  /**
   * Prefer the bare `String` / `Number` / `Boolean` / `BigInt` functions over
   * `x => String(x)` and every other function that only wraps one. A callback
   * `x => x` of `filter`, `find`, `some` and the other testing methods is
   * reported in favor of `Boolean`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-native-coercion-functions.md
   */
  "unicorn/prefer-native-coercion-functions"?: TtscLintRuleSetting;

  /**
   * Prefer negative-index lookups (`arr.at(-1)`, `arr.slice(-2)`) over
   * `arr.length - 1` / `arr.length - 2` arithmetic.
   *
   * The length must belong to the same structural receiver. The indexes are
   * both arguments of slice/subarray and the first one of splice/toSpliced/at.
   * A borrowed method, as in `Array.prototype.slice.call(arr, arr.length - 1)`,
   * is reported too. For offsets larger than length, authors must check their
   * intended bounds because the two spellings can select different positions.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-negative-index.md
   */
  "unicorn/prefer-negative-index"?: TtscLintRuleSetting;

  /**
   * Prefer `node:fs` / `node:path` / etc. over the bare Node builtin specifier
   * in imports, exports, `import(...)` as a call or a type, `require(...)` and
   * `process.getBuiltinModule(...)`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-node-protocol.md
   */
  "unicorn/prefer-node-protocol"?: TtscLintRuleSetting;

  /**
   * Prefer `Number.isNaN` / `Number.parseInt` / `Number.NaN` over their global
   * counterparts.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-number-properties.md
   */
  "unicorn/prefer-number-properties"?: TtscLintRuleOptionsSetting<ITtscLintUnicornPreferNumberPropertiesRuleOptions>;

  /**
   * Prefer `Object.fromEntries` over a reducer that starts from `{}` and only
   * adds one property per element, by `({ ...object, [key]: value })` or
   * `Object.assign(object, { [key]: value })`, and over `_.fromPairs(pairs)`. A
   * property that reads the object, as a counter does, is ignored.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-object-from-entries.md
   */
  "unicorn/prefer-object-from-entries"?: TtscLintRuleSetting;

  /**
   * Prefer `catch { ... }` over `catch (e) { ... }` when `e`, or every name of
   * a pattern in its place, is unused.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-optional-catch-binding.md
   */
  "unicorn/prefer-optional-catch-binding"?: TtscLintRuleSetting;

  /**
   * Prefer borrowing prototype methods (`Array.prototype.slice.call`) over
   * `[].slice.call` empty-instance lookups and over the global
   * `hasOwnProperty.call`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-prototype-methods.md
   */
  "unicorn/prefer-prototype-methods"?: TtscLintRuleSetting;

  /**
   * Prefer `Document#querySelector` over `getElementById`,
   * `getElementsByClassName`, and `getElementsByTagName`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-query-selector.md
   */
  "unicorn/prefer-query-selector"?: TtscLintRuleSetting;

  /**
   * Prefer `Reflect.apply(fn, thisArg, args)` over
   * `Function.prototype.apply.call(fn, thisArg, args)` and over
   * `fn.apply(thisArg, args)`, where `thisArg` is `null` or `this` and `args`
   * an array literal or `arguments`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-reflect-apply.md
   */
  "unicorn/prefer-reflect-apply"?: TtscLintRuleSetting;

  /**
   * Prefer `RegExp#test` over `String#match` / `RegExp#exec` when only a
   * boolean is needed. A call with `?.` or without exactly one argument is
   * ignored.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-regexp-test.md
   */
  "unicorn/prefer-regexp-test"?: TtscLintRuleSetting;

  /**
   * Prefer `Response.json(value)` over `new Response( JSON.stringify(value), {
   * headers: {"content-type": "application/json"} })`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-response-static-json.md
   */
  "unicorn/prefer-response-static-json"?: TtscLintRuleSetting;

  /**
   * Prefer a `Set` over an array whose every use is `items.includes(x)`, when
   * there is more than one such call or one inside a function or a loop. An
   * exported array is ignored.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-set-has.md
   */
  "unicorn/prefer-set-has"?: TtscLintRuleSetting;

  /**
   * Prefer `Set#size` over `[...set].length` where the file shows that `set` is
   * a `Set`: by `new Set(...)` or by its type annotation.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-set-size.md
   */
  "unicorn/prefer-set-size"?: TtscLintRuleSetting;

  /**
   * Place identifier and strict-comparison gates before complex conditions in
   * boolean `&&` / `||` chains, preserving short-circuit evaluation safety.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-simple-condition-first.md
   */
  "unicorn/prefer-simple-condition-first"?: TtscLintRuleSetting;

  /**
   * Prefer a single `push`, `unshift`, `classList.add`, `classList.remove` or
   * `importScripts` with multiple arguments over consecutive calls. A `push` of
   * a stream is ignored. EventTarget listener methods are not variadic and are
   * excluded.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-single-call.md
   */
  "unicorn/prefer-single-call"?: TtscLintRuleSetting;

  /**
   * Prefer `[...items]` over `Array.from(items)`, `items.concat(others)`,
   * `items.slice()`, `items.toSpliced()` and `text.split("")`. The names of the
   * methods decide, so a string with `concat` or `slice` is reported too.
   *
   * An object literal in `Array.from({ length: 3 })` is ignored, since a spread
   * needs an iterable value. The type of any other argument is not read, so
   * check that it is iterable.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-spread.md
   */
  "unicorn/prefer-spread"?: TtscLintRuleSetting;

  /**
   * Prefer `String.raw` for path literals and other strings that would
   * otherwise need backslash escapes. A place that takes no tagged template,
   * such as a module name, a property name or an enum member, is ignored.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-string-raw.md
   */
  "unicorn/prefer-string-raw"?: TtscLintRuleSetting;

  /**
   * Prefer `text.replaceAll(pattern, value)` over `text.replace(pattern,
   * value)` when the pattern is a regular expression with the flag `g`. A
   * pattern that stands for one fixed text becomes a string, also in a call of
   * `replaceAll`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-string-replace-all.md
   */
  "unicorn/prefer-string-replace-all"?: TtscLintRuleSetting;

  /**
   * Prefer `String#slice` over the deprecated `substr` / `substring`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-string-slice.md
   */
  "unicorn/prefer-string-slice"?: TtscLintRuleSetting;

  /**
   * Prefer `String#startsWith` / `String#endsWith` over slice-then-compare
   * whose fixed bound equals the cooked literal's JavaScript UTF-16 length, and
   * over the test of a fixed pattern with one anchor, such as
   * `/^https:/.test(url)`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-string-starts-ends-with.md
   */
  "unicorn/prefer-string-starts-ends-with"?: TtscLintRuleSetting;

  /**
   * Prefer `String#trimStart` / `String#trimEnd` over the deprecated `trimLeft`
   * / `trimRight`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-string-trim-start-end.md
   */
  "unicorn/prefer-string-trim-start-end"?: TtscLintRuleSetting;

  /**
   * Prefer `structuredClone(x)` over `JSON.parse(JSON.stringify(x))` and
   * `_.cloneDeep(x)` for deep cloning.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-structured-clone.md
   */
  "unicorn/prefer-structured-clone"?: TtscLintRuleSetting;

  /**
   * Prefer `switch` over chains of three or more `if` / `else if` branches
   * comparing the same discriminant by `===` with a string or number literal. A
   * discriminant with a call is ignored.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-switch.md
   */
  "unicorn/prefer-switch"?: TtscLintRuleSetting;

  /**
   * Prefer a ternary over `if` / `else` whose two branches differ only in the
   * right-hand side of a common assignment or in the value of a `return`,
   * `throw`, `await` or `yield`. An `else if` chain and a branch that already
   * holds a ternary are ignored.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-ternary.md
   */
  "unicorn/prefer-ternary"?: TtscLintRuleSetting;

  /**
   * Prefer top-level `await` over `.then`, `.catch` and `.finally` chains,
   * async IIFEs and bare calls of an async function of the file in ES modules.
   * A promise that is awaited, kept in a variable, discarded by `void`, or
   * passed to `Promise.all` and its siblings is ignored.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-top-level-await.md
   */
  "unicorn/prefer-top-level-await"?: TtscLintRuleSetting;

  /**
   * Require throwing `TypeError` (not a bare `Error`) when the surrounding `if`
   * is a runtime type check: `typeof`, `instanceof`, a method such as
   * `Array.isArray` or `_.isString`, or several of them. A comparison of
   * `typeof` with `"undefined"` and `instanceof` an error class are accepted.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/prefer-type-error.md
   */
  "unicorn/prefer-type-error"?: TtscLintRuleSetting;

  /**
   * Replace discouraged words in bindings, compound names, properties, and
   * filenames according to the canonical replacement table. The legacy rule ID
   * retains the final upstream behavior from before its June 2026 rename to
   * `name-replacements`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/42abe74908e8/docs/rules/prevent-abbreviations.md
   */
  "unicorn/prevent-abbreviations"?: TtscLintRuleOptionsSetting<ITtscLintUnicornPreventAbbreviationsRuleOptions>;

  /**
   * Remove a leading ./ only when it retains path meaning. Scheme-like and
   * network-path forms remain; empty/query/fragment forms require a literal
   * directory base.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/relative-url-style.md
   */
  "unicorn/relative-url-style"?: TtscLintRuleSetting;

  /**
   * Require an explicit separator argument to `Array#join` instead of relying
   * on the default `","`, also in `Array.prototype.join.call(items)`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/require-array-join-separator.md
   */
  "unicorn/require-array-join-separator"?: TtscLintRuleSetting;

  /**
   * Require non-empty `with` / `assert` options on `import` / `export`
   * statements and `import()` calls that use them at all.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/require-module-attributes.md
   */
  "unicorn/require-module-attributes"?: TtscLintRuleSetting;

  /**
   * Reject an empty specifier list: `import {} from "x"` and `export {} from
   * "x"`. The side-effect form `import "x"` is allowed.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/require-module-specifiers.md
   */
  "unicorn/require-module-specifiers"?: TtscLintRuleSetting;

  /**
   * Require an explicit digits argument to `Number#toFixed`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/require-number-to-fixed-digits-argument.md
   */
  "unicorn/require-number-to-fixed-digits-argument"?: TtscLintRuleSetting;

  /**
   * Require an explicit `targetOrigin` argument to `window.postMessage`. A
   * spread argument and an optional call are ignored.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/require-post-message-target-origin.md
   */
  "unicorn/require-post-message-target-origin"?: TtscLintRuleSetting;

  /**
   * Rewrite configured `patterns` inside string literals and template quasis
   * (e.g., curly quotes for straight ones). No default patterns: a bare
   * severity reports nothing.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/string-content.md
   */
  "unicorn/string-content"?: TtscLintRuleOptionsSetting<ITtscLintUnicornStringContentRuleOptions>;

  /**
   * Require `{}` braces around the statements of a `case` or `default` clause,
   * and reject them in an empty one.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/switch-case-braces.md
   */
  "unicorn/switch-case-braces"?: TtscLintRuleSetting;

  /**
   * Require a terminating `break`, `continue`, `return`, or `throw` to sit
   * inside a `case` clause's sole block instead of immediately after it.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/switch-case-break-position.md
   */
  "unicorn/switch-case-break-position"?: TtscLintRuleSetting;

  /**
   * Normalize selected multiline template bodies while preserving substitutions
   * and raw escape spelling.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/template-indent.md
   */
  "unicorn/template-indent"?: TtscLintRuleOptionsSetting<ITtscLintUnicornTemplateIndentRuleOptions>;

  /**
   * Enforce canonical text-encoding identifiers: dash-less `"utf8"` by default,
   * dashed `"utf-8"` for APIs that require it or when `withDash` is enabled,
   * and lowercase `"ascii"`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/text-encoding-identifier-case.md
   */
  "unicorn/text-encoding-identifier-case"?: TtscLintRuleOptionsSetting<ITtscLintUnicornTextEncodingIdentifierCaseRuleOptions>;

  /**
   * Require `throw new Error(...)` over `throw Error(...)`.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/throw-new-error.md
   */
  "unicorn/throw-new-error"?: TtscLintRuleSetting;
}
