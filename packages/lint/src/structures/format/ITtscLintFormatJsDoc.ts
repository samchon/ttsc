/**
 * Object form of {@link ITtscLintFormat.jsDoc}.
 *
 * @evidence contracts/common.md#principled-implementation Optional tag substitutions and the sort flag are the two decisions that format/jsdoc reads.
 * @evidence contracts/common.md#clear-and-simple-design Two independent options stay in one JSDoc configuration record rather than expanding the top-level formatter schema.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts User-declared synonyms extend a supported table instead of patching a parser or handling particular fixtures.
 * @evidence contracts/common.md#meaningful-documentation Member prose explains synonym layering, the tag order, the comments it leaves alone and its default; member and tag spacing follow documentation guidance.
 */
export interface ITtscLintFormatJsDoc {
  /**
   * Extra `from → to` tag rewrites layered on the built-in synonym table
   * (`@return` → `@returns`, `@arg` → `@param`, ...). An entry wins over a
   * built-in one that would rename its tag back, so `{ returns: "return" }`
   * settles on `@return`.
   */
  tagSynonyms?: Record<string, string>;

  /**
   * Sort the tags of a comment in the order of `prettier-plugin-jsdoc`, such as
   * `@deprecated`, `@example`, `@template`, `@param`, `@returns`, `@throws` and
   * `@see`. Tags of the same kind keep their order, and each tag keeps its
   * lines.
   *
   * A later `@typedef`, `@callback` or `@overload` in the comment starts a
   * group that is sorted on its own. A comment that holds such groups and a
   * `@template` stays as it is, and so does one with an unclosed code mark.
   *
   * @default false
   */
  sortTags?: boolean;
}
