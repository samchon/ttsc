import type {
  TtscLintRuleOptionsSetting,
  TtscLintRuleSetting,
} from "../TtscLintRuleSetting";
import type { ITtscLintCypressUnsafeToChainCommandRuleOptions } from "./ITtscLintCypressRuleOptions";

/**
 * Cypress end-to-end test rules.
 *
 * Static policies for `cy.*` chains and Mocha-style test callbacks. A name
 * counts when the file does not declare it, or when it comes from Cypress or
 * Mocha. These rules do not execute the Cypress runner.
 *
 * @reference https://github.com/cypress-io/eslint-plugin-cypress
 *
 * @evidence contracts/common.md#principled-implementation Optional cypress keys accept severity-only settings except unsafe-to-chain-command, whose tuple carries the typed command policy object.
 * @evidence contracts/common.md#clear-and-simple-design One family groups Cypress queue and test-body policies while reusing the common setting aliases and a separate configurable command schema.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Cypress identifiers are the public configuration vocabulary; the command options enter through an explicit interface rather than consumer exceptions.
 * @evidence contracts/common.md#meaningful-documentation Family prose identifies the runner surface and member comments explain queue, assertion and debugging concerns; blank paragraphs and member boundaries follow documentation guidance.
 */
export interface ITtscLintCypressRules {
  /**
   * Require a Cypress assertion before each `cy.screenshot()` call.
   *
   * The assertion is a `should` or `and` directly before the screenshot in its
   * chain, or at the end of the statement before it. The first statement of a
   * branch or a plain block follows the statement before that block.
   *
   * @reference https://github.com/cypress-io/eslint-plugin-cypress/blob/master/docs/rules/assertion-before-screenshot.md
   */
  "cypress/assertion-before-screenshot"?: TtscLintRuleSetting;

  /**
   * Prefer `cy.should()` over `.and()` when starting a Cypress assertion chain.
   * `.and()` is accepted directly after `.should()`, `.and()` or
   * `.contains()`.
   *
   * @reference https://github.com/cypress-io/eslint-plugin-cypress/blob/master/docs/rules/no-and.md
   */
  "cypress/no-and"?: TtscLintRuleSetting;

  /**
   * Reject assigning the return value of a Cypress command.
   *
   * Cypress commands are asynchronous wrappers; assignment yields a chainer
   * proxy rather than the underlying subject. `cy.stub()`, `cy.spy()`,
   * `cy.now()` and `cy.state()` return their value at once and are accepted.
   *
   * @reference https://github.com/cypress-io/eslint-plugin-cypress/blob/master/docs/rules/no-assigning-return-values.md
   */
  "cypress/no-assigning-return-values"?: TtscLintRuleSetting;

  /**
   * Reject `async` Cypress `before` / `beforeEach` hooks. Cypress already
   * serializes commands.
   *
   * @reference https://github.com/cypress-io/eslint-plugin-cypress/blob/master/docs/rules/no-async-before.md
   */
  "cypress/no-async-before"?: TtscLintRuleSetting;

  /**
   * Reject `async` callbacks of `it`, `specify` and `test`, also with a
   * modifier such as `it.only`.
   *
   * Cypress builds a command queue when the test body runs and replays it
   * later, so a promise of the body does not wait for the commands.
   *
   * @reference https://github.com/cypress-io/eslint-plugin-cypress/blob/master/docs/rules/no-async-tests.md
   */
  "cypress/no-async-tests"?: TtscLintRuleSetting;

  /**
   * Reject chained `.get(...).get(...)` calls.
   *
   * Subsequent `.get()` calls do not narrow the previous subject; use a single
   * selector or `.find()`.
   *
   * @reference https://github.com/cypress-io/eslint-plugin-cypress/blob/master/docs/rules/no-chained-get.md
   */
  "cypress/no-chained-get"?: TtscLintRuleSetting;

  /**
   * Reject `cy.debug()` and chained `.debug()` commands.
   *
   * The command stops the test while the developer tools are open. It belongs
   * to local exploration, not to a committed test.
   *
   * @reference https://github.com/cypress-io/eslint-plugin-cypress/blob/master/docs/rules/no-debug.md
   */
  "cypress/no-debug"?: TtscLintRuleSetting;

  /**
   * Reject `{ force: true }` on Cypress action commands such as `.click({
   * force: true })`. The option masks real UX issues.
   *
   * It checks `check`, `click`, `dblclick`, `focus`, `rightclick`, `select`,
   * `trigger` and `type`.
   *
   * @reference https://github.com/cypress-io/eslint-plugin-cypress/blob/master/docs/rules/no-force.md
   */
  "cypress/no-force"?: TtscLintRuleSetting;

  /**
   * Reject `cy.pause()` and chained `.pause()` commands.
   *
   * They halt the Cypress runner until manually resumed, which is a
   * local-debugging affordance that hangs CI when committed.
   *
   * @reference https://github.com/cypress-io/eslint-plugin-cypress/blob/master/docs/rules/no-pause.md
   */
  "cypress/no-pause"?: TtscLintRuleSetting;

  /**
   * Reject numeric `cy.wait(ms)` sleeps — they create flaky tests. Wait on a
   * Cypress retry-aware assertion (`should`, `findBy*`, intercepted requests)
   * instead. A constant of the same file that holds the number is reported
   * too.
   *
   * @reference https://github.com/cypress-io/eslint-plugin-cypress/blob/master/docs/rules/no-unnecessary-waiting.md
   */
  "cypress/no-unnecessary-waiting"?: TtscLintRuleSetting;

  /**
   * Reject `cy.xpath(...)` selectors.
   *
   * The plugin shipping `cy.xpath` is deprecated, and XPath expressions tend to
   * encode brittle DOM structure rather than the semantic attributes Cypress
   * otherwise targets.
   *
   * @reference https://github.com/cypress-io/eslint-plugin-cypress/blob/master/docs/rules/no-xpath.md
   */
  "cypress/no-xpath"?: TtscLintRuleSetting;

  /**
   * Require `cy.get()` selectors to target a `data-*` attribute.
   *
   * A selector passes when it starts with a `data-*` attribute or names an
   * alias (`@name`). The rule reads string and template literals, constants of
   * the same file and both branches of a conditional expression. It skips every
   * other selector.
   *
   * @reference https://github.com/cypress-io/eslint-plugin-cypress/blob/master/docs/rules/require-data-selectors.md
   */
  "cypress/require-data-selectors"?: TtscLintRuleSetting;

  /**
   * Reject chaining further Cypress commands after action commands (e.g.
   * `.click().then(...)`). Configurable per-command via the options object.
   *
   * @reference https://github.com/cypress-io/eslint-plugin-cypress/blob/master/docs/rules/unsafe-to-chain-command.md
   */
  "cypress/unsafe-to-chain-command"?: TtscLintRuleOptionsSetting<ITtscLintCypressUnsafeToChainCommandRuleOptions>;
}
