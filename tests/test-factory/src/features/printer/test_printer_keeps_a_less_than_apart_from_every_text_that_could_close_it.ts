import assert from "node:assert/strict";

import factory, {
  type Expression,
  type Node,
  type ObjectLiteralElement,
  SyntaxKind,
} from "../../../../../packages/factory/src/index";
import { id, mod, num, print } from "../../internal/helpers";
import { structure, syntaxErrorOf } from "../../internal/oracle";

const f = factory;

const link = () => f.createToken(SyntaxKind.QuestionDotToken);
const wrapped = () => f.createParenthesizedExpression(id("d"));
const less = () =>
  f.createBinaryExpression(id("a"), SyntaxKind.LessThanToken, id("b"));
const greater = (right: Expression = wrapped()) =>
  f.createBinaryExpression(id("c"), SyntaxKind.GreaterThanToken, right);
const assign = (left: Expression, right: Expression) =>
  f.createBinaryExpression(left, SyntaxKind.EqualsToken, right);
const call = (...elements: Expression[]) =>
  f.createCallExpression(id("f"), undefined, elements);
const object = (...members: ObjectLiteralElement[]) =>
  f.createObjectLiteralExpression(members);
const computed = () => f.createComputedPropertyName(greater());
const closing = (value: Expression = num("1")) =>
  f.createPropertyAssignment(computed(), value);
const statement = (expression: Expression) =>
  f.createExpressionStatement(expression);

/** The program a text means, inside a function that allows `yield`. */
const meaning = (text: string): string =>
  structure(`async function* g() { ${text} }`);

/**
 * Verifies a `<` comparison stays a comparison whatever later text could close
 * it as a list of type arguments, and that nothing is parenthesized where no
 * text does.
 *
 * TypeScript reads `a < b, c > (d)` as the call `a<b, c>(d)`. What closes the
 * list is any `>` whose right side prints a `(` or a template first, and its
 * type parser recovers from a missing `]`, so `c > (d)` also closes it from
 * inside an index or a computed name. The comparison itself can end the operand
 * of a spread, a `yield`, a conditional or an arrow.
 *
 * 1. Follow the comparison with a `>` before each expression that opens with a
 *    parenthesis or a template.
 * 2. End each kind of operand with the comparison, in arguments, comma lists,
 *    object literals and binding patterns.
 * 3. Print a default inside a destructuring target, whose target may not stand in
 *    the parentheses, and let the engine compile it.
 * 4. Print neighbors that nothing closes and compare the exact text.
 *
 * @evidence contracts/testing.md#behavioral-verification TsPrinter prints each tree, and the pinned legacy parser must read the text without an error as the authored program.
 * @evidence contracts/testing.md#independent-expectations Each program is authored with every group in parentheses, which the comparison drops from both texts, and the engine judges the destructuring targets.
 * @evidence contracts/testing.md#distinguishing-cases Twelve closing operands, nine places a comparison can end in, a shorthand name between, two destructuring targets, and four texts that must stay bare.
 * @evidence contracts/testing.md#execution-ownership Factory calls, the legacy parser and the Function constructor in process.
 */
export const test_printer_keeps_a_less_than_apart_from_every_text_that_could_close_it =
  (): void => {
    const failures: string[] = [];
    const judge = (title: string, body: () => string | undefined): void => {
      let failure: string | undefined;
      try {
        failure = body();
      } catch (error) {
        failure = (error as Error).message;
      }
      if (failure !== undefined) failures.push(`${title}: ${failure}`);
    };

    // What closes the list.
    const openers: [string, Expression][] = [
      [
        "`${d}`",
        f.createTemplateExpression(f.createTemplateHead(""), [
          f.createTemplateSpan(id("d"), f.createTemplateTail("")),
        ]),
      ],
      [
        "((d) * e)",
        f.createBinaryExpression(wrapped(), SyntaxKind.AsteriskToken, id("e")),
      ],
      [
        "((d)++)",
        f.createPostfixUnaryExpression(wrapped(), SyntaxKind.PlusPlusToken),
      ],
      ["((d)())", f.createCallExpression(wrapped(), undefined, [])],
      ["((d).e)", f.createPropertyAccessExpression(wrapped(), "e")],
      ["((d)[e])", f.createElementAccessExpression(wrapped(), id("e"))],
      ["((d)!)", f.createNonNullExpression(wrapped())],
      ["((d)?.e)", f.createPropertyAccessChain(wrapped(), link(), "e")],
      ["((d)?.[e])", f.createElementAccessChain(wrapped(), link(), id("e"))],
      ["((d)?.())", f.createCallChain(wrapped(), link(), undefined, [])],
      [
        "((d)?.e!)",
        f.createNonNullChain(
          f.createPropertyAccessChain(wrapped(), link(), "e"),
        ),
      ],
      [
        "((d)`t`)",
        f.createTaggedTemplateExpression(
          wrapped(),
          undefined,
          f.createNoSubstitutionTemplateLiteral("t"),
        ),
      ],
    ];
    const rows: [string, Node][] = openers.map(([text, right]) => [
      `f((a < b), (c > ${text}));`,
      statement(call(less(), greater(right))),
    ]);

    // Where the comparison ends.
    rows.push(
      [
        "f(...(a < b), (c > (d)));",
        statement(call(f.createSpreadElement(less()), greater())),
      ],
      [
        "f((yield (a < b)), (c > (d)));",
        statement(call(f.createYieldExpression(undefined, less()), greater())),
      ],
      [
        "f((k ? x : (a < b)), (c > (d)));",
        statement(
          call(
            f.createConditionalExpression(
              id("k"),
              undefined,
              id("x"),
              undefined,
              less(),
            ),
            greater(),
          ),
        ),
      ],
      [
        "f((() => (a < b)), (c > (d)));",
        statement(
          call(
            f.createArrowFunction(
              undefined,
              undefined,
              [],
              undefined,
              undefined,
              less(),
            ),
            greater(),
          ),
        ),
      ],
      [
        "((x, (a < b)), (c > (d)));",
        statement(
          f.createCommaListExpression([
            f.createCommaListExpression([id("x"), less()]),
            greater(),
          ]),
        ),
      ],
      [
        "f({ x: (a < b), [c > (d)]: 1 });",
        statement(
          call(object(f.createPropertyAssignment("x", less()), closing())),
        ),
      ],
      [
        "f({ x: (a < b), y, [c > (d)]: 1 });",
        statement(
          call(
            object(
              f.createPropertyAssignment("x", less()),
              f.createShorthandPropertyAssignment("y"),
              closing(),
            ),
          ),
        ),
      ],
      [
        "f({ ...(a < b), [c > (d)]: 1 });",
        statement(call(object(f.createSpreadAssignment(less()), closing()))),
      ],
      [
        "f({ x: (a < b), async [c > (d)]() {} });",
        statement(
          call(
            object(
              f.createPropertyAssignment("x", less()),
              f.createMethodDeclaration(
                [mod(SyntaxKind.AsyncKeyword)],
                undefined,
                computed(),
                undefined,
                undefined,
                [],
                undefined,
                f.createBlock([]),
              ),
            ),
          ),
        ),
      ],
      [
        "var { x = (a < b), y, [c > (d)]: z } = o;",
        f.createVariableStatement(undefined, [
          f.createVariableDeclaration(
            f.createObjectBindingPattern([
              f.createBindingElement(undefined, undefined, "x", less()),
              f.createBindingElement(undefined, undefined, "y"),
              f.createBindingElement(undefined, computed(), "z"),
            ]),
            undefined,
            undefined,
            id("o"),
          ),
        ]),
      ],
    );
    for (const [authored, tree] of rows)
      judge(authored, () => {
        const text = print(tree);
        return meaning(text) === meaning(authored)
          ? undefined
          : `printed ${text}`;
      });

    // A target takes no parentheses, so only its default does.
    const targets: [string, Expression][] = [
      [
        "f([x = (a < b), y[c > (d)]] = o);",
        f.createArrayLiteralExpression([
          assign(id("x"), less()),
          f.createElementAccessExpression(id("y"), greater()),
        ]),
      ],
      [
        "f({ x = (a < b), y: z = (a < b), [c > (d)]: w } = o);",
        object(
          f.createShorthandPropertyAssignment("x", less()),
          f.createPropertyAssignment("y", assign(id("z"), less())),
          closing(id("w")),
        ),
      ],
    ];
    for (const [authored, target] of targets)
      judge(authored, () => {
        const text = print(statement(call(assign(target, id("o")))));
        const refused = syntaxErrorOf(text);
        if (refused !== undefined) return `printed ${text}: ${refused}`;
        return meaning(text) === meaning(authored)
          ? undefined
          : `printed ${text}`;
      });

    // Nothing closes the list here.
    const bare: [string, Expression][] = [
      [
        "f(a < b, c > d.e());",
        call(
          less(),
          greater(
            f.createCallExpression(
              f.createPropertyAccessExpression(id("d"), "e"),
              undefined,
              [],
            ),
          ),
        ),
      ],
      [
        "f({ x: a < b, [c > d]: 1 });",
        call(
          object(
            f.createPropertyAssignment("x", less()),
            f.createPropertyAssignment(
              f.createComputedPropertyName(greater(id("d"))),
              num("1"),
            ),
          ),
        ),
      ],
      [
        "f({ x: a < b, y: z, [c > (d)]: 1 });",
        call(
          object(
            f.createPropertyAssignment("x", less()),
            f.createPropertyAssignment("y", id("z")),
            closing(),
          ),
        ),
      ],
      [
        "f({ x: a < b, ...c > (d) });",
        call(
          object(
            f.createPropertyAssignment("x", less()),
            f.createSpreadAssignment(greater()),
          ),
        ),
      ],
    ];
    for (const [authored, tree] of bare)
      judge(authored, () => {
        const text = print(statement(tree));
        meaning(text);
        return text === authored ? undefined : `printed ${text}`;
      });

    assert.equal(failures.length, 0, failures.join("\n"));
  };
