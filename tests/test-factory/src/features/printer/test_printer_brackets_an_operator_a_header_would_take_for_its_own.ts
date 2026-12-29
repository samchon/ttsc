import assert from "node:assert/strict";

import factory, {
  type Expression,
  type Node,
  SyntaxKind,
} from "../../../../../packages/factory/src/index";
import { id, num, print, ref } from "../../internal/helpers";
import { structure } from "../../internal/oracle";

const f = factory;

const link = () => f.createToken(SyntaxKind.QuestionDotToken);
const within = () =>
  f.createBinaryExpression(id("a"), SyntaxKind.InKeyword, id("b"));
const list = (element: Expression = within()) =>
  f.createArrayLiteralExpression([element]);
const index = () => f.createElementAccessExpression(id("d"), num("0"));
const template = () => f.createNoSubstitutionTemplateLiteral("t");

/** The program a text means, inside a function that allows both keywords. */
const meaning = (text: string): string =>
  structure(`async function* g() { ${text} }`);

/**
 * Verifies the printer brackets an expression whose operator the text around it
 * would take for its own: `in` in the first clause of a `for`, and an element
 * access after `@`.
 *
 * The first clause is read without the `in` operator, so a bare `in` ends it
 * and makes the statement a `for...in`. The TypeScript parser keeps that
 * reading inside the brackets of an array literal. After `@`, a `[` ends the
 * decorator. Both can sit far below the expression, on any operand that is
 * printed without a delimiter.
 *
 * 1. Put an `in` below every kind of expression that prints an operand bare, as
 *    the first clause of a `for`.
 * 2. Put an element access at the start of each member chain after `@`.
 * 3. Print an `in` behind the parenthesis of a call and compare the exact text.
 *
 * @evidence contracts/testing.md#behavioral-verification TsPrinter prints each statement, and the pinned legacy parser must read the text without an error as the authored program.
 * @evidence contracts/testing.md#independent-expectations Each program is authored with every group in parentheses, which the comparison drops from both texts.
 * @evidence contracts/testing.md#distinguishing-cases Every expression kind that prints an operand bare, both assertion spellings, optional and plain links, four decorator chains, and a call whose own parentheses suffice.
 * @evidence contracts/testing.md#execution-ownership Factory calls and the legacy parser in process.
 */
export const test_printer_brackets_an_operator_a_header_would_take_for_its_own =
  (): void => {
    const headers: [string, Expression][] = [
      ["(i, (a in b))", f.createCommaListExpression([id("i"), within()])],
      ["[...(a in b)]", list(f.createSpreadElement(within()))],
      ["([(a in b)].n)", f.createPropertyAccessExpression(list(), "n")],
      ["([(a in b)][0])", f.createElementAccessExpression(list(), num("0"))],
      ["([(a in b)]())", f.createCallExpression(list(), undefined, [])],
      ["([(a in b)]!)", f.createNonNullExpression(list())],
      ["([(a in b)]?.n)", f.createPropertyAccessChain(list(), link(), "n")],
      [
        "([(a in b)]?.[0])",
        f.createElementAccessChain(list(), link(), num("0")),
      ],
      ["([(a in b)]?.())", f.createCallChain(list(), link(), undefined, [])],
      [
        "([(a in b)]?.n!)",
        f.createNonNullChain(f.createPropertyAccessChain(list(), link(), "n")),
      ],
      [
        "([(a in b)]`t`)",
        f.createTaggedTemplateExpression(list(), undefined, template()),
      ],
      [
        "([(a in b)].n++)",
        f.createPostfixUnaryExpression(
          f.createPropertyAccessExpression(list(), "n"),
          SyntaxKind.PlusPlusToken,
        ),
      ],
      [
        "(new ([(a in b)][0])())",
        f.createNewExpression(
          f.createElementAccessExpression(list(), num("0")),
          undefined,
          [],
        ),
      ],
      [
        "(() => (a in b))",
        f.createArrowFunction(
          undefined,
          undefined,
          [],
          undefined,
          undefined,
          within(),
        ),
      ],
      ["(yield (a in b))", f.createYieldExpression(undefined, within())],
      ["([(a in b)] as T)", f.createAsExpression(list(), ref("T"))],
      [
        "([(a in b)] satisfies T)",
        f.createSatisfiesExpression(list(), ref("T")),
      ],
      ["(<T>[(a in b)])", f.createTypeAssertion(ref("T"), list())],
      [
        "(![(a in b)])",
        f.createPrefixUnaryExpression(SyntaxKind.ExclamationToken, list()),
      ],
      ["(await [(a in b)])", f.createAwaitExpression(list())],
      ["(typeof [(a in b)])", f.createTypeOfExpression(list())],
      ["(void [(a in b)])", f.createVoidExpression(list())],
      [
        "(delete [(a in b)].n)",
        f.createDeleteExpression(f.createPropertyAccessExpression(list(), "n")),
      ],
    ];
    const decorators: [string, Expression][] = [
      ["(d[0].e)", f.createPropertyAccessExpression(index(), "e")],
      ["(d[0]!)", f.createNonNullExpression(index())],
      ["(d[0]())", f.createCallExpression(index(), undefined, [])],
      [
        "(d[0]`t`)",
        f.createTaggedTemplateExpression(index(), undefined, template()),
      ],
    ];
    const loop = (initializer: Expression): Node =>
      f.createForStatement(
        initializer,
        undefined,
        undefined,
        f.createBlock([]),
      );
    const rows: [string, Node][] = [
      ...headers.map(([text, clause]): [string, Node] => [
        `for (${text}; ; ) {}`,
        loop(clause),
      ]),
      ...decorators.map(([text, expression]): [string, Node] => [
        `@${text} class C {}`,
        f.createClassDeclaration(
          [f.createDecorator(expression)],
          "C",
          undefined,
          undefined,
          [],
        ),
      ]),
    ];

    const failures: string[] = [];
    for (const [authored, tree] of rows) {
      const text = print(tree);
      const expected = meaning(authored);
      let actual: string;
      try {
        actual = meaning(text);
      } catch (error) {
        actual = (error as Error).message;
      }
      if (actual !== expected)
        failures.push(`${authored}: printed ${text}: ${actual}`);
    }

    const bare = print(
      loop(f.createCallExpression(id("f"), undefined, [within()])),
    );
    if (bare !== "for (f(a in b); ; ) {}")
      failures.push(`a call needs no more parentheses: printed ${bare}`);

    assert.equal(failures.length, 0, failures.join("\n"));
  };
