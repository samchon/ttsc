/**
 * One entry of `packages/lint/test/testdata/prettier-conformance.json`, which
 * the Go unit `TestFormatPrettierConformance` gives to the formatter of
 * `@ttsc/lint`.
 */
export interface PrettierConformanceCase {
  /** Only rule that runs in `@ttsc/lint`. Without it the whole block does. */
  rule?: string;

  name: string;

  /** Source extension, `.ts` when absent. */
  ext?: string;

  /** Test of Prettier whose published output `expected` repeats. */
  origin?: string;

  /** The `format` block, whose names Prettier shares but for three. */
  format?: Record<string, unknown>;

  source: string;

  /** Text from `@ttsc/lint`, absent when the source stays as it is. */
  expected?: string;

  /** Why Prettier gives another text. */
  difference?: string;
}
