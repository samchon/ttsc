import { TestValidator } from "@nestia/e2e";

import factory from "../../../../../packages/factory/src/index";
import { id, printer } from "../../internal/helpers";

/**
 * Verifies {@link TsPrinter.printFile} prints statements as a source file.
 *
 * A file ends with a line break, unlike the text of a single node.
 *
 * 1. Print one call statement as a file.
 * 2. Compare the whole text, its last line break included.
 *
 * @evidence contracts/testing.md#behavioral-verification The case prints a list of statements as a file and compares the whole text.
 * @evidence contracts/testing.md#independent-expectations The expected text is written out with its final line break.
 * @evidence contracts/testing.md#distinguishing-cases The exact text tells one final line break from none and from two.
 * @evidence contracts/testing.md#execution-ownership The factory unit runner builds the statement and prints it in its own process.
 */
export const test_print_file = (): void => {
  const text = printer.printFile(undefined, [
    factory.createExpressionStatement(
      factory.createCallExpression(id("main"), undefined, []),
    ),
  ]);
  TestValidator.equals("body", text, "main();\n");
};
