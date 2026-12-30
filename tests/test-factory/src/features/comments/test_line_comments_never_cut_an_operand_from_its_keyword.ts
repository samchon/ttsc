import assert from "node:assert/strict";
import ts from "ts-legacy";

import factory, {
  type Expression,
  type Node,
  SyntaxKind,
  addSyntheticLeadingComment,
  addSyntheticTrailingComment,
} from "../../../../../packages/factory/src/index";
import { id, mod, print, ref } from "../../internal/helpers";
import { parseClean } from "../../internal/oracle";

const f = factory;

/** A comment that ends its line. */
const lined = <T extends Node>(node: T): T =>
  addSyntheticLeadingComment(node, SyntaxKind.SingleLineCommentTrivia, " c");

/** The operand a keyword's statement holds once its text is parsed. */
const operandOf = (text: string): ts.Expression | undefined => {
  const generator = parseClean(`function* g() {\n${text}\n}`, ts.ScriptKind.TSX)
    .statements[0] as ts.FunctionDeclaration;
  const statements = generator.body!.statements;
  assert.equal(statements.length, 1, text);
  // The other two statements name their operand alike.
  let operand = (statements[0] as ts.ReturnStatement).expression;
  if (operand !== undefined && ts.isYieldExpression(operand))
    operand = operand.expression;
  while (operand !== undefined && ts.isParenthesizedExpression(operand))
    operand = operand.expression;
  return operand;
};

/**
 * Verifies `return`, `throw` and `yield` keep their operand when a comment at
 * its first printed name ends a line.
 *
 * The grammar ends the statement at a line break after these keywords, so the
 * operand needs parentheses. The comment can sit on a node far below the
 * operand itself, wherever that node is the first one printed
 * (samchon/ttsc#2869).
 *
 * 1. Put a line comment on the first printed node of every kind of operand.
 * 2. Put each comment that holds a line break, and one that holds none, before a
 *    plain name.
 *
 * @evidence contracts/testing.md#behavioral-verification TsPrinter prints each statement, and the legacy parser reads the text inside a generator; one statement with the operand must remain.
 * @evidence contracts/testing.md#independent-expectations The authored kind of each operand is compared with the kind the legacy parser finds.
 * @evidence contracts/testing.md#distinguishing-cases Every kind whose first printed node is a child, all three keywords, and a comment without a line break, which needs no parentheses.
 * @evidence contracts/testing.md#execution-ownership Factory calls and the legacy parser in process.
 */
export const test_line_comments_never_cut_an_operand_from_its_keyword =
  (): void => {
    const a = () => lined(id("a"));
    const link = f.createToken(SyntaxKind.QuestionDotToken);
    const body = f.createBlock([]);
    const operands: [string, () => Expression][] = [
      ["Identifier", a],
      ["Identifier", () => f.createPartiallyEmittedExpression(a())],
      ["AsExpression", () => f.createAsExpression(a(), ref("T"))],
      ["SatisfiesExpression", () => f.createSatisfiesExpression(a(), ref("T"))],
      ["NonNullExpression", () => f.createNonNullExpression(a())],
      [
        "NonNullExpression",
        () => f.createNonNullChain(f.createPropertyAccessChain(a(), link, "b")),
      ],
      [
        "PropertyAccessExpression",
        () => f.createPropertyAccessExpression(a(), "b"),
      ],
      [
        "PropertyAccessExpression",
        () => f.createPropertyAccessChain(a(), link, "b"),
      ],
      [
        "ElementAccessExpression",
        () => f.createElementAccessExpression(a(), id("b")),
      ],
      [
        "ElementAccessExpression",
        () => f.createElementAccessChain(a(), link, id("b")),
      ],
      ["CallExpression", () => f.createCallExpression(a(), undefined, [])],
      ["CallExpression", () => f.createCallChain(a(), link, undefined, [])],
      [
        "BinaryExpression",
        () => f.createBinaryExpression(a(), SyntaxKind.PlusToken, id("b")),
      ],
      ["BinaryExpression", () => f.createCommaListExpression([a(), id("b")])],
      [
        "ConditionalExpression",
        () =>
          f.createConditionalExpression(
            a(),
            undefined,
            id("b"),
            undefined,
            id("c"),
          ),
      ],
      [
        "PostfixUnaryExpression",
        () => f.createPostfixUnaryExpression(a(), SyntaxKind.PlusPlusToken),
      ],
      [
        "TaggedTemplateExpression",
        () =>
          f.createTaggedTemplateExpression(
            a(),
            undefined,
            f.createNoSubstitutionTemplateLiteral("t"),
          ),
      ],
      [
        "TemplateExpression",
        () =>
          f.createTemplateExpression(lined(f.createTemplateHead("")), [
            f.createTemplateSpan(id("b"), f.createTemplateTail("")),
          ]),
      ],
      [
        "FunctionExpression",
        () =>
          f.createFunctionExpression(
            [lined(mod(SyntaxKind.AsyncKeyword))],
            undefined,
            undefined,
            undefined,
            [],
            undefined,
            body,
          ),
      ],
      [
        "ArrowFunction",
        () =>
          f.createArrowFunction(
            [lined(mod(SyntaxKind.AsyncKeyword))],
            undefined,
            [],
            undefined,
            undefined,
            body,
          ),
      ],
      [
        "ClassExpression",
        () =>
          f.createClassExpression(
            [lined(f.createDecorator(id("d")))],
            undefined,
            undefined,
            undefined,
            [],
          ),
      ],
      [
        "JsxElement",
        () =>
          f.createJsxElement(
            lined(
              f.createJsxOpeningElement(
                id("p"),
                undefined,
                f.createJsxAttributes([]),
              ),
            ),
            [],
            f.createJsxClosingElement(id("p")),
          ),
      ],
      [
        "JsxFragment",
        () =>
          f.createJsxFragment(
            lined(f.createJsxOpeningFragment()),
            [],
            f.createJsxJsxClosingFragment(),
          ),
      ],
    ];
    const keywords: [string, (operand: Expression) => Node][] = [
      ["return", f.createReturnStatement],
      ["throw", f.createThrowStatement],
      [
        "yield",
        (operand) =>
          f.createExpressionStatement(
            f.createYieldExpression(undefined, operand),
          ),
      ],
    ];
    const kindAfter = (text: string): string | undefined => {
      const operand = operandOf(text);
      return operand && ts.SyntaxKind[operand.kind];
    };
    const failures: string[] = [];
    for (const [keyword, state] of keywords)
      for (const [kind, operand] of operands) {
        const text = print(state(operand()));
        try {
          assert.equal(kindAfter(text), kind);
        } catch (error) {
          failures.push(`${keyword} ${kind}: ${text}\n${String(error)}`);
        }
      }
    assert.deepEqual(failures, []);

    for (const [comment, ends, expected] of [
      [" c ", false, "return /* c */ a;"],
      [" c ", true, "return (/* c */\na);"],
      [" c\n", false, "return (/* c\n*/ a);"],
      [" c\u2028", false, "return (/* c\u2028*/ a);"],
      [" c\u2029", false, "return (/* c\u2029*/ a);"],
    ] as const) {
      const printed = print(
        f.createReturnStatement(
          addSyntheticLeadingComment(
            id("a"),
            SyntaxKind.MultiLineCommentTrivia,
            comment,
            ends,
          ),
        ),
      );
      assert.equal(printed, expected);
      assert.equal(new Function("a", printed)(42), 42, printed);
    }

    for (const sep of ["\u2028", "\u2029"]) {
      const brokenLabel = addSyntheticLeadingComment(
        id("L"),
        SyntaxKind.MultiLineCommentTrivia,
        ` c${sep}`,
      );
      assert.equal(
        print(f.createBreakStatement(brokenLabel)),
        `/* c${sep}*/ break L;`,
      );
      const brokenPostfix = f.createPostfixUnaryExpression(
        addSyntheticTrailingComment(
          id("x"),
          SyntaxKind.MultiLineCommentTrivia,
          ` c${sep}`,
        ),
        SyntaxKind.PlusPlusToken,
      );
      assert.equal(print(brokenPostfix), `(x /* c${sep}*/)++`);
    }
  };
