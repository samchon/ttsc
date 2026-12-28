import type {
  TtscLintRuleOptionsSetting,
  TtscLintRuleSetting,
} from "../TtscLintRuleSetting";
import type {
  ITtscLintTypeScriptBanTsCommentRuleOptions,
  ITtscLintTypeScriptNoConfusingVoidExpressionRuleOptions,
  ITtscLintTypeScriptNoFloatingPromisesRuleOptions,
  ITtscLintTypeScriptNoMisusedPromisesRuleOptions,
  ITtscLintTypeScriptNoMisusedSpreadRuleOptions,
  ITtscLintTypeScriptNoRestrictedTypesRuleOptions,
  ITtscLintTypeScriptSwitchExhaustivenessCheckRuleOptions,
  TtscLintTypeScriptConsistentGenericConstructorsSide,
} from "./ITtscLintTypeScriptRuleOptions";

/**
 * TypeScript-only rules and `@typescript-eslint` plugin equivalents, exposed
 * under the `typescript/*` namespace.
 *
 * This family includes TypeScript syntax policies (interfaces, `enum`,
 * `namespace`, assertions and type-only imports), checker-based policies and
 * TypeScript-aware extensions of generic source rules. Some extend a core
 * ESLint policy, such as `require-await`, with type information.
 *
 * Generic JS/TS rules (such as `eqeqeq`, `no-console`) stay unnamespaced in
 * {@link ITtscLintCoreRules}.
 *
 * This family deliberately mirrors `typescript-eslint`'s rule ids but **only**
 * under the `typescript/*` prefix — `@ttsc/lint` does not accept legacy bare
 * names or `@typescript-eslint/*` aliases for these rules.
 *
 * @reference https://typescript-eslint.io/rules/
 *
 * @evidence contracts/common.md#principled-implementation Explicit typescript keys preserve severity-only settings and dedicated object-option shapes, so checker-oriented policies remain distinct from bare core identities.
 * @evidence contracts/common.md#clear-and-simple-design One namespace groups TypeScript-specific policies while shared setting aliases and separate options interfaces avoid duplicating configuration representation.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Supported typescript identities are declared directly; legacy aliases and arbitrary built-in option payloads are not added to satisfy individual consumers.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains namespace and checker boundaries, while member comments state implemented subsets and fix effects; paragraphs and member spacing follow documentation guidance.
 */
export interface ITtscLintTypeScriptRules {
  /**
   * Require overload declarations for the same member to be written adjacently.
   *
   * Splitting overloads with other members hides the full signature set from
   * readers and tools.
   *
   * @reference https://typescript-eslint.io/rules/adjacent-overload-signatures
   */
  "typescript/adjacent-overload-signatures"?: TtscLintRuleSetting;

  /**
   * Enforce one consistent spelling of array types.
   *
   * By default the rule prefers `T[]` / `readonly T[]` over `Array<T>` /
   * `ReadonlyArray<T>` and `Readonly<T[]>`, matching `@typescript-eslint`'s
   * `array-type` default.
   *
   * @reference https://typescript-eslint.io/rules/array-type
   */
  "typescript/array-type"?: TtscLintRuleSetting;

  /**
   * Reject non-awaitable ordinary `await` operands and native Promise
   * aggregator members.
   *
   * Also reject sync-only `for await...of` and `await using` constructs.
   *
   * Type-aware. The Checker resolves Promise and well-known-symbol protocols,
   * including each Promise aggregator input's synchronous iterator yield type.
   * Ordinary `await` findings offer an opt-in editor suggestion, while
   * automatic fix and fix-all paths leave the source unchanged.
   *
   * @reference https://typescript-eslint.io/rules/await-thenable
   */
  "typescript/await-thenable"?: TtscLintRuleSetting;

  /**
   * Reject `@ts-<directive>` comments, or require them to carry a description.
   *
   * With the upstream recommended defaults, `@ts-ignore` and `@ts-nocheck` are
   * reported, `@ts-check` is allowed, and `@ts-expect-error` is allowed when
   * followed by a description of at least three characters. Each directive is
   * individually configurable as `boolean`, `"allow-with-description"`, or `{
   * descriptionFormat }`, with `minimumDescriptionLength` governing the
   * description-required forms. Banned `@ts-ignore` findings offer replacement
   * with `@ts-expect-error` only as an opt-in editor suggestion.
   *
   * @reference https://typescript-eslint.io/rules/ban-ts-comment
   */
  "typescript/ban-ts-comment"?: TtscLintRuleOptionsSetting<ITtscLintTypeScriptBanTsCommentRuleOptions>;

  /**
   * Reject `// tslint:disable` and related TSLint directive comments left
   * behind from the legacy TSLint era.
   *
   * @reference https://typescript-eslint.io/rules/ban-tslint-comment
   */
  "typescript/ban-tslint-comment"?: TtscLintRuleSetting;

  /**
   * Prefer a `readonly` field over a `get` accessor whose body is a single
   * `return <literal>;`. The getter form re-runs the body on every read and
   * obscures that the value is fixed; a readonly field is shorter, narrows to
   * the literal type, and signals "this is a constant" at the call site. Retain
   * the getter's instance or static ownership when choosing the field. Skipped
   * when the class also declares a `set` accessor for the same member name —
   * the setter's side effects cannot be reproduced by a field — and when the
   * getter has `override`, because a field cannot override an accessor.
   *
   * Unlike upstream, a negative number (`-1`) counts as a literal, because it
   * has a literal type as well.
   *
   * @reference https://typescript-eslint.io/rules/class-literal-property-style
   */
  "typescript/class-literal-property-style"?: TtscLintRuleSetting;

  /**
   * Prefer `Record<K, V>` over `{ [key: K]: V }` when an object type or an
   * interface has a single index signature and no other members, and over a
   * mapped type that does not read its key. A type that refers to itself is
   * accepted, because `type A = Record<string, A>` is an error. So are an
   * interface that extends or merges with another type and a mapped type over
   * `keyof T`.
   *
   * @reference https://typescript-eslint.io/rules/consistent-indexed-object-style
   */
  "typescript/consistent-indexed-object-style"?: TtscLintRuleSetting;

  /**
   * Prefer the `as` form of type assertions over the angle-bracket form
   * `<T>expr`, which is ambiguous inside JSX.
   *
   * @reference https://typescript-eslint.io/rules/consistent-type-assertions
   */
  "typescript/consistent-type-assertions"?: TtscLintRuleSetting;

  /**
   * Require the type arguments of a new object on one side: at the constructor,
   * as in `const a = new Map<K, V>()`, or with the option `"type-annotation"`
   * in the annotation, as in `const a: Map<K, V> = new Map()`.
   *
   * The rule reads variables, properties, and the parameters of functions other
   * than arrow functions. Arguments on both sides pass, and so does an
   * annotation with another name, such as `ReadonlyMap<K, V>`. The annotation
   * of a typed array stays.
   *
   * The fix moves the arguments. With the compiler option
   * `isolatedDeclarations`, nothing is reported in favor of the constructor.
   *
   * @reference https://typescript-eslint.io/rules/consistent-generic-constructors
   */
  "typescript/consistent-generic-constructors"?: TtscLintRuleOptionsSetting<TtscLintTypeScriptConsistentGenericConstructorsSide>;

  /**
   * Prefer an `interface` over a `type` alias whose whole type is an object
   * literal type. The rule takes no option to prefer `type`.
   *
   * @reference https://typescript-eslint.io/rules/consistent-type-definitions
   */
  "typescript/consistent-type-definitions"?: TtscLintRuleSetting;

  /**
   * Require exports of names that are only types to use `export type { ... }`
   * instead of the value form `export { ... }`. The type form has no runtime
   * cost and signals intent to the downstream import.
   *
   * Requires the Checker, which resolves names of the same file, imports,
   * re-exports and `export *` alike. A type beside a value in one export is
   * reported too. A name that does not resolve is accepted.
   *
   * @reference https://typescript-eslint.io/rules/consistent-type-exports
   */
  "typescript/consistent-type-exports"?: TtscLintRuleSetting;

  /**
   * Require imports that only reference types to use `import type {}` so the
   * import has no runtime cost.
   *
   * Default, namespace and named imports are read alike. A name used only as a
   * type beside a value in one import is reported too, and so is a type written
   * as `import("a").B`. An import that the file does not use or re-exports is
   * accepted. So is one with import attributes that holds only types, because a
   * type import may not have them.
   *
   * The rule does not read the compiler options, so two forms pass that
   * upstream decides by them. The type of a decorated signature counts as a
   * value, where upstream skips every import of a file that emits decorator
   * metadata. In a file with JSX, an import that may be the JSX factory passes:
   * `React`, a name without a written use, or one that qualifies a type, as `h`
   * in `h.JSX`.
   *
   * @reference https://typescript-eslint.io/rules/consistent-type-imports
   */
  "typescript/consistent-type-imports"?: TtscLintRuleSetting;

  /**
   * Require function and method declarations with bodies to carry an explicit
   * return-type annotation, including non-exported declarations. Implicit
   * return types let downstream consumers depend on inference details that can
   * shift with future edits; the explicit annotation pins the contract. A
   * method of an object literal whose type is written, and a function that only
   * returns a function with a written return type, are accepted.
   *
   * @reference https://typescript-eslint.io/rules/explicit-function-return-type
   */
  "typescript/explicit-function-return-type"?: TtscLintRuleSetting;

  /**
   * Require an explicit accessibility modifier (`public`, `private`, or
   * `protected`) on every class member declaration. Implicit public is
   * permitted by TypeScript but obscures intent — the modifier makes the
   * encapsulation contract self-documenting. Constructors and parameter
   * properties count as members. Members declared with the `#name` private-hash
   * form are exempt.
   *
   * @reference https://typescript-eslint.io/rules/explicit-member-accessibility
   */
  "typescript/explicit-member-accessibility"?: TtscLintRuleSetting;

  /**
   * Prefer a function-property signature (`f: () => void`) over a shorthand
   * method signature (`f(): void`) in interfaces and type literals so the
   * strict-function-types contravariance check applies.
   *
   * @reference https://typescript-eslint.io/rules/method-signature-style
   */
  "typescript/method-signature-style"?: TtscLintRuleSetting;

  /**
   * Reject `delete arr[i]` against array elements.
   *
   * `delete` leaves a hole; use `arr.splice` to shrink the array.
   *
   * Type-aware via the Checker. `delete target[key]` is spelled identically
   * whether the target is an array or a `Record` / index-signature object, and
   * on the latter it is the correct way to remove an entry, so only the
   * target's type separates the two.
   *
   * @reference https://typescript-eslint.io/rules/no-array-delete
   */
  "typescript/no-array-delete"?: TtscLintRuleSetting;

  /**
   * Prefer `for ... of` over `Array.prototype.forEach()`. The for-of form
   * supports early termination (`break`/`return`) and `await`, while `forEach`
   * swallows both.
   *
   * @reference https://github.com/sindresorhus/eslint-plugin-unicorn/blob/v64.0.0/docs/rules/no-array-for-each.md
   */
  "typescript/no-array-for-each"?: TtscLintRuleSetting;

  /**
   * Reject string-coercion contexts (`${x}`, `x + ""`, `String(x)`) where `x`
   * has a type whose `toString` resolves to the default
   * `Object.prototype.toString` and would print `"[object Object]"`.
   *
   * Type-aware via the Checker. Stringish primitives, `Date`, `Error`, arrays,
   * regexes, and any object that overrides `toString` or declares
   * `Symbol.toPrimitive` are safe. So is an own `valueOf` beside `+`. Plain
   * `{}` literals, `Record<...>` shapes, and structural interfaces with no
   * `toString` member are the ones that produce the useless default string.
   *
   * @reference https://typescript-eslint.io/rules/no-base-to-string
   */
  "typescript/no-base-to-string"?: TtscLintRuleSetting;

  /**
   * Reject classes without an instance member: those that are empty, hold only
   * static members, or hold nothing but a constructor. A namespace import or
   * plain functions are clearer than `class Util { static foo() {} }` — the
   * class adds indirection without providing instance behavior.
   *
   * A class that extends another one is accepted. Unlike upstream, so is one
   * that `implements` an interface, because its instances stand for that
   * interface.
   *
   * @reference https://typescript-eslint.io/rules/no-extraneous-class
   */
  "typescript/no-extraneous-class"?: TtscLintRuleSetting;

  /**
   * Reject non-null assertions placed where they visually merge with a
   * following operator — `a! == b` (reads as `!=`), `a! in b`, or `a!
   * instanceof B`.
   *
   * Wrap the assertion in parentheses (`(a!) == b`) or drop it entirely.
   *
   * @reference https://typescript-eslint.io/rules/no-confusing-non-null-assertion
   */
  "typescript/no-confusing-non-null-assertion"?: TtscLintRuleSetting;

  /**
   * Reject a call, a tagged template or an `await` of type `void` or
   * `undefined` where its value is taken: an initializer, an argument, the
   * operand of `void`, a `return`, the body of a short arrow function.
   *
   * Such an expression may stand as a statement and before a comma, and there
   * also behind `&&`, `||` or `??` and in a branch of a ternary.
   *
   * Type-aware via the Checker. The fix gives a short arrow function a block
   * and takes the value out of a `return`. It is withheld when another value
   * may be returned and when it would lose a comment.
   *
   * @reference https://typescript-eslint.io/rules/no-confusing-void-expression
   */
  "typescript/no-confusing-void-expression"?: TtscLintRuleOptionsSetting<ITtscLintTypeScriptNoConfusingVoidExpressionRuleOptions>;

  /**
   * Reject references to declarations marked `@deprecated` in their JSDoc.
   *
   * Type-aware via the Checker. The rule resolves the symbol at each
   * identifier, property access, call, `new`, `super()`, JSX tag, or
   * destructured name, follows its imports, and reports the reference with the
   * reason the tag gives. A key of an object literal or a JSX attribute names a
   * property of the type that takes it, and a key in brackets is read when it
   * is a literal. An assignment pattern, as in `({ old } = box)`, reads the
   * value it takes apart.
   *
   * A call is judged by the overload it resolves to, and a function that is
   * only named by all of its overloads. The names of import and export
   * specifiers and the declaration itself are skipped.
   *
   * @reference https://typescript-eslint.io/rules/no-deprecated
   */
  "typescript/no-deprecated"?: TtscLintRuleSetting;

  /**
   * Reject `enum` declarations whose members share the same literal value.
   *
   * Reverse lookup (`E[E.X]`) returns whichever member is listed last, so
   * duplicates almost always reflect a copy-paste mistake.
   *
   * @reference https://typescript-eslint.io/rules/no-duplicate-enum-values
   */
  "typescript/no-duplicate-enum-values"?: TtscLintRuleSetting;

  /**
   * Reject computed bracket-key `delete` expressions (`delete obj[x]`) where
   * `x` is no string or number literal, since these escape type tracking. A
   * template literal counts as computed.
   *
   * @reference https://typescript-eslint.io/rules/no-dynamic-delete
   */
  "typescript/no-dynamic-delete"?: TtscLintRuleSetting;

  /**
   * Reject empty `interface` declarations. One that extends several types is
   * accepted, because it joins them under a name.
   *
   * An empty interface with no base type accepts any non-nullish value, like
   * `{}`. It does not restrict values to objects and does not admit nullish
   * values as `unknown` does.
   *
   * @reference https://typescript-eslint.io/rules/no-empty-interface
   */
  "typescript/no-empty-interface"?: TtscLintRuleSetting;

  /**
   * Reject `{}` as a type annotation.
   *
   * `{}` matches every non-nullish value and is almost never intended; use
   * `Record<string, unknown>` for a generic object, or `object` for any
   * non-primitive. `T & {}` is accepted, because it takes `null` and
   * `undefined` out of `T`.
   *
   * @reference https://typescript-eslint.io/rules/no-empty-object-type
   */
  "typescript/no-empty-object-type"?: TtscLintRuleSetting;

  /**
   * Reject `any` type annotations.
   *
   * Typically configured as `"warning"` during incremental migrations.
   *
   * @reference https://typescript-eslint.io/rules/no-explicit-any
   */
  "typescript/no-explicit-any"?: TtscLintRuleSetting;

  /**
   * Reject `x!!` — chained non-null assertions where the inner one already
   * removes nullability — and `x!?.y`, where `?.` admits what the assertion
   * denies. Autofixable: drops the extra `!`.
   *
   * @reference https://typescript-eslint.io/rules/no-extra-non-null-assertion
   */
  "typescript/no-extra-non-null-assertion"?: TtscLintRuleSetting;

  /**
   * Reject Promise-typed expressions whose result is discarded — most often a
   * bare `getPromise();` expression statement.
   *
   * Type-aware via the Checker. A floating promise loses its rejection channel
   * and runs out of order with surrounding code. Acceptable sinks are `await`,
   * callable rejection handlers, assignment, the `void` operator by default,
   * and `return`. A `.finally(...)` call is clean only when its receiver was
   * already handled.
   *
   * @reference https://typescript-eslint.io/rules/no-floating-promises
   */
  "typescript/no-floating-promises"?: TtscLintRuleOptionsSetting<ITtscLintTypeScriptNoFloatingPromisesRuleOptions>;

  /**
   * Reject `for (const k in arr)` where `arr` is statically typed as an array,
   * a tuple or another list with numeric keys and a `length`, such as a typed
   * array, `arguments` or a string.
   *
   * Type-aware via the Checker. `for...in` iterates enumerable property names
   * (yielded as strings, including any inherited or custom-added members), not
   * array values or numeric indices — almost always a mistake for `for...of`,
   * `Array#forEach`, or an indexed `for` loop.
   *
   * @reference https://typescript-eslint.io/rules/no-for-in-array
   */
  "typescript/no-for-in-array"?: TtscLintRuleSetting;

  /**
   * Report an import whose every named specifier has an inline `type` modifier,
   * and hoist the modifiers into one top-level `import type {}`. An import with
   * a default binding is accepted. Autofixable, unless an import attribute
   * other than a lone `resolution-mode` forbids `import type`.
   *
   * @reference https://typescript-eslint.io/rules/no-import-type-side-effects
   */
  "typescript/no-import-type-side-effects"?: TtscLintRuleSetting;

  /**
   * Reject explicit type annotations that TypeScript can already infer from the
   * initializer (`const x: number = 1`). Readonly and optional properties are
   * accepted, because they infer another type without their annotation.
   *
   * @reference https://typescript-eslint.io/rules/no-inferrable-types
   */
  "typescript/no-inferrable-types"?: TtscLintRuleSetting;

  /**
   * Reject `void` used as anything other than a return type or a type argument.
   * `void` in a union (`string | void`) or as the type of a variable, parameter
   * or property is almost always a confusion with `undefined`.
   *
   * The type argument of a call, `f<void>()`, is reported. A union may hold
   * `void` beside `never` and generics of `void`, or as the return type of an
   * overload implementation.
   *
   * @reference https://typescript-eslint.io/rules/no-invalid-void-type
   */
  "typescript/no-invalid-void-type"?: TtscLintRuleSetting;

  /**
   * TypeScript-aware extension of `no-magic-numbers`. Reject a number or bigint
   * literal inside an expression. A literal type (`type N = 5`) is accepted,
   * and so is a value that has a name already: a constant, an enum member or a
   * property. `0`, `1` and `-1`, or their bigint forms, are accepted
   * everywhere.
   *
   * @reference https://typescript-eslint.io/rules/no-magic-numbers
   */
  "typescript/no-magic-numbers"?: TtscLintRuleSetting;

  /**
   * Reject `void X` where `X` is already statically typed `void` — the `void`
   * operator adds nothing because the operand already evaluates to `undefined`.
   * The operator is meaningful only on a value- returning expression that the
   * caller wants to discard.
   *
   * Type-aware — the Checker decides whether the operand carries the `void`
   * type. The upstream `checkNever` option is left at its default of `false`:
   * only `void`-typed operands trigger, `never` does not.
   *
   * @reference https://typescript-eslint.io/rules/no-meaningless-void-operator
   */
  "typescript/no-meaningless-void-operator"?: TtscLintRuleSetting;

  /**
   * Reject signatures that fake a constructor or an instance `new` method —
   * `interface I { new (): I }` (TypeScript treats this as the type of `new
   * I()` regardless of intent), `interface I { constructor(): void }` and
   * `class C { new(): C }` without a body.
   *
   * Use a separate construct signature on a factory type when the intent is
   * "anything callable with `new`".
   *
   * @reference https://typescript-eslint.io/rules/no-misused-new
   */
  "typescript/no-misused-new"?: TtscLintRuleSetting;

  /**
   * Reject Promise values supplied where a non-Promise was expected.
   *
   * Covers conditional and predicate positions, Promise object spreads,
   * synchronous disposal, and Promise-returning functions in void-return
   * argument, JSX, inherited-method, property, return, and variable contexts.
   *
   * @reference https://typescript-eslint.io/rules/no-misused-promises
   */
  "typescript/no-misused-promises"?: TtscLintRuleOptionsSetting<ITtscLintTypeScriptNoMisusedPromisesRuleOptions>;

  /**
   * Reject a spread that copies something other than its value.
   *
   * In an array literal and in the arguments of a call this is a string, which
   * falls apart into code points. In an object literal and in JSX attributes it
   * is a promise, a function without properties, a map, an array, any other
   * iterable, an instance of a class or a class.
   *
   * Type-aware via the Checker. One such part of a union or an intersection is
   * enough. The rule suggests `await` for a promise and `Object.fromEntries()`
   * for a map.
   *
   * @reference https://typescript-eslint.io/rules/no-misused-spread
   */
  "typescript/no-misused-spread"?: TtscLintRuleOptionsSetting<ITtscLintTypeScriptNoMisusedSpreadRuleOptions>;

  /**
   * Reject `enum`s that mix numeric and string members, which makes the
   * resulting type unsafe for reverse lookups. A member whose value the syntax
   * does not tell, such as `A = f()`, is left out. The declarations of one name
   * in one scope count as one `enum`.
   *
   * @reference https://typescript-eslint.io/rules/no-mixed-enums
   */
  "typescript/no-mixed-enums"?: TtscLintRuleSetting;

  /**
   * Reject `namespace` and `module Foo {}` declarations in `.ts` files,
   * `declare namespace` included.
   *
   * ES modules replace the legacy namespace concept; declaration files,
   * `declare module "name"` and `declare global` are accepted.
   *
   * @reference https://typescript-eslint.io/rules/no-namespace
   */
  "typescript/no-namespace"?: TtscLintRuleSetting;

  /**
   * Report non-null assertions on the left operand of `??`, as in `x! ?? y`.
   * The assertion changes static checking but inserts no runtime guard; the
   * fallback can still execute when the original value is nullish.
   *
   * @reference https://typescript-eslint.io/rules/no-non-null-asserted-nullish-coalescing
   */
  "typescript/no-non-null-asserted-nullish-coalescing"?: TtscLintRuleSetting;

  /**
   * Report non-null assertions applied to optional-chain results, such as
   * `x?.y!`. Optional chaining can produce undefined; the assertion suppresses
   * that static possibility without changing the runtime value. An assertion
   * inside a chain, as in `x?.y!.z`, is accepted.
   *
   * @reference https://typescript-eslint.io/rules/no-non-null-asserted-optional-chain
   */
  "typescript/no-non-null-asserted-optional-chain"?: TtscLintRuleSetting;

  /**
   * Reject postfix `!` non-null assertions altogether.
   *
   * The operator suppresses a real `null` / `undefined` possibility without
   * inserting a check; prefer a narrowing branch, optional chaining, or
   * refining the type at its source.
   *
   * @reference https://typescript-eslint.io/rules/no-non-null-assertion
   */
  "typescript/no-non-null-assertion"?: TtscLintRuleSetting;

  /**
   * Reject a member of a union or an intersection that has no effect, or that
   * leaves none to the others: `string | "a"` is `string`, `string | any` is
   * `any`, `string & "a"` is `"a"`, and `string[] | [string]` is `string[]`.
   *
   * Type-aware via the Checker, so an alias counts as what it stands for. The
   * rule knows `any`, `unknown`, `never`, the literals of a primitive type, and
   * the tuples of an array type. A name that cannot be resolved acts as `any`.
   *
   * `never` in the union that a function returns is accepted, because it tells
   * that the function may throw. A tuple in the constraint of a type parameter
   * is accepted too, because it makes the compiler infer a tuple.
   *
   * @reference https://typescript-eslint.io/rules/no-redundant-type-constituents
   */
  "typescript/no-redundant-type-constituents"?: TtscLintRuleSetting;

  /**
   * Reject the exact type spellings configured in the `types` map. The rule is
   * a no-op without options. Entries can carry a custom message, an automatic
   * replacement, and editor-only replacement suggestions.
   *
   * @reference https://typescript-eslint.io/rules/no-restricted-types
   */
  "typescript/no-restricted-types"?: TtscLintRuleOptionsSetting<ITtscLintTypeScriptNoRestrictedTypesRuleOptions>;

  /**
   * Reject `require(...)` calls and `import x = require(...)` declarations.
   *
   * Use ES module `import` syntax so the type-only / runtime-import distinction
   * is preserved and declaration shape stays consistent.
   *
   * @reference https://typescript-eslint.io/rules/no-require-imports
   */
  "typescript/no-require-imports"?: TtscLintRuleSetting;

  /**
   * Reject aliasing `this` to a local (`const self = this`, `that = this`,
   * destructuring `const { x } = this`).
   *
   * Arrow functions and `.bind(this)` make the workaround unnecessary; the
   * alias also breaks type narrowing on `this`. The upstream default accepts
   * the destructuring; this rule reports it.
   *
   * @reference https://typescript-eslint.io/rules/no-this-alias
   */
  "typescript/no-this-alias"?: TtscLintRuleSetting;

  /**
   * Reject direct comparison of a boolean-typed value with `true` / `false`
   * literals — `x === true` is just `x`, `x !== false` is just `x`. The literal
   * compare adds noise without changing the result whenever the non-literal
   * side is provably pure boolean.
   *
   * Type-aware via the Checker. Skipped when the value side carries `null` /
   * `undefined` — the literal compare is also stripping nullability there, and
   * the rewrite would lose information. Without `strictNullChecks` no type
   * tells that, so the rule reports nothing.
   *
   * @reference https://typescript-eslint.io/rules/no-unnecessary-boolean-literal-compare
   */
  "typescript/no-unnecessary-boolean-literal-compare"?: TtscLintRuleSetting;

  /**
   * Reject conditions whose static type proves the runtime truthiness is fixed
   * — `if ({})`, `if (null)`, `while ("")`, `0 && f()`. The conditional becomes
   * either dead code (the always-false arm) or unconditional execution (the
   * always-true arm); the explicit shape (`if (true)`, deleting the dead
   * branch, or widening the type) names the intent.
   *
   * Type-aware via the Checker. The rule stays silent on `any`, `unknown`,
   * plain `boolean`, plain `string`, plain `number`, unions that mix truthy and
   * falsy outcomes, and any other shape whose runtime truthiness is not
   * statically decidable — only the provably always-truthy / always-falsy
   * positions are flagged. An entry read through an array index or an index
   * signature may be absent, so it is never called always truthy. The literals
   * `true` and `false` are accepted. Without `strictNullChecks` any value may
   * be `null`, so only an object literal is reported.
   *
   * @reference https://typescript-eslint.io/rules/no-unnecessary-condition
   */
  "typescript/no-unnecessary-condition"?: TtscLintRuleSetting;

  /**
   * Reject `this.x = x` in a constructor body when `x` is already declared as a
   * parameter property — TypeScript performs the assignment automatically. The
   * logical assignments `&&=`, `||=` and `??=` count too. An assignment in a
   * loop or a function, or after another write, is accepted.
   *
   * @reference https://typescript-eslint.io/rules/no-unnecessary-parameter-property-assignment
   */
  "typescript/no-unnecessary-parameter-property-assignment"?: TtscLintRuleSetting;

  /**
   * Reject `Foo.Bar` references written inside `namespace Foo { ... }` or `enum
   * Foo { ..., X = Foo.Y, ... }` where the `Foo.` qualifier names the same
   * lexical scope the access lives in. Dropping the qualifier leaves the
   * identical binding lookup.
   *
   * Checker-based: declaration ancestry identifies enclosing namespaces and
   * enums, then resolved symbols must prove that the unqualified lookup reaches
   * the same exported member. Matching text alone does not establish identity.
   *
   * @reference https://typescript-eslint.io/rules/no-unnecessary-qualifier
   */
  "typescript/no-unnecessary-qualifier"?: TtscLintRuleSetting;

  /**
   * Reject template literals and interpolations that a plainer text can
   * replace: a lone `${name}` around a string-typed value, an interpolated
   * literal such as `a${"b"}` or `a${1}`, and a `abc` template without an
   * interpolation or an escaped backtick.
   *
   * Type-aware via the Checker. `undefined`, `Infinity`, `NaN` and a nested
   * template count as literals, and template types are judged the same way. An
   * interpolation with a comment, blanks before a line break and the template
   * of a tag are left alone. Unlike upstream, a plain template without an
   * interpolation is reported too.
   *
   * @reference https://typescript-eslint.io/rules/no-unnecessary-template-expression
   */
  "typescript/no-unnecessary-template-expression"?: TtscLintRuleSetting;

  /**
   * Reject `Foo<DefaultT>` calls where the supplied generic argument is the
   * same as the parameter's default — the argument adds nothing.
   *
   * Type-aware via the Checker. Walks the resolved type parameters of the
   * signature that a call, a tagged template or a JSX element selects, or of
   * the type that a reference names, and compares each explicit argument
   * against the parameter's declared default. Only the contiguous trailing run
   * of default-equal arguments is reported — TypeScript can only omit a suffix
   * of the type-argument list.
   *
   * @reference https://typescript-eslint.io/rules/no-unnecessary-type-arguments
   */
  "typescript/no-unnecessary-type-arguments"?: TtscLintRuleSetting;

  /**
   * Reject `x as T` and `<T>x` assertions whose target type is the same as
   * `x`'s already-known static type — the assertion adds nothing.
   *
   * Also rejects `x!` non-null assertions when `x` is already statically
   * non-nullable. The `as const` syntax is excluded because it produces a
   * strictly different type and is handled by the `prefer-as-const` rule.
   *
   * An assertion that gives its expression a type is accepted: `let mode = "on"
   * as "on"`, an object literal, or a call that infers its result from it. So
   * is `x!` on a variable that may be read before its first assignment.
   *
   * Type-aware via the Checker.
   *
   * @reference https://typescript-eslint.io/rules/no-unnecessary-type-assertion
   */
  "typescript/no-unnecessary-type-assertion"?: TtscLintRuleSetting;

  /**
   * Reject `<T extends unknown>` and similar constraints that match everything.
   * Autofixable: drops the constraint while retaining the disambiguating comma
   * required by single-parameter generic arrows in TSX, MTS, and CTS files.
   *
   * @reference https://typescript-eslint.io/rules/no-unnecessary-type-constraint
   */
  "typescript/no-unnecessary-type-constraint"?: TtscLintRuleSetting;

  /**
   * Reject passing an `any`-typed value into a parameter whose type is
   * concrete. The call still runs, but every static guarantee the function's
   * signature would otherwise enforce is silently dropped.
   *
   * Type-aware via the Checker. The rule compares each argument of a call,
   * `new` or tagged template with its parameter in the resolved signature.
   * `any` may flow into an `unknown` or `any` parameter. A nested `any` counts,
   * such as a `Set<any>` for a `Set<string>`, and so does a spread of `any`,
   * `any[]` or a tuple that holds one.
   *
   * @reference https://typescript-eslint.io/rules/no-unsafe-argument
   */
  "typescript/no-unsafe-argument"?: TtscLintRuleSetting;

  /**
   * Reject direct and nested `any` values escaping through assignment
   * boundaries. Covers annotated and inferred variables, reassignments,
   * defaults, class members, contextual properties, spreads, and
   * destructuring.
   *
   * Type-aware via the Checker. Matching generic references are compared
   * recursively with cycle protection. `any` may flow into `unknown`, including
   * a corresponding nested generic argument. The rule has no options.
   *
   * @reference https://typescript-eslint.io/rules/no-unsafe-assignment
   */
  "typescript/no-unsafe-assignment"?: TtscLintRuleSetting;

  /**
   * Reject calling a value whose static type is `any` or the library's
   * `Function`. The runtime call still happens, but the signature is unchecked
   * and the return type spreads `any` to every downstream use.
   *
   * Type-aware via the Checker. Visits plain calls, `new`, and tagged
   * templates. `unknown` is not flagged.
   *
   * @reference https://typescript-eslint.io/rules/no-unsafe-call
   */
  "typescript/no-unsafe-call"?: TtscLintRuleSetting;

  /**
   * Reject declaration merging between an `interface` and a `class` with the
   * same name.
   *
   * The interface grafts members onto the class type without forcing a runtime
   * implementation, so the class object lies about what it exposes.
   *
   * @reference https://typescript-eslint.io/rules/no-unsafe-declaration-merging
   */
  "typescript/no-unsafe-declaration-merging"?: TtscLintRuleSetting;

  /**
   * Reject comparisons between an enum-typed value and a plain `number` or
   * `string` of the same widened primitive: `==`, `===`, `!=`, `!==`, `<`,
   * `<=`, `>`, `>=`, and each `case` of a `switch`. The comparison silently
   * accepts unrelated enums and raw literals that happen to share the
   * underlying primitive.
   *
   * Type-aware via the Checker. The rule fires when one side carries an enum
   * type and the other is the widened primitive without naming the same enum;
   * comparisons against members of the same enum, and against `any` / `unknown`
   * / `never` (to keep generic helpers quiet), pass through. So does a value
   * that both sides declare, such as `0` for `value: Fruit | 0`.
   *
   * @reference https://typescript-eslint.io/rules/no-unsafe-enum-comparison
   */
  "typescript/no-unsafe-enum-comparison"?: TtscLintRuleSetting;

  /**
   * Reject the unsafe `Function` type, which matches every callable regardless
   * of signature.
   *
   * Declare the specific call signature instead.
   *
   * @reference https://typescript-eslint.io/rules/no-unsafe-function-type
   */
  "typescript/no-unsafe-function-type"?: TtscLintRuleSetting;

  /**
   * Reject property access on a receiver whose static type is `any`. The lookup
   * still resolves at runtime, but the property type is `any` and spreads
   * through the rest of the program.
   *
   * Type-aware via the Checker. Visits dot access and computed element access.
   * A chain such as `value.a.b` is reported once, at its first access, and a
   * computed key of type `any` is reported on the key. `unknown` is not
   * flagged.
   *
   * @reference https://typescript-eslint.io/rules/no-unsafe-member-access
   */
  "typescript/no-unsafe-member-access"?: TtscLintRuleSetting;

  /**
   * Reject returning `any` or `any[]` from a function that does not promise
   * `any`, `unknown` or `void`, or a list of `any` or `unknown`. The `any`
   * leaks past the type boundary and disables every downstream check on the
   * returned value.
   *
   * Type-aware via the Checker. The rule judges each `return` and each arrow
   * function without a block. The promised type is the annotated return type,
   * or that of the function type its place expects. A function with neither
   * would infer the `any`, so it is reported. A nested `any` counts, such as a
   * `Set<any>` for a `Set<string>`, and an async function is judged by what its
   * Promise holds.
   *
   * `unknown`-typed expressions pass through because they cannot be used
   * without further narrowing.
   *
   * @reference https://typescript-eslint.io/rules/no-unsafe-return
   */
  "typescript/no-unsafe-return"?: TtscLintRuleSetting;

  /**
   * Reject the unary `-` operator applied to an operand whose static type is
   * not number-like or bigint-like — `-x` silently coerces strings, objects,
   * and other shapes via `Number(x)` and almost always indicates a bug.
   *
   * Type-aware via the Checker. Operands of type `any`, `unknown` and `never`
   * are accepted, which keeps generic helpers quiet. Upstream rejects
   * `unknown`.
   *
   * @reference https://typescript-eslint.io/rules/no-unsafe-unary-minus
   */
  "typescript/no-unsafe-unary-minus"?: TtscLintRuleSetting;

  /**
   * TypeScript-aware extension of `no-useless-constructor` that tolerates a
   * constructor existing solely to expose parameter properties, to restrict or
   * reopen its accessibility, or to carry parameter decorators.
   *
   * @reference https://typescript-eslint.io/rules/no-useless-constructor
   */
  "typescript/no-useless-constructor"?: TtscLintRuleSetting;

  /**
   * Reject redundant `export {}` declarations in module files.
   *
   * The file is already a module via its other top-level `import` / `export`.
   * In an ambient module or namespace, `export {}` hides the declarations that
   * are not exported, so only another export list or assignment makes it
   * redundant.
   *
   * @reference https://typescript-eslint.io/rules/no-useless-empty-export
   */
  "typescript/no-useless-empty-export"?: TtscLintRuleSetting;

  /**
   * Reject the wrapper object types `String`, `Number`, `Boolean`, `Symbol`,
   * and `BigInt`.
   *
   * Autofixable to the corresponding primitive. `Object` stays detection-only
   * because it has slightly different semantics.
   *
   * @reference https://typescript-eslint.io/rules/no-wrapper-object-types
   */
  "typescript/no-wrapper-object-types"?: TtscLintRuleSetting;

  /**
   * Reject `x as Foo` and `<Foo>x` assertions whose target type is the
   * non-nullable version of `x`'s static type — replace with the shorter `x!`
   * non-null assertion.
   *
   * Type-aware via the Checker. Fires when the source expression's static type
   * is `Foo | null`, `Foo | undefined`, or `Foo | null | undefined`, and the
   * asserted type equals the non-nullable subset.
   *
   * @reference https://typescript-eslint.io/rules/non-nullable-type-assertion-style
   */
  "typescript/non-nullable-type-assertion-style"?: TtscLintRuleSetting;

  /**
   * Reject `throw X` where `X` is statically known not to derive from `Error` —
   * string literals, numbers, plain object literals, and the like.
   *
   * Type-aware via the Checker. Non-Error throws lose the stack trace and
   * confuse `instanceof` checks in the surrounding `catch`.
   *
   * @reference https://typescript-eslint.io/rules/only-throw-error
   */
  "typescript/only-throw-error"?: TtscLintRuleSetting;

  /**
   * Reject TypeScript parameter-property constructors (`constructor(public foo:
   * T)`) — prefer plain field declarations so the class shape is visible from
   * the member list instead of buried inside the constructor parameter list.
   *
   * AST-only — the trigger is a syntactic modifier (`public` / `private` /
   * `protected` / `readonly` / `override`) on a constructor parameter.
   *
   * @reference https://typescript-eslint.io/rules/parameter-properties
   */
  "typescript/parameter-properties"?: TtscLintRuleSetting;

  /**
   * Prefer `as const` over literal type assertions (`as "literal"`,
   * `<"literal">`) and matching literal type annotations on variable and
   * class-property declarations. Literals are compared by raw source spelling.
   * Assertions are autofixable. Annotation findings expose an editor quick fix
   * that removes the annotation and appends `as const`; `ttsc fix` never
   * applies that suggestion automatically.
   *
   * @reference https://typescript-eslint.io/rules/prefer-as-const
   */
  "typescript/prefer-as-const"?: TtscLintRuleSetting;

  /**
   * Require every `enum` member to have an explicit initializer.
   *
   * Implicit auto-increment is fine for novelty enums but dangerous once a
   * value gets persisted.
   *
   * @reference https://typescript-eslint.io/rules/prefer-enum-initializers
   */
  "typescript/prefer-enum-initializers"?: TtscLintRuleSetting;

  /**
   * Prefer `arr.find(predicate)` over `arr.filter(predicate)[0]` and
   * `arr.filter(predicate).at(0)`.
   *
   * Type-aware via the Checker. Fires only when the receiver of `filter` is
   * provably an array or tuple. `find` short-circuits on the first match
   * instead of materializing the whole filtered array, so it expresses the "get
   * me the first match" intent more directly. This rule does not measure
   * runtime performance. Non-zero index accesses (`[1]`, `.at(1)`, ...) and
   * writes (`filter(f)[0] = x`) are intentionally skipped because `find` cannot
   * express them. So is a project whose `lib` declares no `find`.
   *
   * @reference https://typescript-eslint.io/rules/prefer-find
   */
  "typescript/prefer-find"?: TtscLintRuleSetting;

  /**
   * Prefer a function type over an interface or an object type literal that
   * declares only a single call or construct signature — the function type is
   * shorter and composes better with structural typing. A signature without a
   * return type is accepted.
   *
   * Unlike upstream, an interface that merges with another declaration of its
   * name is accepted, because a type alias cannot merge.
   *
   * @reference https://typescript-eslint.io/rules/prefer-function-type
   */
  "typescript/prefer-function-type"?: TtscLintRuleSetting;

  /**
   * Prefer `array.includes(x)` over `array.indexOf(x) !== -1` (and the matching
   * `=== -1`, `>= 0`, `< 0`, `> -1` shapes), and `text.includes("abc")` over
   * `/abc/.test(text)`.
   *
   * Type-aware via the Checker. Fires only when the receiver of `indexOf` has
   * an `includes` with the same parameters under the `lib` of the project, as
   * arrays, tuples, typed arrays and strings do. A test is reported when its
   * pattern is one fixed text without the flags `i`, `g` and `y`, and its
   * argument is a string. The `includes`-style call states the intent directly
   * and avoids the sentinel-vs-position confusion that comes with comparing an
   * `indexOf` return value against `-1`.
   *
   * @reference https://typescript-eslint.io/rules/prefer-includes
   */
  "typescript/prefer-includes"?: TtscLintRuleSetting;

  /**
   * Prefer literal initializers (`= 0`, `= "FOO"`) for enum members over
   * computed expressions, so the value is decidable at compile time.
   *
   * @reference https://typescript-eslint.io/rules/prefer-literal-enum-member
   */
  "typescript/prefer-literal-enum-member"?: TtscLintRuleSetting;

  /**
   * Prefer the `namespace` keyword over the legacy `module Foo {}` form.
   * Autofixable.
   *
   * @reference https://typescript-eslint.io/rules/prefer-namespace-keyword
   */
  "typescript/prefer-namespace-keyword"?: TtscLintRuleSetting;

  /**
   * Prefer `??` over `||` (and `??=` over `||=`, and `??` over the ternary `x ?
   * x : y`) when the intent is to default `null` / `undefined`.
   *
   * `||` short-circuits on every falsy value (0, "", false, NaN), so "default
   * this if missing" silently coerces legitimate zeros and empty strings.
   *
   * Type-aware via the Checker. Fires only when the tested value may be `null`
   * or `undefined`, so `a > 1 || b > 1` passes. A project without
   * `strictNullChecks` gets no findings, because its types do not tell. A chain
   * whose result only counts as true or false (`if (a || b)`, `!(a || b)`,
   * ternary condition, etc.) is skipped.
   *
   * @reference https://typescript-eslint.io/rules/prefer-nullish-coalescing
   */
  "typescript/prefer-nullish-coalescing"?: TtscLintRuleSetting;

  /**
   * Prefer an optional chain (`a?.b?.c`) over chained boolean guards such as `a
   * && a.b && a.b.c` or `a != null && a.b`.
   *
   * The optional-chain form is shorter and short-circuits to `undefined`
   * instead of the leftmost falsy value, which is almost always the intent when
   * guarding a property or element access against a nullish base. AST-only: the
   * rule fires when the right-hand chain reads a member of the same reference
   * that the left side guards, and skips chains that cross a call expression
   * with arguments.
   *
   * @reference https://typescript-eslint.io/rules/prefer-optional-chain
   */
  "typescript/prefer-optional-chain"?: TtscLintRuleSetting;

  /**
   * Reject `Promise.reject(value)` where `value` is statically known not to
   * derive from `Error` — string literals, numbers, plain object literals, and
   * the like.
   *
   * Type-aware via the Checker. Mirrors `typescript/only-throw-error` for the
   * rejection side of the promise contract: a non-Error rejection loses the
   * structured stack trace and breaks downstream `instanceof Error` checks in
   * `.catch(...)` / `try { await … } catch (err)` handlers. Covers
   * `Promise.reject(arg)`, `<promise>.reject(arg)` on a Promise-typed receiver,
   * and `reject(arg)` calls bound to the second parameter of a `new Promise((_,
   * reject) => …)` executor. Without an argument the reason is `undefined`,
   * which is reported too. `any` and `unknown` are accepted, which upstream
   * does only by `allowThrowingAny` and `allowThrowingUnknown`.
   *
   * @reference https://typescript-eslint.io/rules/prefer-promise-reject-errors
   */
  "typescript/prefer-promise-reject-errors"?: TtscLintRuleSetting;

  /**
   * Reject private class fields that could carry `readonly`.
   *
   * Requires the Checker. Reports `private` or `#name` fields and private
   * parameter properties without resolved reassignment in their source file
   * outside the constructor. Assignments, updates, destructuring and nested
   * callbacks use member declaration identity, so aliases and equally named
   * fields of other classes remain distinct. Mutating an object stored in a
   * field does not replace that field. A field that nothing assigns, an
   * `accessor` field, and an initialized field without an annotation that the
   * constructor assigns again are accepted.
   *
   * Dynamic indexed writes conservatively retain the receiver's resolved
   * properties. Reflective and `any`-typed mutation are outside this analysis;
   * the diagnostic states its source boundary and offers no automatic edit.
   *
   * @reference https://typescript-eslint.io/rules/prefer-readonly
   */
  "typescript/prefer-readonly"?: TtscLintRuleSetting;

  /**
   * Prefer `arr.reduce<T>(callback, initial)` over the assertion-on-
   * initial-value pattern `arr.reduce(callback, initial as T)`.
   *
   * Type-aware via the Checker. The accumulator type bound through a call-site
   * type parameter constrains the callback's accumulator parameter directly; an
   * `as` on the seed only widens the runtime value and lets the callback infer
   * the accumulator's parameter type from the seed's widened literal shape
   * instead. The rule fires only when the `.reduce` receiver is provably an
   * array or tuple, the call has no existing type arguments, and the second
   * argument is an `as` or angle-bracket type assertion. An assertion that the
   * seed needs, such as `{} as Settings` with required properties, passes.
   *
   * @reference https://typescript-eslint.io/rules/prefer-reduce-type-parameter
   */
  "typescript/prefer-reduce-type-parameter"?: TtscLintRuleSetting;

  /**
   * Prefer `re.exec(str)` over `str.match(re)` when the regex has no `g` flag.
   *
   * Type-aware via the Checker. Both shapes return the same `RegExpExecArray |
   * null` for first-match queries, but `String#match` silently switches to
   * "every match" the moment the regex gains the `g` flag — a typo at the regex
   * literal changes the call's return shape from `[fullMatch, ...captures]` to
   * a flat `string[]` of matches. The native check requires a checker-confirmed
   * string receiver and reads flags from a regex literal; non-literal arguments
   * (a `new RegExp(...)`, a variable holding `/.../`) are conservatively
   * skipped because static flag tracking would explode in scope.
   *
   * @reference https://typescript-eslint.io/rules/prefer-regexp-exec
   */
  "typescript/prefer-regexp-exec"?: TtscLintRuleSetting;

  /**
   * When an instance method always `return this`, declare its return type as
   * `this` instead of the enclosing class name so subclass call sites keep the
   * narrower receiver type and method-chaining stays polymorphic.
   *
   * Type-aware via the Checker. Fires only when the return-type annotation of a
   * method, or of an arrow function in a property, names the class and every
   * normal completion returns exactly `this`. Bare returns and reachable
   * fallthrough prevent a finding, unless the class stands in a union such as
   * `A | undefined`, which also admits returned values that are no instance.
   * Throws do not introduce another return value. Nested functions have their
   * own return boundary. Methods with no annotation, methods with at least one
   * non-`this` return, `async` methods, generators, constructors, accessors,
   * and static methods are skipped — each has return-shape semantics the `this`
   * rewrite does not preserve.
   *
   * @reference https://typescript-eslint.io/rules/prefer-return-this-type
   */
  "typescript/prefer-return-this-type"?: TtscLintRuleSetting;

  /**
   * Prefer `str.startsWith(prefix)` / `str.endsWith(suffix)` over the `indexOf`
   * / `lastIndexOf` and anchored-regex idioms — `str.indexOf(p) === 0`,
   * `str.indexOf(p, str.length - p.length) !== -1`, `str.lastIndexOf(p) ===
   * str.length - p.length`, `/^prefix/.test(str)`, and `/suffix$/.test(str)`.
   *
   * Type-aware via the Checker. Fires only when the string-position subject is
   * provably a `string`-like type, and only when the `lib` of the project
   * declares the methods. The dedicated methods state the intent directly and
   * avoid the off-by-one arithmetic and regex-anchor pitfalls of the older
   * shapes.
   *
   * @reference https://typescript-eslint.io/rules/prefer-string-starts-ends-with
   */
  "typescript/prefer-string-starts-ends-with"?: TtscLintRuleSetting;

  /**
   * Require functions whose return type is `Promise<T>` to be declared with the
   * `async` keyword.
   *
   * Type-aware via the Checker. An `async` function wraps a synchronous `throw`
   * into a rejected Promise so the caller's `await` / `.catch(...)` observes
   * it; the non-async equivalent throws synchronously and bypasses every
   * Promise-aware handler downstream. Marking the function `async` keeps the
   * rejection channel consistent with the declared return type. Overload
   * signatures, abstract methods, and declaration-merging hosts (functions with
   * no body) are skipped — there is no body to wrap. So are functions that
   * declare another return type, such as `PromiseLike<T>` or `Promise<T> | T`,
   * which the compiler rejects on an `async` function.
   *
   * @reference https://typescript-eslint.io/rules/promise-function-async
   */
  "typescript/promise-function-async"?: TtscLintRuleSetting;

  /**
   * Reject a `get` accessor whose declared return type cannot be assigned to
   * the parameter type of its companion `set` accessor in the same class,
   * interface or object type. The accessor pair presents a single conceptual
   * field to callers, so `obj.x = obj.x` should hold, but TypeScript lets the
   * two accessors carry independent annotations.
   *
   * Type-aware. A setter that accepts more than the getter returns passes. The
   * Checker decides assignability, so type aliases, generic parameters, and
   * unions count as what they mean.
   *
   * @reference https://typescript-eslint.io/rules/related-getter-setter-pairs
   */
  "typescript/related-getter-setter-pairs"?: TtscLintRuleSetting;

  /**
   * Require `arr.sort()` and `arr.toSorted()` calls to pass an explicit
   * `compareFunction`.
   *
   * Without a comparator both methods coerce elements to strings and sort
   * lexically, so `[10, 2, 1].sort()` returns `[1, 10, 2]` — almost never the
   * intent. Type-aware via the Checker: only fires when the receiver is
   * provably an array or tuple, so user-defined methods named `sort` /
   * `toSorted` on non-array types do not trigger the rule. An array or a tuple
   * that holds nothing but strings passes.
   *
   * The Checker decides two cases that upstream leaves out: a list that may be
   * missing (`list?.sort()`) counts as a list, and a union of string arrays
   * counts as strings.
   *
   * @reference https://typescript-eslint.io/rules/require-array-sort-compare
   */
  "typescript/require-array-sort-compare"?: TtscLintRuleSetting;

  /**
   * Reject `async` functions that have no `await` expression and return no
   * promise.
   *
   * An async function with no `await` only inflates the return type to
   * `Promise<T>` without doing any asynchronous work; collapse it to a sync
   * function. A `for await` loop and an `await using` declaration count as an
   * await. An empty function is accepted, and so is an async generator that
   * yields a promise or delegates to an async iterable.
   *
   * Type-aware via the Checker, which upstream uses for the same purpose: a
   * function that returns a promise is accepted without an `await`, because
   * marking it `async` states the contract for callers and forwards the inner
   * promise rather than leaving a refactor artifact behind.
   *
   * @reference https://typescript-eslint.io/rules/require-await
   */
  "typescript/require-await"?: TtscLintRuleSetting;

  /**
   * Reject `+` and `+=` expressions whose operands are not both `number`, both
   * `string`, or both `bigint`.
   *
   * Type-aware via the Checker. `1 + "a"`, `null + 5`, and `obj + 1` are
   * silently coerced by the runtime — almost always a bug. Mixed
   * `number`/`string` concatenations are likewise rejected: the author should
   * convert explicitly with `String(x)` or use a template literal. An operand
   * of type `any`, `unknown` or `never` is accepted. The upstream defaults
   * accept `number` beside `string`, and a `string` beside a nullish, boolean
   * or `RegExp` value; this rule reports them.
   *
   * @reference https://typescript-eslint.io/rules/restrict-plus-operands
   */
  "typescript/restrict-plus-operands"?: TtscLintRuleSetting;

  /**
   * Reject template-literal interpolations whose expression carries a type that
   * does not stringify cleanly — `${obj}` prints `"[object Object]"`, `${null}`
   * prints `"null"`, and so on.
   *
   * Type-aware via the Checker. Each `${...}` span's type must be string-like,
   * number-like, bigint-like, or boolean-like, or an `Error`, `RegExp`, `URL`
   * or `URLSearchParams`, which print their content; `any`, `unknown`, and
   * `never` pass through to avoid false positives on generic helpers. The
   * upstream defaults also accept `null` and `undefined`, and reject `never`.
   * Every member of a union must stringify cleanly, and one part of an
   * intersection is enough, so a branded string passes. The values of a tagged
   * template are not converted and pass too.
   *
   * @reference https://typescript-eslint.io/rules/restrict-template-expressions
   */
  "typescript/restrict-template-expressions"?: TtscLintRuleSetting;

  /**
   * Require `return await promise` where the scopes around the `return` still
   * act on the result.
   *
   * That is inside a `try` block, inside a `catch` whose own `finally` follows,
   * and after a `using` or `await using` declaration of the same or an outer
   * scope. Without the `await`, those scopes end before the promise settles: a
   * rejection skips the `catch`, the `finally` runs too early, and the resource
   * is disposed while the promise still runs. A `finally` block, and a `catch`
   * without a `finally`, follow the statement around them. Only `async`
   * functions are read, since no other function can await.
   *
   * @reference https://typescript-eslint.io/rules/return-await
   */
  "typescript/return-await"?: TtscLintRuleSetting;

  /**
   * Require union and intersection type constituents to be listed in a
   * canonical group order — keyword primitives alphabetized first, named /
   * object references alphabetized next, `null` / `undefined` last. Two authors
   * writing the same set of values can otherwise disagree on the spelling, and
   * the canonical order eliminates that discussion from review.
   *
   * AST-only baseline: ordering is decided by syntactic group (keyword
   * primitive vs. named reference vs. nullish) and a within-group sort of the
   * source text that ignores case and compares digits as numbers. An
   * intersection inside a union is judged by itself.
   *
   * @reference https://typescript-eslint.io/rules/sort-type-constituents
   */
  "typescript/sort-type-constituents"?: TtscLintRuleSetting;

  /**
   * Reject non-boolean values used in a boolean context.
   *
   * Type-aware via the Checker. Fires when the test of an `if`, `while`, `do`,
   * `for`, or ternary, the operand of `!`, or the tested left side of `&&` /
   * `||` carries a type whose flags are not pure boolean. Numbers (`if (count)`
   * is truthy for any non-zero), strings (`""` is falsy), and nullable objects
   * (`if (obj)` conflates `null` / `undefined` with a present object) all
   * silently coerce in boolean position; an explicit comparison (`count !== 0`,
   * `str.length > 0`, `obj != null`) names the intent. A logical expression in
   * one of these tested positions is recursively checked on both sides. The
   * upstream defaults accept strings, numbers and nullable objects; this rule
   * reports them.
   *
   * @reference https://typescript-eslint.io/rules/strict-boolean-expressions
   */
  "typescript/strict-boolean-expressions"?: TtscLintRuleSetting;

  /**
   * Require every enumerable member of a discriminant to be covered by an
   * explicit `case`.
   *
   * Type-aware via the Checker. Singleton literals, literal unions, enums,
   * nullish members, bigint and boolean literals, unique symbols, constrained
   * generics, and literal pieces of intersections are enumerable. Open
   * primitive pieces remain unenumerated without hiding adjacent finite
   * members. Under the default options, a `default` clause does not replace
   * explicit finite-member coverage.
   *
   * @reference https://typescript-eslint.io/rules/switch-exhaustiveness-check
   */
  "typescript/switch-exhaustiveness-check"?: TtscLintRuleOptionsSetting<ITtscLintTypeScriptSwitchExhaustivenessCheckRuleOptions>;

  /**
   * Reject `/// <reference path="..." />`, `/// <reference types="" />`, and
   * `/// <reference lib="" />` directives.
   *
   * Replace with `import` (or `import type`) declarations and
   * `compilerOptions.types` in `tsconfig.json`.
   *
   * @reference https://typescript-eslint.io/rules/triple-slash-reference
   */
  "typescript/triple-slash-reference"?: TtscLintRuleSetting;

  /**
   * Reject referencing a class instance method as a value instead of calling it
   * (`obj.method` passed as a callback, aliased to a variable, or stored on
   * another object).
   *
   * Type-aware via the Checker. JavaScript methods are not bound to their
   * receiver — once extracted, `this` resolves to whatever the caller supplies
   * (usually `undefined` in strict mode or the host object the value lands on).
   * Destructuring (`const { method } = obj` or `({ method } = obj)`) and a
   * literal key (`obj["method"]`) are reported as well. A call, an assignment
   * target, the object of another access (`obj.method.bind(obj)`), a test, and
   * a comparison pass. Methods that declare `this: void` are exempt, and so are
   * static ones, whose constructor is stably bound.
   *
   * @reference https://typescript-eslint.io/rules/unbound-method
   */
  "typescript/unbound-method"?: TtscLintRuleSetting;

  /**
   * Require the callback parameter of `.catch(...)` and the second argument of
   * `.then(...)` to be typed `unknown`. A rest parameter may write it as
   * `[unknown]` or `unknown[]`. Where the argument chooses between functions,
   * as in `on ? (e) => {} : (e) => {}`, each one is a callback.
   *
   * Mirrors TypeScript 4.4+ `useUnknownInCatchVariables`, which made `catch
   * (e)` default to `unknown` — the same discipline applied to promise
   * rejection handlers so a rejection cannot smuggle in an implicit `any`.
   *
   * @reference https://typescript-eslint.io/rules/use-unknown-in-catch-callback-variable
   */
  "typescript/use-unknown-in-catch-callback-variable"?: TtscLintRuleSetting;
}
