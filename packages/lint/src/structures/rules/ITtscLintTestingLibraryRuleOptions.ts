/**
 * Options shape for the configurable rules in
 * {@link ITtscLintTestingLibraryRules}. Only
 * `testing-library/consistent-data-testid` accepts options today.
 *
 * @reference https://github.com/testing-library/eslint-plugin-testing-library
 */

/**
 * `testing-library/consistent-data-testid` rule options.
 *
 * @evidence contracts/common.md#principled-implementation A required regex supplies the naming policy, a string-or-list attribute selector permits one or several test-id attributes under the same policy, and an optional text replaces the reported message.
 * @evidence contracts/common.md#clear-and-simple-design Pattern, attribute selection and message share one object because they define one naming check; filename substitution remains a documented pattern feature.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Test-id names derive from configured patterns and the source path, not fixture-specific accepted values.
 * @evidence contracts/common.md#meaningful-documentation Members explain fileName substitution, the required pattern, the default attribute and the replaced message, with separate comments and a blank prose-to-tag line.
 */
export interface ITtscLintTestingLibraryConsistentDataTestIdRuleOptions {
  /**
   * Go regular expression (RE2) applied to nonempty JSX string-literal values
   * of the configured attributes. Expression-valued attributes are not checked.
   * An empty pattern produces no findings, and an invalid one is a
   * configuration error.
   *
   * `{fileName}` stands for the text of the basename before its first
   * non-leading dot. For an `index` file it stands for the name of its folder,
   * and for a route file with square brackets, such as `[id].tsx`, for
   * nothing.
   */
  testIdPattern: string;

  /**
   * Test-id attribute name, or names, to validate.
   *
   * @default "data-testid"
   */
  testIdAttribute?: string | readonly string[];

  /** Text to report in place of the message of the rule. */
  customMessage?: string;
}
