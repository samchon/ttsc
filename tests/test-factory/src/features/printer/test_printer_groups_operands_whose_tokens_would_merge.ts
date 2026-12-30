import assert from "node:assert/strict";

import factory, {
  type Expression,
  SyntaxKind,
  addSyntheticTrailingComment,
} from "../../../../../packages/factory/src/index";
import { id, print, ref, str } from "../../internal/helpers";
import { structure } from "../../internal/oracle";

const f = factory;

const binary = (left: Expression, operator: SyntaxKind, right: Expression) =>
  f.createBinaryExpression(left, operator, right);
const prefix = (operator: SyntaxKind, operand: Expression) =>
  f.createPrefixUnaryExpression(operator, operand);
/** An expression whose last text is a line comment. */
const lined = <T extends Expression>(node: T): T =>
  addSyntheticTrailingComment(node, SyntaxKind.SingleLineCommentTrivia, " c");

/** The program a text means, inside a generator. */
const meaning = (text: string): string =>
  structure(`function* g() { ${text} }`);

/**
 * Verifies an operand keeps its own group where its first or last token would
 * join the operator beside it.
 *
 * `- --a` without the space is `---a`, a negated base of `**` is a syntax
 * error, `as T ? -x : y` reads `T?` as a type, and a line comment that ends an
 * operand puts the postfix operator on the next line, where it no longer
 * belongs to the operand. String and BigInt literals add up to the same value
 * in every grouping, so their nested sums lose the parentheses.
 *
 * 1. Print each operand beside the operator it could join.
 * 2. End the operand of `!` and of `++` with a line comment on each node that can
 *    be printed last.
 * 3. Print nested sums of literals, and one that holds a variable.
 *
 * @evidence contracts/testing.md#behavioral-verification TsPrinter prints each expression; the pinned legacy parser must read the text as the authored program, and the engine evaluates the sums of literals.
 * @evidence contracts/testing.md#independent-expectations Each program is authored with every group in parentheses, which the comparison drops from both texts, and the exact text of each sum follows from the value it has.
 * @evidence contracts/testing.md#distinguishing-cases Five pairs of signs of which one needs no space, four nodes that a comment can end, literals of one kind three deep, and mixed kinds that keep their group.
 * @evidence contracts/testing.md#execution-ownership Factory calls, the legacy parser and the Function constructor in process.
 */
export const test_printer_groups_operands_whose_tokens_would_merge =
  (): void => {
    const { PlusToken, MinusToken, PlusPlusToken, MinusMinusToken } =
      SyntaxKind;
    const failures: string[] = [];
    const rows: [string, Expression][] = [
      [
        "(-a) ** b",
        binary(
          prefix(MinusToken, id("a")),
          SyntaxKind.AsteriskAsteriskToken,
          id("b"),
        ),
      ],
      [
        "(yield a) + b",
        binary(f.createYieldExpression(undefined, id("a")), PlusToken, id("b")),
      ],
      [
        "(a && (b as T)) ? (-x) : y",
        f.createConditionalExpression(
          binary(
            id("a"),
            SyntaxKind.AmpersandAmpersandToken,
            f.createAsExpression(id("b"), ref("T")),
          ),
          undefined,
          prefix(MinusToken, id("x")),
          undefined,
          id("y"),
        ),
      ],
      ["+(+a)", prefix(PlusToken, prefix(PlusToken, id("a")))],
      ["+(++a)", prefix(PlusToken, prefix(PlusPlusToken, id("a")))],
      ["-(-a)", prefix(MinusToken, prefix(MinusToken, id("a")))],
      ["-(--a)", prefix(MinusToken, prefix(MinusMinusToken, id("a")))],
      ["-(+a)", prefix(MinusToken, prefix(PlusToken, id("a")))],
    ];
    const ends: [string, () => Expression][] = [
      ["a", () => lined(id("a"))],
      ["a.b", () => f.createPropertyAccessExpression(id("a"), lined(id("b")))],
      ["a", () => f.createPartiallyEmittedExpression(lined(id("a")))],
      [
        "a`t`",
        () =>
          f.createTaggedTemplateExpression(
            id("a"),
            undefined,
            addSyntheticTrailingComment(
              f.createNoSubstitutionTemplateLiteral("t"),
              SyntaxKind.SingleLineCommentTrivia,
              " c",
            ),
          ),
      ],
    ];
    for (const [text, operand] of ends)
      rows.push(
        [`(${text})!`, f.createNonNullExpression(operand())],
        [
          `(${text})++`,
          f.createPostfixUnaryExpression(operand(), PlusPlusToken),
        ],
      );
    for (const [authored, tree] of rows) {
      const text = print(f.createExpressionStatement(tree));
      const expected = meaning(`${authored};`);
      let actual: string;
      try {
        actual = meaning(text);
      } catch (error) {
        actual = (error as Error).message;
      }
      if (actual !== expected)
        failures.push(`${authored}: printed ${text}: ${actual}`);
    }

    const big = (digits: string) => f.createBigIntLiteral(digits);
    const sum = (left: Expression, right: Expression) =>
      binary(left, PlusToken, right);
    const sums: [string, unknown, Expression][] = [
      [
        '"a" + "b" + "c" + "d"',
        "abcd",
        sum(str("a"), sum(str("b"), sum(str("c"), str("d")))),
      ],
      ["1n + 2n + 3n", 6n, sum(big("1n"), sum(big("2n"), big("3n")))],
      [
        '"a" + (1 + 2)',
        "a3",
        sum(
          str("a"),
          sum(f.createNumericLiteral("1"), f.createNumericLiteral("2")),
        ),
      ],
    ];
    for (const [authored, value, tree] of sums) {
      const text = print(tree);
      if (text !== authored) failures.push(`${authored}: printed ${text}`);
      const actual: unknown = new Function(`return ${text};`)();
      if (actual !== value)
        failures.push(`${authored}: ${text} is ${String(actual)}`);
    }

    assert.equal(failures.length, 0, failures.join("\n"));
  };
