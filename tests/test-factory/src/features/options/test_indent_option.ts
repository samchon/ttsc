import { TestValidator } from "@nestia/e2e";

import factory, { TsPrinter } from "../../../../../packages/factory/src/index";
import { num } from "../../internal/helpers";

/**
 * Verifies the `indent` option replaces the text of one indentation step.
 *
 * With an option of four spaces, each element of a broken array stands four
 * spaces deep instead of the default two.
 *
 * 1. Print an array that a width of one column breaks.
 * 2. Compare the whole text with lines indented by four spaces.
 *
 * @evidence contracts/testing.md#behavioral-verification The case prints an array with the option and compares the whole text.
 * @evidence contracts/testing.md#independent-expectations The expected lines are written out with four spaces each.
 * @evidence contracts/testing.md#distinguishing-cases A width of one column forces a line for each element, so the indentation shows. The default of two spaces belongs to the test of deep nesting.
 * @evidence contracts/testing.md#execution-ownership The factory unit runner prints the array in its own process.
 */
export const test_indent_option = (): void => {
  const four = new TsPrinter({ printWidth: 1, indent: "    " });
  TestValidator.equals(
    "4-space",
    four.print(factory.createArrayLiteralExpression([num("1"), num("2")])),
    ["[", "    1,", "    2,", "]"].join("\n"),
  );
};
