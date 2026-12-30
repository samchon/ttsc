import type { TtscLintRuleSetting } from "../TtscLintRuleSetting";

/**
 * Vitest test source rules from `@vitest/eslint-plugin`.
 *
 * Vitest reuses much of Jest's testing surface but ships its own runner and
 * configuration. These rules mirror the ergonomic subset of
 * `eslint-plugin-jest` adapted for Vitest semantics — focused tests, identical
 * titles, conditional logic, valid `expect` shape.
 *
 * @reference https://github.com/vitest-dev/eslint-plugin-vitest
 *
 * @evidence contracts/common.md#principled-implementation Optional vitest keys represent independent runner policies through severity-only settings, retaining a distinct namespace despite shared Jest-style source syntax.
 * @evidence contracts/common.md#clear-and-simple-design One map groups Vitest test-source concerns and reuses the common severity union without coupling it to the Jest family type.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The declared Vitest policy names are public configuration entries rather than production branches introduced solely for this repository's tests.
 * @evidence contracts/common.md#meaningful-documentation Native family prose identifies Vitest and member comments explain collection, assertion and callback concerns; paragraph and member separation follow documentation guidance.
 */
export interface ITtscLintVitestRules {
  /**
   * Require every Vitest test body to call `expect`, `expectTypeOf` or
   * `assert`, or a member of one, at least once. A test with no assertions
   * still passes, giving a false-positive signal.
   *
   * @reference https://github.com/vitest-dev/eslint-plugin-vitest/blob/main/docs/rules/expect-expect.md
   */
  "vitest/expect-expect"?: TtscLintRuleSetting;

  /**
   * Reject `expect(...)` and `assert(...)` calls in a branch of a Vitest test:
   * `if`, `switch`, a conditional expression, `catch`, the callback of
   * `.catch(...)`, a loop, or the right side of `&&`, `||` and `??`.
   *
   * A branch that never runs turns the assertion into a silent no-op rather
   * than a failure.
   *
   * @reference https://github.com/vitest-dev/eslint-plugin-vitest/blob/main/docs/rules/no-conditional-expect.md
   */
  "vitest/no-conditional-expect"?: TtscLintRuleSetting;

  /**
   * Reject declarations of tests and suites (`test`, `it`, `describe`) inside a
   * loop, an `if`, a `switch` or a conditional expression.
   *
   * Vitest collects tests at module load, so a conditional declaration produces
   * a different suite shape than the file appears to describe.
   *
   * @reference https://github.com/vitest-dev/eslint-plugin-vitest/blob/main/docs/rules/no-conditional-tests.md
   */
  "vitest/no-conditional-tests"?: TtscLintRuleSetting;

  /**
   * Reject `test.skip`, `it.skip`, `describe.skip`, the `.todo` variants, and
   * `xit`, `xtest` and `xdescribe`.
   *
   * Disabled tests rot in place and quietly drop coverage for the feature they
   * were meant to pin.
   *
   * @reference https://github.com/vitest-dev/eslint-plugin-vitest/blob/main/docs/rules/no-disabled-tests.md
   */
  "vitest/no-disabled-tests"?: TtscLintRuleSetting;

  /**
   * Reject `done` callback parameters in Vitest tests and lifecycle hooks: a
   * first parameter named `done`, or one that the callback calls as a function.
   * The parameters of `.each` and `.for` are ignored.
   *
   * The callback style predates async/await and makes failure propagation easy
   * to miss; return a Promise or mark the body `async` instead.
   *
   * @reference https://github.com/vitest-dev/eslint-plugin-vitest/blob/main/docs/rules/no-done-callback.md
   */
  "vitest/no-done-callback"?: TtscLintRuleSetting;

  /**
   * Reject `test.only`, `it.only`, `describe.only`, `fit` and `fdescribe`.
   *
   * A focused suite silently skips the rest of the file, so a stray `.only`
   * left from debugging hides every other test in CI.
   *
   * @reference https://github.com/vitest-dev/eslint-plugin-vitest/blob/main/docs/rules/no-focused-tests.md
   */
  "vitest/no-focused-tests"?: TtscLintRuleSetting;

  /**
   * Reject duplicate Vitest test or `describe` titles within the same suite
   * scope.
   *
   * The runner cannot disambiguate two siblings with identical names in its
   * error output or filter flags. The titles of `.each` and `.for` tables are
   * ignored, since a row completes them.
   *
   * @reference https://github.com/vitest-dev/eslint-plugin-vitest/blob/main/docs/rules/no-identical-title.md
   */
  "vitest/no-identical-title"?: TtscLintRuleSetting;

  /**
   * Reject `expect(...)` and `assert(...)` calls outside Vitest tests and
   * hooks. A call in a helper function is accepted, because a test may call the
   * helper.
   *
   * Top-level assertions execute at module load before any test starts, so
   * failures never attach to a named case.
   *
   * @reference https://github.com/vitest-dev/eslint-plugin-vitest/blob/main/docs/rules/no-standalone-expect.md
   */
  "vitest/no-standalone-expect"?: TtscLintRuleSetting;

  /**
   * Reject `return` statements with a value in the callback of a Vitest test.
   * The rule reads no types, so it reports a returned Promise too: use
   * `await`.
   *
   * Vitest ignores a returned value that is no Promise.
   *
   * @reference https://github.com/vitest-dev/eslint-plugin-vitest/blob/main/docs/rules/no-test-return-statement.md
   */
  "vitest/no-test-return-statement"?: TtscLintRuleSetting;

  /**
   * Prefer `expect(value).toHaveLength(n)` over asserting on `value.length`
   * with `toBe`, `toEqual` or `toStrictEqual`.
   *
   * The dedicated matcher reports the actual length on failure instead of a
   * bare number mismatch.
   *
   * @reference https://github.com/vitest-dev/eslint-plugin-vitest/blob/main/docs/rules/prefer-to-have-length.md
   */
  "vitest/prefer-to-have-length"?: TtscLintRuleSetting;

  /**
   * Validate the shape of Vitest `describe` callbacks.
   *
   * The callback must be synchronous, take no parameters and return no value.
   * The callbacks of `describe.each` and `describe.for` may take the row of
   * their table.
   *
   * @reference https://github.com/vitest-dev/eslint-plugin-vitest/blob/main/docs/rules/valid-describe-callback.md
   */
  "vitest/valid-describe-callback"?: TtscLintRuleSetting;

  /**
   * Require at least one `expect(...)` argument and a terminating matcher call,
   * past `not`, `resolves` and `rejects`. A matcher after `resolves` or
   * `rejects` and every matcher of `expect.poll(...)` and `expect.element(...)`
   * must be awaited or returned.
   *
   * Malformed expects either throw at runtime or pass without asserting
   * anything.
   *
   * @reference https://github.com/vitest-dev/eslint-plugin-vitest/blob/main/docs/rules/valid-expect.md
   */
  "vitest/valid-expect"?: TtscLintRuleSetting;

  /**
   * Require non-empty Vitest test and `describe` titles. A title that a
   * template or a concatenation with a text completes at run time passes. A
   * variable, a property, a call and a concatenation without a text are
   * reported.
   *
   * A title may not start or end with a space, nor start with the name of its
   * function, as in `test("test a", f)`.
   *
   * Unlike upstream, a text inside parentheses counts, as in `a + ("b" + c)`,
   * because grouping does not remove it.
   *
   * Empty titles produce unreadable failure output and break filter-by-name
   * flags.
   *
   * @reference https://github.com/vitest-dev/eslint-plugin-vitest/blob/main/docs/rules/valid-title.md
   */
  "vitest/valid-title"?: TtscLintRuleSetting;
}
