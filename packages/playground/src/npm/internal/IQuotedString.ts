/**
 * What one quoted literal says.
 *
 * @evidence contracts/common.md#principled-implementation Null separates a malformed literal from an empty string.
 * @evidence contracts/common.md#clear-and-simple-design The record holds what the lexer needs to go on.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Both members come from the literal itself.
 * @evidence contracts/common.md#meaningful-documentation Each member states its meaning.
 */
export interface IQuotedString {
  /** The index behind the literal. */
  end: number;

  /** The StringValue, or null when the literal is malformed. */
  value: string | null;
}
