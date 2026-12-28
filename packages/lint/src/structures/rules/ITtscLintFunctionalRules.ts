import type { TtscLintRuleOptionsSetting } from "../TtscLintRuleSetting";
import type {
  ITtscLintFunctionalEmptyRuleOptions,
  ITtscLintFunctionalImmutableDataRuleOptions,
  ITtscLintFunctionalNoConditionalStatementsRuleOptions,
  ITtscLintFunctionalNoLetRuleOptions,
  ITtscLintFunctionalNoMixedTypesRuleOptions,
  ITtscLintFunctionalNoReturnVoidRuleOptions,
  ITtscLintFunctionalNoThrowStatementsRuleOptions,
  ITtscLintFunctionalNoTryStatementsRuleOptions,
  ITtscLintFunctionalParametersRuleOptions,
  ITtscLintFunctionalPreferImmutableTypesRuleOptions,
  ITtscLintFunctionalPreferReadonlyTypeRuleOptions,
  ITtscLintFunctionalPreferTacitRuleOptions,
  ITtscLintFunctionalReadonlyTypeRuleOptions,
  ITtscLintFunctionalTypeDeclarationImmutabilityRuleOptions,
} from "./ITtscLintFunctionalRuleOptions";

/**
 * Functional-programming policy rules from `eslint-plugin-functional`. Pushes
 * code toward immutability, side-effect-free expressions, and expression-style
 * control flow.
 *
 * Most rules are useful in pieces — projects rarely enable the whole family at
 * `"error"`. Enabling the whole set together expresses a strict functional-core
 * / imperative-shell discipline.
 *
 * @reference https://github.com/eslint-functional/eslint-plugin-functional
 *
 * @evidence contracts/common.md#principled-implementation Each optional functional rule retains its own options type, including the shared empty-options schema for rules that accept no configurable fields.
 * @evidence contracts/common.md#clear-and-simple-design The map groups functional policies without coupling their enablement; option schemas remain separate from severity tuple construction.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The family enumerates supported rule names and typed policies rather than using an untyped index to admit arbitrary options.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains selective adoption and member comments identify each control-flow or immutability policy; paragraphs, property spacing and tag separation follow documentation guidance.
 */
export interface ITtscLintFunctionalRules {
  /**
   * Enforce functional parameter style: reject `arguments`, reject rest
   * parameters, and optionally enforce a per-function parameter-count policy.
   *
   * @reference https://github.com/eslint-functional/eslint-plugin-functional/blob/main/docs/rules/functional-parameters.md
   */
  "functional/functional-parameters"?: TtscLintRuleOptionsSetting<ITtscLintFunctionalParametersRuleOptions>;

  /**
   * Reject property assignment (`obj.x = ...`), element assignment (`arr[0] =
   * ...`), array and `Map`/`Set` mutation methods, and `Object.assign`,
   * `Object.defineProperty`, `Object.defineProperties` and
   * `Object.setPrototypeOf` of an existing object.
   *
   * A method called on an array, map or set created in the same expression,
   * such as `[...a].sort()`, changes no existing value and is allowed. So is
   * `this.x = ...` directly in a constructor, which builds the new object.
   *
   * The rule asks for no type. A method counts by its name, whatever its
   * receiver is.
   *
   * @reference https://github.com/eslint-functional/eslint-plugin-functional/blob/main/docs/rules/immutable-data.md
   */
  "functional/immutable-data"?: TtscLintRuleOptionsSetting<ITtscLintFunctionalImmutableDataRuleOptions>;

  /**
   * Reject `abstract` classes and `extends` clauses on classes; prefer
   * composition and structural typing.
   *
   * @reference https://github.com/eslint-functional/eslint-plugin-functional/blob/main/docs/rules/no-class-inheritance.md
   */
  "functional/no-class-inheritance"?: TtscLintRuleOptionsSetting<ITtscLintFunctionalEmptyRuleOptions>;

  /**
   * Reject `class` declarations and class expressions altogether.
   *
   * @reference https://github.com/eslint-functional/eslint-plugin-functional/blob/main/docs/rules/no-classes.md
   */
  "functional/no-classes"?: TtscLintRuleOptionsSetting<ITtscLintFunctionalEmptyRuleOptions>;

  /**
   * Reject `if` and `switch` _statements_. The conditional-expression forms
   * (ternary, `&&`, `||`) remain allowed. The compatibility field
   * `allowReturningBranches` does not change the native rejection.
   *
   * @reference https://github.com/eslint-functional/eslint-plugin-functional/blob/main/docs/rules/no-conditional-statements.md
   */
  "functional/no-conditional-statements"?: TtscLintRuleOptionsSetting<ITtscLintFunctionalNoConditionalStatementsRuleOptions>;

  /**
   * Reject expression statements except `yield` and directives such as `"use
   * strict"`. The native check does not classify expression purity.
   *
   * @reference https://github.com/eslint-functional/eslint-plugin-functional/blob/main/docs/rules/no-expression-statements.md
   */
  "functional/no-expression-statements"?: TtscLintRuleOptionsSetting<ITtscLintFunctionalEmptyRuleOptions>;

  /**
   * Reject `let` declarations; this rule does not reject `var`. The shared
   * ignore-pattern options can carve out specific identifier shapes (test
   * locals, loop counters) when a full ban is too aggressive.
   *
   * @reference https://github.com/eslint-functional/eslint-plugin-functional/blob/main/docs/rules/no-let.md
   */
  "functional/no-let"?: TtscLintRuleOptionsSetting<ITtscLintFunctionalNoLetRuleOptions>;

  /**
   * Reject `for`, `while`, and `do/while` loop statements; use recursive
   * helpers or array methods (`map`, `reduce`) instead.
   *
   * @reference https://github.com/eslint-functional/eslint-plugin-functional/blob/main/docs/rules/no-loop-statements.md
   */
  "functional/no-loop-statements"?: TtscLintRuleOptionsSetting<ITtscLintFunctionalEmptyRuleOptions>;

  /**
   * Reject interfaces and type literals that mix functions with other members;
   * mixed shapes make composition harder. Methods, call and construct
   * signatures, and properties written with a function type are functions. A
   * property whose type is a name is not, even if the name stands for one.
   *
   * @reference https://github.com/eslint-functional/eslint-plugin-functional/blob/main/docs/rules/no-mixed-types.md
   */
  "functional/no-mixed-types"?: TtscLintRuleOptionsSetting<ITtscLintFunctionalNoMixedTypesRuleOptions>;

  /**
   * Reject any call to `Promise.reject(...)`; resolve with an `Option` /
   * `Result` shape so failures stay in the value channel.
   *
   * @reference https://github.com/eslint-functional/eslint-plugin-functional/blob/main/docs/rules/no-promise-reject.md
   */
  "functional/no-promise-reject"?: TtscLintRuleOptionsSetting<ITtscLintFunctionalEmptyRuleOptions>;

  /**
   * Reject void returns, and functions, signatures and function types whose
   * declared return type is `void`; functions should always return a value.
   *
   * @reference https://github.com/eslint-functional/eslint-plugin-functional/blob/main/docs/rules/no-return-void.md
   */
  "functional/no-return-void"?: TtscLintRuleOptionsSetting<ITtscLintFunctionalNoReturnVoidRuleOptions>;

  /**
   * Reject any `this` expression. Combined with `functional/no-classes` this
   * leaves no place where `this` is legal; on its own it still forbids `this`
   * in standalone functions, modules, and arrow pipelines.
   *
   * @reference https://github.com/eslint-functional/eslint-plugin-functional/blob/main/docs/rules/no-this-expressions.md
   */
  "functional/no-this-expressions"?: TtscLintRuleOptionsSetting<ITtscLintFunctionalEmptyRuleOptions>;

  /**
   * Reject `throw` statements; functional code surfaces failures through return
   * values (`Either`, `Result`) instead.
   *
   * @reference https://github.com/eslint-functional/eslint-plugin-functional/blob/main/docs/rules/no-throw-statements.md
   */
  "functional/no-throw-statements"?: TtscLintRuleOptionsSetting<ITtscLintFunctionalNoThrowStatementsRuleOptions>;

  /**
   * Reject `try/catch` and `try/finally` statements as a corollary of
   * `functional/no-throw-statements`.
   *
   * @reference https://github.com/eslint-functional/eslint-plugin-functional/blob/main/docs/rules/no-try-statements.md
   */
  "functional/no-try-statements"?: TtscLintRuleOptionsSetting<ITtscLintFunctionalNoTryStatementsRuleOptions>;

  /**
   * Require declared variable, parameter and property types to be readonly.
   *
   * Arrays, tuples, `Array`, `Map`, `Set`, `WeakMap` and `WeakSet` need a
   * readonly form, and the properties of a type literal need `readonly`. Any
   * other named type is not followed to its declaration.
   *
   * The compatibility `enforcement` field does not implement separate shallow,
   * deep or immutable levels.
   *
   * @reference https://github.com/eslint-functional/eslint-plugin-functional/blob/main/docs/rules/prefer-immutable-types.md
   */
  "functional/prefer-immutable-types"?: TtscLintRuleOptionsSetting<ITtscLintFunctionalPreferImmutableTypesRuleOptions>;

  /**
   * Prefer function-property signatures (`fn: () => T`) over method shorthand
   * (`fn(): T`) in interfaces and type literals.
   *
   * Only the property form accepts `readonly`, so method shorthand silently
   * makes the slot mutable; overloads still need the method form.
   *
   * @reference https://github.com/eslint-functional/eslint-plugin-functional/blob/main/docs/rules/prefer-property-signatures.md
   */
  "functional/prefer-property-signatures"?: TtscLintRuleOptionsSetting<ITtscLintFunctionalEmptyRuleOptions>;

  /**
   * Prefer `readonly` array, tuple, and collection types over their mutable
   * counterparts, and require `readonly` on properties, class fields, parameter
   * properties, index signatures and mapped types.
   *
   * @reference https://github.com/eslint-functional/eslint-plugin-functional/blob/main/docs/rules/prefer-readonly-type.md
   */
  "functional/prefer-readonly-type"?: TtscLintRuleOptionsSetting<ITtscLintFunctionalPreferReadonlyTypeRuleOptions>;

  /**
   * Reject trivial wrappers such as `x => f(x)` in favor of the tacit form `f`;
   * reduces noise in functional pipelines. Only arrow functions with one
   * parameter are read. The rule does not see how many parameters `f` takes, so
   * check that a caller which passes more arguments may pass them to `f`.
   *
   * @reference https://github.com/eslint-functional/eslint-plugin-functional/blob/main/docs/rules/prefer-tacit.md
   */
  "functional/prefer-tacit"?: TtscLintRuleOptionsSetting<ITtscLintFunctionalPreferTacitRuleOptions>;

  /**
   * Enforce one consistent spelling for readonly types — `readonly T[]` vs
   * `ReadonlyArray<T>` — across the project.
   *
   * @reference https://github.com/eslint-functional/eslint-plugin-functional/blob/main/docs/rules/readonly-type.md
   */
  "functional/readonly-type"?: TtscLintRuleOptionsSetting<ITtscLintFunctionalReadonlyTypeRuleOptions>;

  /**
   * Require readonly members and readonly collection types in interfaces and
   * type aliases. A _declaration name_ policy can select the declarations to
   * check.
   *
   * Configured level and comparator values are retained for compatibility; the
   * native subset computes no immutability level to compare.
   *
   * @reference https://github.com/eslint-functional/eslint-plugin-functional/blob/main/docs/rules/type-declaration-immutability.md
   */
  "functional/type-declaration-immutability"?: TtscLintRuleOptionsSetting<ITtscLintFunctionalTypeDeclarationImmutabilityRuleOptions>;
}
