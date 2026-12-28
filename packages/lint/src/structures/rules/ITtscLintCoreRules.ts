import type {
  TtscLintRuleOptionsSetting,
  TtscLintRuleSetting,
} from "../TtscLintRuleSetting";
import type {
  ITtscLintCoreDefaultCaseRuleOptions,
  ITtscLintCoreNoDuplicateImportsRuleOptions,
  ITtscLintCoreNoElseReturnRuleOptions,
  ITtscLintCoreNoEmptyFunctionRuleOptions,
  ITtscLintCoreNoEmptyRuleOptions,
  ITtscLintCoreNoExtendNativeRuleOptions,
  ITtscLintCoreNoInvalidThisRuleOptions,
  ITtscLintCoreNoMixedOperatorsRuleOptions,
  ITtscLintCoreNoParamReassignRuleOptions,
  ITtscLintCoreNoPromiseExecutorReturnRuleOptions,
  ITtscLintCoreNoUnusedExpressionsRuleOptions,
  ITtscLintCorePreferConstRuleOptions,
  ITtscLintNoFallthroughRuleOptions,
  TtscLintCoreGroupedAccessorPairsRuleSetting,
  TtscLintCoreNoInnerDeclarationsRuleSetting,
  TtscLintCoreNoRestrictedImportsRuleSetting,
  TtscLintCoreNoRestrictedSyntaxRuleSetting,
  TtscLintCoreNoReturnAssignRuleSetting,
} from "./ITtscLintCoreRuleOptions";

/**
 * Generic ESLint-compatible rule settings for the host's selected TypeScript
 * and TSX source files.
 *
 * Rules use bare kebab-case ids, including ESLint core names and the
 * `prefer-for-of` iteration policy. TypeScript-only rules and
 * `@typescript-eslint` extension rules belong to
 * {@link ITtscLintTypeScriptRules}.
 *
 * Keeping the core family namespace-free means projects migrating from ESLint
 * can paste their rule severities into a `ttsc.lint.config.ts` file without
 * renaming anything.
 *
 * The fix availability noted in each rule's JSDoc applies when `ttsc fix` or
 * the LSP code action is invoked; a rule marked _Autofixable_ may still produce
 * diagnostics that require human review for edge cases.
 *
 * @reference https://eslint.org/docs/latest/rules/
 *
 * @evidence contracts/common.md#principled-implementation Optional bare rule keys retain distinct setting shapes: severity-only entries, one typed object slot and dedicated positional aliases such as no-restricted-imports.
 * @evidence contracts/common.md#clear-and-simple-design The interface owns the generic source-rule family; reusable setting aliases centralize severity and tuple forms without duplicating the options schemas.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Public rule identifiers and dedicated option types express configuration rather than fixture-dependent allowances or a catch-all options payload.
 * @evidence contracts/common.md#meaningful-documentation Native member comments explain rule intent, option behavior and nonobvious native limitations; the family identifies its namespace and fix surface with paragraph and member separation under documentation guidance.
 */
export interface ITtscLintCoreRules {
  /**
   * Require block statements for every `if`, `else`, `while`, `for`, and `do`
   * body — reject the single-statement shorthand.
   *
   * @reference https://eslint.org/docs/latest/rules/curly
   */
  curly?: TtscLintRuleSetting;

  /**
   * Require a default clause or a recognized intentional-omission comment on
   * nonempty switch statements.
   *
   * The rule allows a trailing omission marker; an empty switch is also exempt.
   *
   * @reference https://eslint.org/docs/latest/rules/default-case
   */
  "default-case"?: TtscLintRuleOptionsSetting<ITtscLintCoreDefaultCaseRuleOptions>;

  /**
   * Require the `default` clause of a `switch` statement to appear after every
   * explicit `case` label.
   *
   * Placing `default` ahead of a `case` reverses the visual order of the labels
   * and changes the fall-through path — running `default` and then falling into
   * the next `case` is almost always a misordering rather than intent.
   *
   * @reference https://eslint.org/docs/latest/rules/default-case-last
   */
  "default-case-last"?: TtscLintRuleSetting;

  /**
   * Reject identifier declarations that aren't camelCase or PascalCase —
   * snake_case bindings are flagged.
   *
   * It checks variables, parameters, functions, classes and their members,
   * imports and caught errors. Names without a lower-case letter, such as
   * `MAX_VALUE`, pass. Object keys, assignments, labels, references and the
   * parameters of types are not checked.
   *
   * @reference https://eslint.org/docs/latest/rules/camelcase
   */
  camelcase?: TtscLintRuleSetting;

  /**
   * Reject function bodies whose cyclomatic complexity exceeds twenty (default
   * ESLint threshold).
   *
   * @reference https://eslint.org/docs/latest/rules/complexity
   */
  complexity?: TtscLintRuleSetting;

  /**
   * Reject functions where some `return` statements return a value and others
   * (explicit bare `return;` or implicit fall-through) do not.
   *
   * @reference https://eslint.org/docs/latest/rules/consistent-return
   */
  "consistent-return"?: TtscLintRuleSetting;

  /**
   * Reject `(req, opt = 1, req2)` and similar parameter lists where a required
   * parameter follows an optional or default-valued one.
   *
   * The call site cannot omit the trailing required parameter, so the optional
   * becomes positionally required too — almost always an accidental ordering.
   *
   * @reference https://eslint.org/docs/latest/rules/default-param-last
   */
  "default-param-last"?: TtscLintRuleSetting;

  /**
   * Prefer dot access (`obj.value`) over bracket access (`obj["value"]`) when
   * the string key is a valid JavaScript identifier.
   *
   * Dynamic and non-identifier keys are left alone. Reserved-word keys and
   * comment-bearing bracket spans produce explicit suggestions instead of
   * automatic edits.
   *
   * The rule reads the types and also leaves brackets where a dot does not
   * compile: a `private` or `protected` member out of its reach, a key that
   * only an index signature gives while `noPropertyAccessFromIndexSignature` is
   * on, and a key that the type does not have.
   *
   * @reference https://eslint.org/docs/latest/rules/dot-notation
   */
  "dot-notation"?: TtscLintRuleSetting;

  /**
   * Require strict equality operators `===` / `!==` over `==` / `!=`.
   *
   * Loose equality performs implicit type coercion that frequently hides bugs.
   *
   * @reference https://eslint.org/docs/latest/rules/eqeqeq
   */
  eqeqeq?: TtscLintRuleSetting;

  /**
   * Reject `for` statements whose update clause moves the counter away from the
   * termination condition, such as `for (let i = 0; i < 10; i--)`. Such loops
   * either never run or never terminate.
   *
   * @reference https://eslint.org/docs/latest/rules/for-direction
   */
  "for-direction"?: TtscLintRuleSetting;

  /**
   * Require a `get` accessor's body to return a value on every reachable exit.
   * A getter that falls through returns `undefined` to the caller, which is
   * almost never the intent and turns into a silent bug that only surfaces when
   * the property is finally read.
   *
   * The `get` of a property descriptor given to `Object.defineProperty` and its
   * relatives counts, too.
   *
   * @reference https://eslint.org/docs/latest/rules/getter-return
   */
  "getter-return"?: TtscLintRuleSetting;

  /**
   * Require the `get` and `set` accessors of a single property to be declared
   * adjacent in class bodies or object literals, with optional relative order.
   *
   * When the read and write halves of a property are split apart by unrelated
   * members, a reader scanning the class has to chase the pair across the body
   * — and patches to one half are easy to make without noticing the other.
   *
   * @reference https://eslint.org/docs/latest/rules/grouped-accessor-pairs
   */
  "grouped-accessor-pairs"?: TtscLintCoreGroupedAccessorPairsRuleSetting;

  /**
   * Require a recognized structural guard in a nonempty for-in body: a sole if
   * statement or a leading if whose consequent is a bare or single-block
   * continue. The native rule does not prove that the predicate checks own
   * keys.
   *
   * Without the guard the loop processes every enumerable name on the prototype
   * chain — including monkey-patches someone else attached to
   * `Object.prototype` — so an unguarded body silently leaks work onto
   * inherited entries.
   *
   * @reference https://eslint.org/docs/latest/rules/guard-for-in
   */
  "guard-for-in"?: TtscLintRuleSetting;

  /**
   * Reject identifier names shorter than two characters.
   *
   * It checks variables, parameters, functions, classes and their members,
   * renamed imports and caught errors. Object keys, assignments, references and
   * the parameters of types are not checked.
   *
   * @reference https://eslint.org/docs/latest/rules/id-length
   */
  "id-length"?: TtscLintRuleSetting;

  /**
   * Require var/let declarations in variable statements to have initializers.
   * Ambient declarations and the variables of a loop header are exempt.
   *
   * @reference https://eslint.org/docs/latest/rules/init-declarations
   */
  "init-declarations"?: TtscLintRuleSetting;

  /**
   * Reject a source file that declares more than one class. Class expressions
   * count.
   *
   * @reference https://eslint.org/docs/latest/rules/max-classes-per-file
   */
  "max-classes-per-file"?: TtscLintRuleSetting;

  /**
   * Reject statements nested deeper than four levels. Conditions, loops,
   * `switch`, `try` and `with` count. Each function starts at zero, and so do
   * the top level of a file and a static block.
   *
   * @reference https://eslint.org/docs/latest/rules/max-depth
   */
  "max-depth"?: TtscLintRuleSetting;

  /**
   * Reject a source file whose total line count exceeds three hundred.
   *
   * @reference https://eslint.org/docs/latest/rules/max-lines
   */
  "max-lines"?: TtscLintRuleSetting;

  /**
   * Reject a function that spans more than fifty lines, parameters included. A
   * function called where it stands is left out.
   *
   * @reference https://eslint.org/docs/latest/rules/max-lines-per-function
   */
  "max-lines-per-function"?: TtscLintRuleSetting;

  /**
   * Reject callbacks nested deeper than ten levels. A callback is a function
   * written as the argument of a call or called where it stands.
   *
   * @reference https://eslint.org/docs/latest/rules/max-nested-callbacks
   */
  "max-nested-callbacks"?: TtscLintRuleSetting;

  /**
   * Reject function declarations whose parameter list grows beyond three. Long
   * parameter lists are hard to read at the call site because positional
   * arguments lose their names; folding them into an options object recovers
   * the names and lets callers pass a subset.
   *
   * Every function-like declaration is checked: function declarations, function
   * expressions, arrow functions, methods, accessors, and constructors.
   * Function types are checked too. A `this: void` parameter does not count.
   * The threshold is fixed at three, the ESLint default.
   *
   * @reference https://eslint.org/docs/latest/rules/max-params
   */
  "max-params"?: TtscLintRuleSetting;

  /**
   * Reject function bodies whose statement count exceeds ten. The statements of
   * nested blocks count, those of nested functions do not.
   *
   * @reference https://eslint.org/docs/latest/rules/max-statements
   */
  "max-statements"?: TtscLintRuleSetting;

  /**
   * Reject calls to `alert`, `confirm`, and `prompt`.
   *
   * These browser dialogs block the main thread and are almost always debugging
   * leftovers or placeholders for a proper UI component.
   *
   * @reference https://eslint.org/docs/latest/rules/no-alert
   */
  "no-alert"?: TtscLintRuleSetting;

  /**
   * Reject `Array(...)` and `new Array(...)` calls with no argument or several,
   * in favor of array literals.
   *
   * A call with a single argument that is no spread is left alone, because
   * `Array(n)` makes `n` empty places while `[n]` holds one number. So is a
   * call with type arguments.
   *
   * @reference https://eslint.org/docs/latest/rules/no-array-constructor
   */
  "no-array-constructor"?: TtscLintRuleSetting;

  /**
   * Reject `new Promise(async (resolve, reject) => { ... })`.
   *
   * Errors in an async executor reject the promise returned by that executor,
   * which the Promise constructor does not adopt. Use a regular executor and
   * reject the outer promise explicitly.
   *
   * @reference https://eslint.org/docs/latest/rules/no-async-promise-executor
   */
  "no-async-promise-executor"?: TtscLintRuleSetting;

  /**
   * Reject `await` expressions, and the implicit awaits of `for await ... of`
   * and `await using`, in a repeated position of a loop: its body, test or
   * update.
   *
   * The loop runs strictly serially. Independent operations may instead be
   * started concurrently.
   *
   * The body of a `for await ... of` is exempt, because its iterations are
   * asynchronous by intent. The statement itself is reported inside another
   * loop.
   *
   * @reference https://eslint.org/docs/latest/rules/no-await-in-loop
   */
  "no-await-in-loop"?: TtscLintRuleSetting;

  /**
   * Reject bitwise operators (`&`, `|`, `^`, `~`, `<<`, `>>`, `>>>`).
   *
   * Bitwise operators are almost always typos for the logical operators (`&&`,
   * `||`); enable when the codebase has no legitimate bit-twiddling.
   *
   * @reference https://eslint.org/docs/latest/rules/no-bitwise
   */
  "no-bitwise"?: TtscLintRuleSetting;

  /**
   * Reject `arguments.caller` and `arguments.callee`, both deprecated
   * properties forbidden in strict mode.
   *
   * They defeat engine optimizations and break under ES modules, where strict
   * mode is implicit.
   *
   * @reference https://eslint.org/docs/latest/rules/no-caller
   */
  "no-caller"?: TtscLintRuleSetting;

  /**
   * Reject lexical declarations (`let`, `const`, `class`, `function`) inside
   * `case` or `default` clauses without their own block, since the declaration
   * shares the whole `switch` scope and leaks into sibling clauses.
   *
   * Wrap the case body in `{ ... }` to introduce a fresh block.
   *
   * @reference https://eslint.org/docs/latest/rules/no-case-declarations
   */
  "no-case-declarations"?: TtscLintRuleSetting;

  /**
   * Reject every write to a binding introduced by a class declaration or named
   * class expression.
   *
   * Binding identity is resolved lexically, so same-spelled parameter, catch,
   * block, and sibling bindings remain independent. Direct and compound
   * assignments, updates, destructuring targets, and `for-in`/`for-of` targets
   * are all covered.
   *
   * @reference https://eslint.org/docs/latest/rules/no-class-assign
   */
  "no-class-assign"?: TtscLintRuleSetting;

  /**
   * Reject comparisons against `-0` (`x === -0`, `x < -0`, etc.).
   *
   * `===` treats `+0` and `-0` as equal, so the comparison never distinguishes
   * them; use `Object.is(x, -0)` when the sign of zero actually matters.
   *
   * @reference https://eslint.org/docs/latest/rules/no-compare-neg-zero
   */
  "no-compare-neg-zero"?: TtscLintRuleSetting;

  /**
   * Reject assignment expressions inside conditions, such as `if (x = y)` —
   * almost always a typo for `==` / `===`.
   *
   * An extra pair of parentheses, as in `if ((x = y))`, marks the assignment as
   * intended.
   *
   * @reference https://eslint.org/docs/latest/rules/no-cond-assign
   */
  "no-cond-assign"?: TtscLintRuleSetting;

  /**
   * Reject every use of a member of the global `console`, called or not.
   *
   * Typically configured as `"warn"` so leftover logging stays visible without
   * breaking the build.
   *
   * @reference https://eslint.org/docs/latest/rules/no-console
   */
  "no-console"?: TtscLintRuleSetting;

  /**
   * Reject conditions whose value can be determined statically, such as `while
   * (1)` or `if (false)`, in `if`, `while`, `do/while`, `for`, and ternary
   * expressions.
   *
   * Intentional endless loops stay allowed: `while (true)`, `for (;;)`, and any
   * loop of a generator that yields on its way around.
   *
   * @reference https://eslint.org/docs/latest/rules/no-constant-condition
   */
  "no-constant-condition"?: TtscLintRuleSetting;

  /**
   * Reject `continue` statements.
   *
   * Stylistic policy preferring early returns or restructured loops over
   * `continue`.
   *
   * @reference https://eslint.org/docs/latest/rules/no-continue
   */
  "no-continue"?: TtscLintRuleSetting;

  /**
   * Reject `return X;` (with a value) inside a class constructor. The returned
   * value is ignored when the constructor is invoked with `new` unless it
   * happens to be an object; relying on that behavior is always a
   * misunderstanding of the constructor protocol.
   *
   * @reference https://eslint.org/docs/latest/rules/no-constructor-return
   */
  "no-constructor-return"?: TtscLintRuleSetting;

  /**
   * Reject ASCII control characters (`\x00`–`\x1F`) inside regular expression
   * literals and in the pattern strings passed to `RegExp`.
   *
   * They render invisibly in source and almost always indicate an accidental
   * paste or a missed `\t` / `\n` escape.
   *
   * @reference https://eslint.org/docs/latest/rules/no-control-regex
   */
  "no-control-regex"?: TtscLintRuleSetting;

  /**
   * Reject `debugger` statements.
   *
   * Typically configured as `"error"` so accidental debugger leftovers fail CI.
   *
   * @reference https://eslint.org/docs/latest/rules/no-debugger
   */
  "no-debugger"?: TtscLintRuleSetting;

  /**
   * Reject `delete` applied to plain variable bindings (`delete x`).
   *
   * The operation is forbidden in strict mode (and therefore in ES modules) and
   * never has the intended effect on `let` / `const` / `var` declarations.
   *
   * @reference https://eslint.org/docs/latest/rules/no-delete-var
   */
  "no-delete-var"?: TtscLintRuleSetting;

  /**
   * Reject `function f(a, a)` and similar parameter lists that declare the same
   * name twice.
   *
   * The function cannot bind both arguments and fails in strict mode.
   *
   * @reference https://eslint.org/docs/latest/rules/no-dupe-args
   */
  "no-dupe-args"?: TtscLintRuleSetting;

  /**
   * Reject two declarations of the same member on a single class.
   *
   * The later declaration silently overwrites the earlier one at runtime; the
   * syntax permits it but the result is never what the author intended.
   *
   * A getter and a setter for the same property coexist; an instance member and
   * a static member with the same name coexist. Overload signatures and
   * computed names that are not literals are not checked.
   *
   * @reference https://eslint.org/docs/latest/rules/no-dupe-class-members
   */
  "no-dupe-class-members"?: TtscLintRuleSetting;

  /**
   * Reject an `else if` branch when duplicate or structurally covered
   * conditions earlier in the same chain make it unreachable.
   *
   * @reference https://eslint.org/docs/latest/rules/no-dupe-else-if
   */
  "no-dupe-else-if"?: TtscLintRuleSetting;

  /**
   * Reject `{ a: 1, a: 2 }` — duplicate property keys in an object literal
   * silently overwrite earlier values.
   *
   * @reference https://eslint.org/docs/latest/rules/no-dupe-keys
   */
  "no-dupe-keys"?: TtscLintRuleSetting;

  /**
   * Reject the same `case` label appearing twice in a `switch` — later
   * duplicates are unreachable.
   *
   * @reference https://eslint.org/docs/latest/rules/no-duplicate-case
   */
  "no-duplicate-case"?: TtscLintRuleSetting;

  /**
   * Reject an import declaration whose module specifier already appeared above
   * when the two declarations could be merged into one legal declaration.
   * Same-module pairs TypeScript cannot consolidate — named next to namespace
   * bindings, or a type-only default next to type-only named bindings — are not
   * duplicates. `allowSeparateTypeImports` additionally keeps clause-level
   * `import type` declarations apart from value imports, and `includeExports`
   * folds `export … from` declarations into the same analysis.
   *
   * @reference https://eslint.org/docs/latest/rules/no-duplicate-imports
   */
  "no-duplicate-imports"?: TtscLintRuleOptionsSetting<ITtscLintCoreNoDuplicateImportsRuleOptions>;

  /**
   * Reject an `else` block whose preceding `if` branch returns on every path;
   * flatten the body into the surrounding scope.
   *
   * @reference https://eslint.org/docs/latest/rules/no-else-return
   */
  "no-else-return"?: TtscLintRuleOptionsSetting<ITtscLintCoreNoElseReturnRuleOptions>;

  /**
   * Reject empty, uncommented blocks and switches. The bodies of functions and
   * static blocks belong to `no-empty-function` and `no-empty-static-block`.
   *
   * Set `allowEmptyCatch` to accept an uncommented empty catch clause; its
   * default is `false`.
   *
   * @reference https://eslint.org/docs/latest/rules/no-empty
   */
  "no-empty"?: TtscLintRuleOptionsSetting<ITtscLintCoreNoEmptyRuleOptions>;

  /**
   * Reject empty regex character classes (`[]`).
   *
   * An empty class cannot match a character; other alternatives in a pattern
   * may still match. The negated form `[^]` is allowed.
   *
   * @reference https://eslint.org/docs/latest/rules/no-empty-character-class
   */
  "no-empty-character-class"?: TtscLintRuleSetting;

  /**
   * Reject empty, uncommented function bodies. The `allow` option accepts
   * canonical function, method, accessor, constructor, async, generator,
   * decorator, and override categories.
   *
   * @reference https://eslint.org/docs/latest/rules/no-empty-function
   */
  "no-empty-function"?: TtscLintRuleOptionsSetting<ITtscLintCoreNoEmptyFunctionRuleOptions>;

  /**
   * Reject empty named import or export clauses — `import {} from "x"`, `import
   * name, {} from "x"`, and `export {}` — which bind nothing.
   *
   * The empty-only import shape leaves just the side-effect load and is better
   * written as `import "x"`; the default-plus-empty form should drop the empty
   * clause; and a bare `export {}` either restates module-ness redundantly or
   * marks an otherwise non-module file in a way that has cleaner alternatives.
   * The stricter sibling rule `typescript/no-useless-empty-export` fires only
   * when another module-syntax statement is already present.
   *
   * @reference https://github.com/import-js/eslint-plugin-import/blob/main/docs/rules/no-empty-named-blocks.md
   */
  "no-empty-named-blocks"?: TtscLintRuleSetting;

  /**
   * Reject empty destructuring patterns (`const {} = obj`, `function f([])
   * {}`), which bind nothing and are usually mid-edit typos.
   *
   * @reference https://eslint.org/docs/latest/rules/no-empty-pattern
   */
  "no-empty-pattern"?: TtscLintRuleSetting;

  /**
   * Reject empty `static {}` class initialization blocks.
   *
   * @reference https://eslint.org/docs/latest/rules/no-empty-static-block
   */
  "no-empty-static-block"?: TtscLintRuleSetting;

  /**
   * Reject loose null comparisons (`x == null`).
   *
   * Use `x === null` or the explicit `x === null || x === undefined`.
   *
   * This is a separate severity-only policy from eqeqeq; the native core
   * setting does not expose upstream's smart equality option.
   *
   * @reference https://eslint.org/docs/latest/rules/no-eq-null
   */
  "no-eq-null"?: TtscLintRuleSetting;

  /**
   * Reject calls of `eval` and every other read of the global function, such as
   * `const run = eval` and `globalThis.eval`. The read that makes an alias is
   * reported, not the calls of the alias.
   *
   * @reference https://eslint.org/docs/latest/rules/no-eval
   */
  "no-eval"?: TtscLintRuleSetting;

  /**
   * Reject reassigning the parameter of a `catch` clause (`catch (e) { e = ...
   * }`), which loses the original error reference.
   *
   * @reference https://eslint.org/docs/latest/rules/no-ex-assign
   */
  "no-ex-assign"?: TtscLintRuleSetting;

  /**
   * Reject extending a built-in prototype through direct assignment or
   * `Object.defineProperty` / `Object.defineProperties`. Assigning to a static
   * property such as `Object.foo` is left alone.
   *
   * @reference https://eslint.org/docs/latest/rules/no-extend-native
   */
  "no-extend-native"?: TtscLintRuleOptionsSetting<ITtscLintCoreNoExtendNativeRuleOptions>;

  /**
   * Reject `.bind(thisArg)` on an arrow function or on a regular function whose
   * own scope never reads `this`. Calls that bind later arguments are preserved
   * as partial applications.
   *
   * @reference https://eslint.org/docs/latest/rules/no-extra-bind
   */
  "no-extra-bind"?: TtscLintRuleSetting;

  /**
   * Reject redundant boolean casts such as `!!Boolean(x)`, `if (Boolean(x))`,
   * or `Boolean(!!x)`.
   *
   * @reference https://eslint.org/docs/latest/rules/no-extra-boolean-cast
   */
  "no-extra-boolean-cast"?: TtscLintRuleSetting;

  /**
   * Reject `switch` cases that can reach the next `case` / `default` label
   * without an intentional-fallthrough comment (`// falls through` by
   * default).
   *
   * Reachability follows statement completion: a case whose every path ends in
   * `break`, `continue`, `return`, or `throw` (composed through blocks,
   * `if/else`, loops, labeled statements, and `try/catch/finally`) does not
   * fall through, while a `return` inside a nested function never terminates
   * the case. Options: {@link ITtscLintNoFallthroughRuleOptions}.
   *
   * @reference https://eslint.org/docs/latest/rules/no-fallthrough
   */
  "no-fallthrough"?: TtscLintRuleOptionsSetting<ITtscLintNoFallthroughRuleOptions>;

  /**
   * Reject writes to bindings introduced by function declarations and named
   * function expressions. Lexical binding identity keeps same-spelled shadows
   * independent across parameters, blocks, catches, and sibling scopes.
   *
   * Direct and compound assignment, updates, destructuring, and for-in/of
   * targets are all modifying references to the function binding.
   *
   * @reference https://eslint.org/docs/latest/rules/no-func-assign
   */
  "no-func-assign"?: TtscLintRuleSetting;

  /**
   * Reject common implicit-coercion idioms in favor of the explicit
   * `Boolean(x)` / `Number(x)` / `String(x)` conversions: `!!x`, `+x`, `-(-x)`,
   * `x * 1`, `x - 0`, `"" + x` and `x += ""`. `~list.indexOf(x)` is rejected in
   * favor of a comparison with `-1`.
   *
   * This is a style preference, with no automatic edits. Number accepts BigInt
   * while unary + rejects it; String uses a string primitive hint instead of
   * concatenation's default hint. Choose the intended conversion.
   *
   * @reference https://eslint.org/docs/latest/rules/no-implicit-coercion
   */
  "no-implicit-coercion"?: TtscLintRuleSetting;

  /**
   * Reject writes to a binding introduced by an `import` declaration —
   * assignment (`x = …`), compound assignment, or increment/decrement of an
   * imported name.
   *
   * For a namespace import, direct member writes (`ns.foo = …`), `delete`, and
   * mutating calls such as `Object.assign(ns, value)` are reported too.
   *
   * Imported bindings are read-only; the rule uses binding identity to
   * distinguish imported names from same-spelled local shadows.
   *
   * @reference https://eslint.org/docs/latest/rules/no-import-assign
   */
  "no-import-assign"?: TtscLintRuleSetting;

  /**
   * Reject function declarations nested in sloppy blocks. The `"both"` mode
   * also checks `var`; strict ES2015 block-scoped functions are allowed by
   * default and can be disabled through `blockScopedFunctions`.
   *
   * @reference https://eslint.org/docs/latest/rules/no-inner-declarations
   */
  "no-inner-declarations"?: TtscLintCoreNoInnerDeclarationsRuleSetting;

  /**
   * Reject `this` at the top of a file and in a function that nothing calls
   * with a receiver.
   *
   * An arrow function takes the `this` around it, so it does not count. A
   * computed member name and a decorator belong to the code around the class.
   * Options: {@link ITtscLintCoreNoInvalidThisRuleOptions}.
   *
   * @reference https://eslint.org/docs/latest/rules/no-invalid-this
   */
  "no-invalid-this"?: TtscLintRuleOptionsSetting<ITtscLintCoreNoInvalidThisRuleOptions>;

  /**
   * Reject irregular whitespace characters (zero-width space, non-breaking
   * space, etc.) in source — typically copy-paste artifacts from rich-text
   * editors.
   *
   * String literals are left alone, while comments, templates and JSX text are
   * checked.
   *
   * @reference https://eslint.org/docs/latest/rules/no-irregular-whitespace
   */
  "no-irregular-whitespace"?: TtscLintRuleSetting;

  /**
   * Reject the legacy `__iterator__` property — a SpiderMonkey-only extension
   * predating ES2015 iterators.
   *
   * Use `Symbol.iterator` or a generator.
   *
   * @reference https://eslint.org/docs/latest/rules/no-iterator
   */
  "no-iterator"?: TtscLintRuleSetting;

  /**
   * Reject labeled statements (`outer: for (...) { break outer; }`).
   *
   * Labels obscure control flow; prefer extracting the inner loop into a
   * function and using `return`, or refactoring with a flag variable.
   *
   * @reference https://eslint.org/docs/latest/rules/no-labels
   */
  "no-labels"?: TtscLintRuleSetting;

  /**
   * Reject standalone `{ ... }` blocks that introduce no lexical scope distinct
   * from the surrounding block.
   *
   * Blocks that actually declare `let`, `const`, `class`, or `function` (in
   * strict mode) are exempt, since those declarations need the inner scope. A
   * block that is all another block holds is reported even then.
   *
   * @reference https://eslint.org/docs/latest/rules/no-lone-blocks
   */
  "no-lone-blocks"?: TtscLintRuleSetting;

  /**
   * Reject `if (cond) { ... } else { if (...) { ... } }` where the inner if is
   * the only statement in the else block; prefer `else if`.
   *
   * @reference https://eslint.org/docs/latest/rules/no-lonely-if
   */
  "no-lonely-if"?: TtscLintRuleSetting;

  /**
   * Reject loop-created closures that capture bindings which can change between
   * iterations. Constants, per-iteration `let` bindings, and unreferenced
   * synchronous IIFEs are safe.
   *
   * @reference https://eslint.org/docs/latest/rules/no-loop-func
   */
  "no-loop-func"?: TtscLintRuleSetting;

  /**
   * Reject numeric literals whose source text cannot round-trip through
   * `Number` without losing digits, including overflow.
   *
   * @reference https://eslint.org/docs/latest/rules/no-loss-of-precision
   */
  "no-loss-of-precision"?: TtscLintRuleSetting;

  /**
   * Reject inline numeric literals that no `const`, property, or enum member
   * names. `0`, `1`, `-1`, array indices, and the radix of `parseInt` are
   * exempt.
   *
   * @reference https://eslint.org/docs/latest/rules/no-magic-numbers
   */
  "no-magic-numbers"?: TtscLintRuleSetting;

  /**
   * Reject regex character classes that spell one visible character with
   * several code points, because the class matches each part alone.
   *
   * The rule finds a character beyond U+FFFF without the `u` or `v` flag, a
   * letter with a combining accent, an emoji with a skin tone, a national flag,
   * and joined emoji, in regex literals and in the text given to `RegExp`.
   *
   * @reference https://eslint.org/docs/latest/rules/no-misleading-character-class
   */
  "no-misleading-character-class"?: TtscLintRuleSetting;

  /**
   * Reject unparenthesized mixes of distinct operators in one configured group
   * when their precedence differs, or when allowSamePrecedence is false. The
   * famous case is `a && b || c`: readers expect left-to-right grouping but the
   * parser sees `(a && b) || c` because `&&` binds tighter than `||`.
   *
   * The default groups cover arithmetic, bitwise, comparison, logical, and
   * relational operators, matching ESLint. A custom `groups` option replaces
   * that grouping, while `allowSamePrecedence` controls equal-precedence mixes.
   * Wrapping the inner sub-expression in parens suppresses the report.
   *
   * @reference https://eslint.org/docs/latest/rules/no-mixed-operators
   */
  "no-mixed-operators"?: TtscLintRuleOptionsSetting<ITtscLintCoreNoMixedOperatorsRuleOptions>;

  /**
   * Reject chained assignment such as `a = b = 0`, which obscures intent and
   * surprises readers who expect comparison.
   *
   * @reference https://eslint.org/docs/latest/rules/no-multi-assign
   */
  "no-multi-assign"?: TtscLintRuleSetting;

  /**
   * Reject backslash-newline multiline string literals; use template literals
   * instead.
   *
   * @reference https://eslint.org/docs/latest/rules/no-multi-str
   */
  "no-multi-str"?: TtscLintRuleSetting;

  /**
   * Reject `if (!cond) { ... } else { ... }` — flip the branches so the
   * positive condition reads first.
   *
   * @reference https://eslint.org/docs/latest/rules/no-negated-condition
   */
  "no-negated-condition"?: TtscLintRuleSetting;

  /**
   * Reject ternary expressions nested in other ternaries (`a ? b : c ? d : e`),
   * which are hard to read at a glance.
   *
   * @reference https://eslint.org/docs/latest/rules/no-nested-ternary
   */
  "no-nested-ternary"?: TtscLintRuleSetting;

  /**
   * Reject `new` expressions whose return value is not assigned or used — the
   * object is created only for its constructor side effects.
   *
   * @reference https://eslint.org/docs/latest/rules/no-new
   */
  "no-new"?: TtscLintRuleSetting;

  /**
   * Reject `new Function(...)` and `Function(...)` calls, which effectively
   * evaluate a string and have the same risks as `eval`.
   *
   * @reference https://eslint.org/docs/latest/rules/no-new-func
   */
  "no-new-func"?: TtscLintRuleSetting;

  /**
   * Reject primitive wrapper constructors `new String(...)`, `new Number(...)`,
   * `new Boolean(...)`.
   *
   * The resulting objects compare unequal to their primitive counterparts.
   *
   * @reference https://eslint.org/docs/latest/rules/no-new-wrappers
   */
  "no-new-wrappers"?: TtscLintRuleSetting;

  /**
   * Reject `new Symbol(...)`. `Symbol` is a function but not a constructor;
   * calling it with `new` throws a TypeError at runtime. The upstream rule was
   * renamed `no-new-native-nonconstructor`; the legacy name remains the more
   * readable pointer for this specific Symbol check.
   *
   * @reference https://eslint.org/docs/latest/rules/no-new-symbol
   */
  "no-new-symbol"?: TtscLintRuleSetting;

  /**
   * Reject calling or constructing the global objects `Math`, `JSON`,
   * `Reflect`, `Atomics` and `Intl`, as in `Math()` or `new JSON()`.
   *
   * @reference https://eslint.org/docs/latest/rules/no-obj-calls
   */
  "no-obj-calls"?: TtscLintRuleSetting;

  /**
   * Reject `new Object()` and `Object()` constructor calls; use an object
   * literal `{}` instead.
   *
   * @reference https://eslint.org/docs/latest/rules/no-object-constructor
   */
  "no-object-constructor"?: TtscLintRuleSetting;

  /**
   * Reject legacy octal literals (`0123`).
   *
   * Use the `0o123` prefix when an octal literal is actually intended.
   *
   * @reference https://eslint.org/docs/latest/rules/no-octal
   */
  "no-octal"?: TtscLintRuleSetting;

  /**
   * Reject octal escape sequences in string literals (`"\251"`, `"\07"`).
   *
   * Deprecated and forbidden in strict mode; use Unicode (`\u00A9`) or hex
   * (`\xA9`) escapes.
   *
   * @reference https://eslint.org/docs/latest/rules/no-octal-escape
   */
  "no-octal-escape"?: TtscLintRuleSetting;

  /**
   * Reject writes to a function parameter's binding, including through nested
   * closures and destructuring assignment targets. `props: true` also reports
   * property writes, with the official exact-name and regular-expression ignore
   * lists.
   *
   * @reference https://eslint.org/docs/latest/rules/no-param-reassign
   */
  "no-param-reassign"?: TtscLintRuleOptionsSetting<ITtscLintCoreNoParamReassignRuleOptions>;

  /**
   * Reject `++` and `--` operators.
   *
   * Prefer `+= 1` / `-= 1` to keep statements expression-only and avoid ASI
   * surprises.
   *
   * @reference https://eslint.org/docs/latest/rules/no-plusplus
   */
  "no-plusplus"?: TtscLintRuleSetting;

  /**
   * Reject values returned by the global Promise constructor's executor. This
   * covers concise arrows and explicit returns without crossing nested function
   * boundaries. Set `allowVoid` to accept an explicit unary `void` return.
   *
   * @reference https://eslint.org/docs/latest/rules/no-promise-executor-return
   */
  "no-promise-executor-return"?: TtscLintRuleOptionsSetting<ITtscLintCoreNoPromiseExecutorReturnRuleOptions>;

  /**
   * Reject access to `obj.__proto__`; use `Object.getPrototypeOf` /
   * `Object.setPrototypeOf`.
   *
   * @reference https://eslint.org/docs/latest/rules/no-proto
   */
  "no-proto"?: TtscLintRuleSetting;

  /**
   * Reject calling `obj.hasOwnProperty(key)`, `isPrototypeOf` or
   * `propertyIsEnumerable` directly on an object, since the property may be
   * shadowed.
   *
   * Use `Object.prototype.hasOwnProperty.call(obj, key)` or `Object.hasOwn`.
   *
   * @reference https://eslint.org/docs/latest/rules/no-prototype-builtins
   */
  "no-prototype-builtins"?: TtscLintRuleSetting;

  /**
   * Reject declaring the same binding more than once in the same scope (`var x
   * = 1; var x = 2;`, two `function foo()` declarations side by side, or a
   * parameter rebound by a later `var` in the body). Repeated declarations
   * refer to the same binding; a nested same-spelled binding is independent.
   *
   * @reference https://eslint.org/docs/latest/rules/no-redeclare
   */
  "no-redeclare"?: TtscLintRuleSetting;

  /**
   * Reject more than one consecutive literal space in a regex literal or in a
   * string given to `RegExp`; use `{N}` quantifiers for clarity.
   *
   * @reference https://eslint.org/docs/latest/rules/no-regex-spaces
   */
  "no-regex-spaces"?: TtscLintRuleSetting;

  /**
   * Reject static imports and re-exports selected by exact paths or patterns.
   * Missing or empty restrictions are a no-op.
   *
   * @reference https://eslint.org/docs/latest/rules/no-restricted-imports
   */
  "no-restricted-imports"?: TtscLintCoreNoRestrictedImportsRuleSetting;

  /**
   * Reject syntax matching the configured AST selectors. With no selector
   * options the rule is silent; it does not impose a built-in denylist.
   *
   * Native TypeScript-Go kind names and the documented esquery-compatible
   * selector forms are supported, including TypeScript-only syntax.
   *
   * @reference https://eslint.org/docs/latest/rules/no-restricted-syntax
   */
  "no-restricted-syntax"?: TtscLintCoreNoRestrictedSyntaxRuleSetting;

  /**
   * Reject assignment expressions used as the operand of `return` (`return x =
   * 1`) — almost always a typo for `===`.
   *
   * @reference https://eslint.org/docs/latest/rules/no-return-assign
   */
  "no-return-assign"?: TtscLintCoreNoReturnAssignRuleSetting;

  /**
   * Reject `javascript:` URLs in string literals — they execute their body as
   * code on browser navigation, and security scanners treat them as an `eval`
   * equivalent.
   *
   * @reference https://eslint.org/docs/latest/rules/no-script-url
   */
  "no-script-url"?: TtscLintRuleSetting;

  /**
   * Reject `x = x` and destructuring forms that copy a value to itself — almost
   * always a typo.
   *
   * @reference https://eslint.org/docs/latest/rules/no-self-assign
   */
  "no-self-assign"?: TtscLintRuleSetting;

  /**
   * Reject comparing a value to itself (`x === x`). Use `Number.isNaN(x)` to
   * test for `NaN`.
   *
   * Unlike upstream, two calls (`next() === next()`) are accepted, because each
   * may return another value.
   *
   * @reference https://eslint.org/docs/latest/rules/no-self-compare
   */
  "no-self-compare"?: TtscLintRuleSetting;

  /**
   * Reject comma expressions except when immediately parenthesized or directly
   * inside a for-statement header.
   *
   * @reference https://eslint.org/docs/latest/rules/no-sequences
   */
  "no-sequences"?: TtscLintRuleSetting;

  /**
   * Reject value-bearing returns from a setter without crossing a nested
   * function boundary. Bare returns are accepted. The `set` of a property
   * descriptor given to `Object.defineProperty` and its relatives counts, too.
   *
   * @reference https://eslint.org/docs/latest/rules/no-setter-return
   */
  "no-setter-return"?: TtscLintRuleSetting;

  /**
   * Reject a binding that shadows a same-name binding in an enclosing scope.
   * Variables, parameters, patterns, functions, classes, enums, enum members
   * and imported values count, and so do type aliases, interfaces, type
   * parameters and type-only imports.
   *
   * A type and a value of one name do not shadow each other. An outer variable
   * declared after the inner one is not reported, while an outer function, type
   * alias or interface is, because it is hoisted. Names of namespaces and in
   * ambient module bodies are left out.
   *
   * @reference https://eslint.org/docs/latest/rules/no-shadow
   */
  "no-shadow"?: TtscLintRuleSetting;

  /**
   * Reject redeclaring the restricted names `NaN`, `Infinity`, `undefined`,
   * `eval`, `arguments` and `globalThis`.
   *
   * @reference https://eslint.org/docs/latest/rules/no-shadow-restricted-names
   */
  "no-shadow-restricted-names"?: TtscLintRuleSetting;

  /**
   * Reject array literals with elision (`[, 1, , 3]`), which read surprisingly
   * and rarely express intent.
   *
   * @reference https://eslint.org/docs/latest/rules/no-sparse-arrays
   */
  "no-sparse-arrays"?: TtscLintRuleSetting;

  /**
   * Reject `${expr}` inside ordinary single- or double-quoted strings — almost
   * always a missing template-literal backtick.
   *
   * @reference https://eslint.org/docs/latest/rules/no-template-curly-in-string
   */
  "no-template-curly-in-string"?: TtscLintRuleSetting;

  /**
   * Reject `this` (or `super.x`) references that precede the first `super()`
   * call in a derived constructor. The runtime throws a ReferenceError on the
   * first such access; catching it at lint time avoids a class of bugs that
   * only surface after the constructor is actually called.
   *
   * The order of the text decides, not the paths through the constructor.
   *
   * @reference https://eslint.org/docs/latest/rules/no-this-before-super
   */
  "no-this-before-super"?: TtscLintRuleSetting;

  /**
   * Reject throwing an expression whose syntax shows that it is no Error, such
   * as a string, a number or `import()`. This rule does not type-check every
   * thrown value as an Error.
   *
   * Unlike upstream, `throw this` is accepted, because `this` is an Error in a
   * class that extends one.
   *
   * @reference https://eslint.org/docs/latest/rules/no-throw-literal
   */
  "no-throw-literal"?: TtscLintRuleSetting;

  /**
   * Reject fresh var/let declarations initialized with the identifier
   * undefined. Const declarations are exempt; their initializer is required. So
   * is a `var` inside a loop, where the initializer empties it in every turn.
   *
   * @reference https://eslint.org/docs/latest/rules/no-undef-init
   */
  "no-undef-init"?: TtscLintRuleSetting;

  /**
   * Reject use of the global `undefined` identifier; use the `void 0`
   * expression or omit the value.
   *
   * @reference https://eslint.org/docs/latest/rules/no-undefined
   */
  "no-undefined"?: TtscLintRuleSetting;

  /**
   * Reject `cond ? true : false` and similar ternaries that can be simplified
   * to a boolean coercion or the condition itself.
   *
   * @reference https://eslint.org/docs/latest/rules/no-unneeded-ternary
   */
  "no-unneeded-ternary"?: TtscLintRuleSetting;

  /**
   * Reject statements that no path reaches. The statement before them ends
   * every path: a `return`, `throw`, `break` or `continue`, a branch or
   * `switch` that leaves on every path, or an endless loop.
   *
   * The rule reads the statement lists of files, namespaces, blocks and
   * `switch` clauses, and reports each dead region once.
   *
   * Hoistable function declarations following the end are exempt because they
   * are hoisted above the unreachable point. Interfaces, type aliases and a
   * `var` without a value do nothing at run time, so they are exempt too.
   *
   * @reference https://eslint.org/docs/latest/rules/no-unreachable
   */
  "no-unreachable"?: TtscLintRuleSetting;

  /**
   * Reject `return`, `throw`, `break` and `continue` that leave a `finally`
   * block, which override any earlier `return`/`throw` from the corresponding
   * `try`/`catch`.
   *
   * @reference https://eslint.org/docs/latest/rules/no-unsafe-finally
   */
  "no-unsafe-finally"?: TtscLintRuleSetting;

  /**
   * Reject `!key in obj` and `!a instanceof B` where the `!` binds tighter than
   * the relational operator and silently coerces the left operand to a
   * boolean.
   *
   * Wrap in parens (`!(key in obj)`) when the negation is genuinely intended.
   *
   * @reference https://eslint.org/docs/latest/rules/no-unsafe-negation
   */
  "no-unsafe-negation"?: TtscLintRuleSetting;

  /**
   * Reject member access or call expressions that chain off an optional chain
   * without continuing the chain. `(obj?.foo).bar` throws a TypeError if obj is
   * null/undefined; the chain must continue with `?.` to remain safe.
   *
   * The rule also rejects a chain where `undefined` throws: `new`, a template
   * tag, a spread into an array or call, the right side of `in` and
   * `instanceof`, `for...of`, `with`, `extends`, and destructuring.
   *
   * @reference https://eslint.org/docs/latest/rules/no-unsafe-optional-chaining
   */
  "no-unsafe-optional-chaining"?: TtscLintRuleSetting;

  /**
   * Reject expression statements classified as unused, such as a bare `x;` or
   * `a === b;`. Tagged template statements are rejected by default and accepted
   * when allowTaggedTemplates is true; this is a syntax policy.
   *
   * Directive prologues — the leading run of string-literal statements at the
   * top of a script, module, namespace body, or function body — are accepted
   * whatever their text (`"use strict"`, `"use client"`, …); the same strings
   * elsewhere are rejected. Productive expressions (calls, `new`, assignments,
   * updates, `delete`, `void`, `await`, `yield`) are accepted, and JSX is
   * accepted unless
   * {@link ITtscLintCoreNoUnusedExpressionsRuleOptions.enforceForJSX} is
   * enabled.
   *
   * @reference https://eslint.org/docs/latest/rules/no-unused-expressions
   */
  "no-unused-expressions"?: TtscLintRuleOptionsSetting<ITtscLintCoreNoUnusedExpressionsRuleOptions>;

  /**
   * Reject labels that no `break` or `continue` statement references.
   *
   * Usually the targeted statement was renamed or removed but the label was
   * left behind.
   *
   * @reference https://eslint.org/docs/latest/rules/no-unused-labels
   */
  "no-unused-labels"?: TtscLintRuleSetting;

  /**
   * Reject an assignment whose value is immediately overwritten by the very
   * next statement without an intervening read of the same identifier. The
   * conservative baseline only fires on two syntactically adjacent `x =
   * <expr>;` statements where the left-hand sides are the same bare identifier
   * and the second statement's right-hand side does not reference `x` itself —
   * almost always a leftover from refactoring. If that side calls or awaits,
   * `x` must also be a variable of the same function that no nested function
   * uses, outside any `try`.
   *
   * @reference https://eslint.org/docs/latest/rules/no-useless-assignment
   */
  "no-useless-assignment"?: TtscLintRuleSetting;

  /**
   * Reject unnecessary `.call()` / `.apply()` calls (such as `f.call(undefined,
   * x)`).
   *
   * @reference https://eslint.org/docs/latest/rules/no-useless-call
   */
  "no-useless-call"?: TtscLintRuleSetting;

  /**
   * Reject `catch (e) { throw e }` patterns that only rethrow the caught error
   * without adding context or handling.
   *
   * @reference https://eslint.org/docs/latest/rules/no-useless-catch
   */
  "no-useless-catch"?: TtscLintRuleSetting;

  /**
   * Reject computed property keys whose expression is a string or number
   * literal (`{ ["foo"]: 1 }`).
   *
   * @reference https://eslint.org/docs/latest/rules/no-useless-computed-key
   */
  "no-useless-computed-key"?: TtscLintRuleSetting;

  /**
   * Reject `"a" + "b"` and similar concatenations where two string or template
   * literals stand beside one `+` on the same line.
   *
   * @reference https://eslint.org/docs/latest/rules/no-useless-concat
   */
  "no-useless-concat"?: TtscLintRuleSetting;

  /**
   * Reject empty constructor bodies (`class X { constructor() {} }`) that add
   * nothing over the implicit constructor.
   *
   * A derived constructor is reported only when it passes every argument on
   * unchanged, by `super(...args)` with the single rest parameter or by
   * `super(...arguments)`. Zero or fixed-prefix calls filter caller arguments
   * and remain meaningful, and so does a `public` that reopens the constructor
   * of the base.
   *
   * @reference https://eslint.org/docs/latest/rules/no-useless-constructor
   */
  "no-useless-constructor"?: TtscLintRuleSetting;

  /**
   * Reject unnecessary escape sequences in strings and regex literals, such as
   * `"\."` or `/\,/`. Tagged templates and JSX attribute strings are not
   * checked.
   *
   * Autofixable, except where the text without the backslash would mean
   * something else.
   *
   * @reference https://eslint.org/docs/latest/rules/no-useless-escape
   */
  "no-useless-escape"?: TtscLintRuleSetting;

  /**
   * Reject renames to the same name: `{ x: x }` in a destructuring declaration
   * or assignment, and `{ x as x }` in an import or export. Autofixable.
   *
   * @reference https://eslint.org/docs/latest/rules/no-useless-rename
   */
  "no-useless-rename"?: TtscLintRuleSetting;

  /**
   * Reject a bare `return;` whose only effect is to end a function body that
   * would have returned anyway. The conservative baseline only fires on the
   * last statement of a function-like's immediate body — earlier `return;`
   * inside a branch or loop may still be load-bearing.
   *
   * @reference https://eslint.org/docs/latest/rules/no-useless-return
   */
  "no-useless-return"?: TtscLintRuleSetting;

  /**
   * Reject runtime `var` declarations; ambient declarations describe existing
   * bindings and are exempt, including declarations inherited from ambient
   * global, namespace and module contexts.
   *
   * Use `let` for mutable bindings and `const` for immutable ones. Automatic
   * replacement with `let` requires local or module ownership and no possible
   * direct eval observation, including erased TypeScript assertions, scope
   * escape, redeclaration, TDZ or loop capture. A use in a function declaration
   * that can run before the variable has its value counts as TDZ.
   *
   * @reference https://eslint.org/docs/latest/rules/no-var
   */
  "no-var"?: TtscLintRuleSetting;

  /**
   * Reject `with (...)` statements.
   *
   * `with` is forbidden in strict mode (and therefore in modules), defeats
   * lexical scoping, and blocks engine optimization.
   *
   * @reference https://eslint.org/docs/latest/rules/no-with
   */
  "no-with"?: TtscLintRuleSetting;

  /**
   * Reject `{ foo: foo }` and similar object-literal shorthand candidates in
   * favor of `{ foo }`. Autofixable except for comment loss, which is offered
   * as a suggestion. The colon-form `__proto__` prototype setter is excluded.
   *
   * The method `{ foo() {} }` is preferred to `{ foo: function () {} }`, but
   * only as a suggestion, because `new` cannot call a method.
   *
   * @reference https://eslint.org/docs/latest/rules/object-shorthand
   */
  "object-shorthand"?: TtscLintRuleSetting;

  /**
   * Prefer compound assignment (`x += y`) over the long form (`x = x + y`)
   * where the two are equivalent.
   *
   * @reference https://eslint.org/docs/latest/rules/operator-assignment
   */
  "operator-assignment"?: TtscLintRuleSetting;

  /**
   * Reject `function() { ... }` expressions passed as callback arguments —
   * prefer the arrow form.
   *
   * A function that reads its own `this`, `arguments`, `new.target` or name is
   * left alone, because an arrow has none of them.
   *
   * @reference https://eslint.org/docs/latest/rules/prefer-arrow-callback
   */
  "prefer-arrow-callback"?: TtscLintRuleSetting;

  /**
   * Require `const` for lexical bindings that are never reassigned after their
   * initial value is established. Declaration-only and destructured bindings
   * follow ESLint's `ignoreReadBeforeAssign` and `destructuring` options.
   * Autofixable when one initialized declaration can safely change its shared
   * `let` keyword.
   *
   * @reference https://eslint.org/docs/latest/rules/prefer-const
   */
  "prefer-const"?: TtscLintRuleOptionsSetting<ITtscLintCorePreferConstRuleOptions>;

  /**
   * Reject single-property and single-index variable declarations and
   * assignments (`const a = obj.a`, `x = arr[0]`) that destructuring would
   * replace verbatim.
   *
   * Unlike upstream, a string key (`obj["a"]`) and a member of a call result
   * (`load().a`) are accepted.
   *
   * @reference https://eslint.org/docs/latest/rules/prefer-destructuring
   */
  "prefer-destructuring"?: TtscLintRuleSetting;

  /**
   * Prefer the `**` operator over `Math.pow(base, exp)`.
   *
   * @reference https://eslint.org/docs/latest/rules/prefer-exponentiation-operator
   */
  "prefer-exponentiation-operator"?: TtscLintRuleSetting;

  /**
   * Prefer `for..of` over a traditional `for (let i = 0; i < arr.length; i++)`
   * loop when the body uses the index only to read elements of that array.
   *
   * @reference https://typescript-eslint.io/rules/prefer-for-of
   */
  "prefer-for-of"?: TtscLintRuleSetting;

  /**
   * Prefer `Object.hasOwn(obj, key)` over
   * `Object.prototype.hasOwnProperty.call(obj, key)`, and over the same call
   * through `Object.hasOwnProperty` or `{}.hasOwnProperty`.
   *
   * The new helper is shorter, less error-prone, and matches the form linters
   * elsewhere recommend.
   *
   * @reference https://eslint.org/docs/latest/rules/prefer-object-has-own
   */
  "prefer-object-has-own"?: TtscLintRuleSetting;

  /**
   * Prefer object-spread `{ ...a, ...b }` over `Object.assign({}, a, b)`.
   *
   * Fires when the first argument is an object literal, also when it is the
   * only one. A call that changes an existing object, `Object.assign(target,
   * a)`, is left alone, as are a call with a spread argument, one with a getter
   * or a setter in a literal and one that copies a literal with a `__proto__`.
   *
   * @reference https://eslint.org/docs/latest/rules/prefer-object-spread
   */
  "prefer-object-spread"?: TtscLintRuleSetting;

  /**
   * Reject every unnamed capturing group `(...)` of a regex literal or of a
   * text given to `RegExp` — prefer named groups `(?<name>...)`.
   *
   * @reference https://eslint.org/docs/latest/rules/prefer-named-capture-group
   */
  "prefer-named-capture-group"?: TtscLintRuleSetting;

  /**
   * Prefer ES2015+ numeric literal forms (`0b…`, `0o…`, `0x…`) over
   * `parseInt(string, 2 | 8 | 16)`. The literal form is shorter, type- safe at
   * lint time, and not subject to runtime radix mismatches.
   *
   * @reference https://eslint.org/docs/latest/rules/prefer-numeric-literals
   */
  "prefer-numeric-literals"?: TtscLintRuleSetting;

  /**
   * Reject reading from `arguments` in a non-arrow function body — prefer the
   * ES2015 rest-parameter form `(...args)`, which declares the variadic
   * contract on the signature and yields a real array.
   *
   * Named members such as `arguments.length` stay allowed.
   *
   * @reference https://eslint.org/docs/latest/rules/prefer-rest-params
   */
  "prefer-rest-params"?: TtscLintRuleSetting;

  /**
   * Prefer spread arguments `f(...args)` over `f.apply(null, args)`.
   *
   * Only flags `apply` calls whose `this` argument is provably the same
   * receiver (or `null` / `undefined`); calls that genuinely rebind `this` are
   * left alone.
   *
   * @reference https://eslint.org/docs/latest/rules/prefer-spread
   */
  "prefer-spread"?: TtscLintRuleSetting;

  /**
   * Prefer template literals over string concatenation when any operand is
   * non-literal. The autofix keeps the escapes of the strings as written.
   *
   * @reference https://eslint.org/docs/latest/rules/prefer-template
   */
  "prefer-template"?: TtscLintRuleSetting;

  /**
   * Require an explicit radix argument for `parseInt(str, radix)`. A radix
   * written as a literal must be an integer from 2 to 36.
   *
   * An explicit radix states the intended base without relying on parseInt's
   * decimal/hex prefix inference.
   *
   * @reference https://eslint.org/docs/latest/rules/radix
   */
  radix?: TtscLintRuleSetting;

  /**
   * Require generator functions to contain at least one `yield`. A `yield`-less
   * generator is almost always a typo.
   *
   * @reference https://eslint.org/docs/latest/rules/require-yield
   */
  "require-yield"?: TtscLintRuleSetting;

  /**
   * Reject import specifiers within a single `import` declaration that aren't
   * alphabetically sorted.
   *
   * @reference https://eslint.org/docs/latest/rules/sort-imports
   */
  "sort-imports"?: TtscLintRuleSetting;

  /**
   * Reject object-literal property keys that aren't alphabetically sorted.
   *
   * A spread starts a new order. A computed key takes part when it is a literal
   * and is skipped otherwise.
   *
   * @reference https://eslint.org/docs/latest/rules/sort-keys
   */
  "sort-keys"?: TtscLintRuleSetting;

  /**
   * Reject equality or ordering comparisons against `NaN` or `Number.NaN`, also
   * as `switch (NaN)` and `case NaN`; use `Number.isNaN` / `isNaN` instead.
   * `valid-typeof` separately checks the string vocabulary of `typeof`
   * comparisons.
   *
   * @reference https://eslint.org/docs/latest/rules/use-isnan
   */
  "use-isnan"?: TtscLintRuleSetting;

  /**
   * Require a string compared with `typeof`, on either side, to be one of the
   * documented strings, catching spellings such as `"undefiend"`. A comparison
   * with the bare `undefined` is reported too.
   *
   * Only equality comparisons are checked.
   *
   * @reference https://eslint.org/docs/latest/rules/valid-typeof
   */
  "valid-typeof"?: TtscLintRuleSetting;

  /**
   * Require `var` declarations to be hoisted to the top of their scope by hand,
   * mirroring how the engine treats them.
   *
   * Has no effect when `no-var` forbids `var` altogether. A `declare var` is
   * accepted.
   *
   * @reference https://eslint.org/docs/latest/rules/vars-on-top
   */
  "vars-on-top"?: TtscLintRuleSetting;

  /**
   * Reject Yoda-style comparisons (`if (42 === x)`); use `if (x === 42)` so the
   * variable comes first.
   *
   * @reference https://eslint.org/docs/latest/rules/yoda
   */
  yoda?: TtscLintRuleSetting;
}
