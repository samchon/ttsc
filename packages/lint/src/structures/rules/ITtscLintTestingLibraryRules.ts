import type {
  TtscLintRuleOptionsSetting,
  TtscLintRuleSetting,
} from "../TtscLintRuleSetting";
import type { ITtscLintTestingLibraryConsistentDataTestIdRuleOptions } from "./ITtscLintTestingLibraryRuleOptions";

/**
 * Testing Library test source rules from `eslint-plugin-testing-library`.
 *
 * Apply to TypeScript test sources that import any `@testing-library/*` package
 * and detect Testing Library anti-patterns — `container` access, `ByTestId`
 * overuse, missing `await` on async queries. `consistent-data-testid` reads
 * every file with JSX.
 *
 * @reference https://github.com/testing-library/eslint-plugin-testing-library
 *
 * @evidence contracts/common.md#principled-implementation Optional testing-library keys use severity-only settings except consistent-data-testid, whose tuple retains the typed attribute and pattern policy.
 * @evidence contracts/common.md#clear-and-simple-design One family groups Testing Library source policies and delegates its sole object-option schema to a dedicated interface rather than duplicating it in the map.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Public Testing Library policy identities remain explicit, with no local test fixture exception or arbitrary options escape in the map.
 * @evidence contracts/common.md#meaningful-documentation Comments distinguish import/name-based syntax policies from runtime DOM, Promise and lifecycle guarantees; member and tag separation keeps the supported scope visible.
 */
export interface ITtscLintTestingLibraryRules {
  /**
   * Require handling async user-event methods (`userEvent.click`,
   * `userEvent.type`, ...) under the v14+ Promise-returning API.
   *
   * The native source recognizer accepts its supported Promise-handling forms;
   * it does not inspect the installed version or execute the interaction.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/await-async-events.md
   */
  "testing-library/await-async-events"?: TtscLintRuleSetting;

  /**
   * Require a supported Promise-handling form for `findBy*` and `findAllBy*`.
   *
   * They return a Promise that resolves once the element appears; an unawaited
   * query yields a pending Promise that no matcher can assert against
   * meaningfully.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/await-async-queries.md
   */
  "testing-library/await-async-queries"?: TtscLintRuleSetting;

  /**
   * Require handling the Promise of the async utilities `waitFor` and
   * `waitForElementToBeRemoved`.
   *
   * Skipping the `await` means the test moves on before the predicate settles,
   * so subsequent assertions race against the wait.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/await-async-utils.md
   */
  "testing-library/await-async-utils"?: TtscLintRuleSetting;

  /**
   * Validate JSX `data-testid` attribute values against a regex pattern.
   *
   * The options object names the attribute and the pattern, keeping test ids
   * consistently formed across components. Only a value written as a string is
   * checked.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/consistent-data-testid.md
   */
  "testing-library/consistent-data-testid"?: TtscLintRuleOptionsSetting<ITtscLintTestingLibraryConsistentDataTestIdRuleOptions>;

  /**
   * Reject unnecessary `await` before synchronous event helpers
   * (`fireEvent.click(...)`).
   *
   * The check recognizes the imported helper names and direct await syntax; it
   * does not prove a return type or treat await as having no timing effect.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/no-await-sync-events.md
   */
  "testing-library/no-await-sync-events"?: TtscLintRuleSetting;

  /**
   * Reject unnecessary `await` before synchronous queries (`getBy*`,
   * `queryBy*`).
   *
   * These queries return DOM nodes directly, so the `await` misleads readers
   * and can shadow a genuine missing `await` on an adjacent `findBy*`.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/no-await-sync-queries.md
   */
  "testing-library/no-await-sync-queries"?: TtscLintRuleSetting;

  /**
   * Reject calls of the methods of a render result's `container`, such as
   * `container.querySelector(...)`. The container itself may be read and passed
   * on.
   *
   * `screen` queries the same document but matches how the user sees the page,
   * keeping tests accessibility-first and resilient to layout refactors that
   * move nodes inside the tree.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/no-container.md
   */
  "testing-library/no-container"?: TtscLintRuleSetting;

  /**
   * Reject calls of `debug`, `prettyDOM`, `prettyFormat`, `logDOM`, `logRoles`,
   * and `logTestingPlaygroundURL` in committed tests.
   *
   * They print large DOM dumps to CI logs and only exist to help during local
   * authoring.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/no-debugging-utils.md
   */
  "testing-library/no-debugging-utils"?: TtscLintRuleSetting;

  /**
   * Reject direct `@testing-library/dom` imports. The native check does not
   * inspect whether a framework-specific package is installed.
   *
   * Framework packages (`@testing-library/react`, ...) re-export the same
   * surface plus a `render` that wires the framework's lifecycle — importing
   * `dom` directly skips that wiring.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/no-dom-import.md
   */
  "testing-library/no-dom-import"?: TtscLintRuleSetting;

  /**
   * Reject global RegExp flags (`/foo/g`) inside query text matchers.
   *
   * The matcher reuses the regex across nodes, so a global regex's persistent
   * `lastIndex` state causes the second call to skip matches the first one
   * found.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/no-global-regexp-flag-in-query.md
   */
  "testing-library/no-global-regexp-flag-in-query"?: TtscLintRuleSetting;

  /**
   * Reject manual `cleanup()` calls and hooks that take it, as in
   * `afterEach(cleanup)`.
   *
   * Framework wrappers (`@testing-library/react`, ...) register automatic
   * cleanup, so explicit calls duplicate the unmount and can race against the
   * runner's between-test reset.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/no-manual-cleanup.md
   */
  "testing-library/no-manual-cleanup"?: TtscLintRuleSetting;

  /**
   * Reject direct DOM node traversal from query results (`.parentElement`,
   * `.firstChild`, `.children`, ...) and calls of their `click()`, `select()`
   * and `submit()`.
   *
   * Traversal couples the test to incidental markup; another semantic query
   * names what the assertion actually cares about.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/no-node-access.md
   */
  "testing-library/no-node-access"?: TtscLintRuleSetting;

  /**
   * Reject a Promise passed to `fireEvent` as the element: `new Promise(...)`,
   * a call of `Promise.*`, or an async query, utility or user event without an
   * `await`, also through a variable. Types are not resolved.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/no-promise-in-fire-event.md
   */
  "testing-library/no-promise-in-fire-event"?: TtscLintRuleSetting;

  /**
   * Reject `render(...)` inside `beforeEach`, `beforeAll`, `afterEach`, and
   * `afterAll`.
   *
   * Each test should render its component directly so the arrange step is
   * visible in-place and auto-cleanup runs between cases without sharing
   * state.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/no-render-in-lifecycle.md
   */
  "testing-library/no-render-in-lifecycle"?: TtscLintRuleSetting;

  /**
   * Reject `*ByTestId` queries.
   *
   * Test ids couple the test to incidental markup and skip the accessibility
   * tree that real users navigate; queries by role, label, or text describe the
   * UI in user-visible terms instead.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/no-test-id-queries.md
   */
  "testing-library/no-test-id-queries"?: TtscLintRuleSetting;

  /**
   * Reject unnecessary `act(...)` wrappers around Testing Library helpers,
   * queries and async utilities, and around an empty callback.
   *
   * The library already wraps its work in `act`, so the extra wrapper is dead
   * code that obscures the real state change. A callback that also runs other
   * code is reported too.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/no-unnecessary-act.md
   */
  "testing-library/no-unnecessary-act"?: TtscLintRuleSetting;

  /**
   * Reject a further assertion on the same value inside one `waitFor` callback.
   * Its failure shows only after the timeout, so assert it behind the
   * `waitFor`. Assertions on different values are allowed.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/no-wait-for-multiple-assertions.md
   */
  "testing-library/no-wait-for-multiple-assertions"?: TtscLintRuleSetting;

  /**
   * Reject side effects inside `waitFor` callbacks — `waitFor` retries the
   * callback, so side effects fire repeatedly.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/no-wait-for-side-effects.md
   */
  "testing-library/no-wait-for-side-effects"?: TtscLintRuleSetting;

  /**
   * Reject snapshot assertions inside `waitFor`.
   *
   * `waitFor` retries until the callback stops throwing, so the captured
   * snapshot is whichever pass happened to match — usually an intermediate
   * render rather than the settled UI the test cares about.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/no-wait-for-snapshot.md
   */
  "testing-library/no-wait-for-snapshot"?: TtscLintRuleSetting;

  /**
   * Require explicit assertions on the result of standalone queries.
   *
   * Checks the `getBy*` and `findBy*` queries that stand as a statement. A bare
   * `screen.getByRole(...)` only checks presence; adding `expect(...)` makes
   * the intent and the matched property obvious.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/prefer-explicit-assert.md
   */
  "testing-library/prefer-explicit-assert"?: TtscLintRuleSetting;

  /**
   * Prefer `findBy*` over `waitFor` wrapping a `getBy*`.
   *
   * `findBy*` is the dedicated retry-aware query; the manual combination
   * duplicates its semantics and is easy to misconfigure (wrong timeout,
   * missing `await`).
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/prefer-find-by.md
   */
  "testing-library/prefer-find-by"?: TtscLintRuleSetting;

  /**
   * Avoid redundant `toBeInTheDocument()` and other presence matchers around
   * `getBy*` and `findBy*` queries.
   *
   * Both already fail when nothing is found, so the extra matcher only restates
   * what the query promises and adds noise to the failure trace.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/prefer-implicit-assert.md
   */
  "testing-library/prefer-implicit-assert"?: TtscLintRuleSetting;

  /**
   * Match presence and absence assertions to the query variant that already
   * encodes the same semantic: `getBy*` for presence (throws when missing),
   * `queryBy*` for absence (returns `null` when missing). Mixing the two yields
   * confusing failure modes.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/prefer-presence-queries.md
   */
  "testing-library/prefer-presence-queries"?: TtscLintRuleSetting;

  /**
   * Prefer `queryBy*` inside disappearance waits: an absence assertion in
   * `waitFor`, or the element of `waitForElementToBeRemoved`.
   *
   * `waitFor` retries the callback against the disappearing element, but
   * `getBy*` throws on the very state being waited for, which produces a noisy
   * error in the trace each retry.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/prefer-query-by-disappearance.md
   */
  "testing-library/prefer-query-by-disappearance"?: TtscLintRuleSetting;

  /**
   * Prefer jest-dom document matchers over `toBeNull`, `toBeTruthy`, and
   * `toBeFalsy` checks directly on recognized Testing Library queries.
   *
   * The dedicated matchers explain failures in terms of the DOM property they
   * assert on, not a structural diff of nodes.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/prefer-query-matchers.md
   */
  "testing-library/prefer-query-matchers"?: TtscLintRuleSetting;

  /**
   * Prefer `screen.*` over queries on the render-result object.
   *
   * `screen` is the single global query target, so tests stay consistent
   * regardless of which component is mounted and the render call's return value
   * rarely needs destructuring.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/prefer-screen-queries.md
   */
  "testing-library/prefer-screen-queries"?: TtscLintRuleSetting;

  /**
   * Prefer `userEvent` over `fireEvent` for the events that `userEvent` can
   * send, such as `click`, `change` and `keyDown`. An event without a
   * counterpart, such as `scroll`, is not reported.
   *
   * `userEvent` simulates the full sequence of DOM events a real user triggers
   * (focus, keydown, input, change, ...) while `fireEvent` dispatches a single
   * event and skips intermediate state.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/prefer-user-event.md
   */
  "testing-library/prefer-user-event"?: TtscLintRuleSetting;

  /**
   * Prefer `userEvent.setup()` (the v14+ instance pattern) over the static
   * `userEvent.*` calls.
   *
   * The instance binds fresh pointer state per test, removing the cross-test
   * focus and click bookkeeping that the static API leaks.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/prefer-user-event-setup.md
   */
  "testing-library/prefer-user-event-setup"?: TtscLintRuleSetting;

  /**
   * Require the variable assigned from `render(...)` to use one of the accepted
   * names (`view`, `utils`, or `renderResult`), or destructure it.
   *
   * The name is a reading cue: a non-conventional one usually signals that the
   * destructured queries are being treated as a component surface instead of a
   * render artifact.
   *
   * @reference https://github.com/testing-library/eslint-plugin-testing-library/blob/main/docs/rules/render-result-naming-convention.md
   */
  "testing-library/render-result-naming-convention"?: TtscLintRuleSetting;
}
