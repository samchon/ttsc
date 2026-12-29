import assert from "node:assert/strict";

import factory, {
  type Expression,
  SyntaxKind,
} from "../../../../../packages/factory/src/index";
import { id, num, print, str } from "../../internal/helpers";
import { structure, syntaxErrorOf } from "../../internal/oracle";

const f = factory;

/**
 * Verifies printer disambiguation across additive literal associativity, nested
 * `< ... >` type-argument boundaries, and `for`-header `in` memoization over
 * shared DAG expressions.
 *
 * 1. Print right-nested `+` trees for string literals (associative, omits
 *    redundant parentheses) vs numeric and mixed-kind literals (keeps
 *    parentheses).
 * 2. Print `<` comparisons followed by nested call arguments containing `c > (d)`,
 *    a binary right operand opening with a template literal `c > `x` + e`, a
 *    `PartiallyEmittedExpression` destructuring default target, and a
 *    non-closing neighbor `f(a < b, c)`.
 * 3. Print `for` headers whose initializer reuses one shared AST expression node
 *    twice (without and with `in`) and verify exact parsed structure.
 *
 * @evidence contracts/testing.md#behavioral-verification Prints each authored AST through TsPrinter and verifies exact output text, pinned legacy-parser AST structure, and executable JavaScript destructuring syntax.
 * @evidence contracts/testing.md#independent-expectations Expected strings and explicitly parenthesized reference programs derive directly from ECMAScript/TypeScript operator associativity, generic-call disambiguation, and `for`-header `in` grammar rules.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts matching-kind vs mixed-kind `+` associativity, nested array/call closing openers vs bare neighbors, binary template openers, wrapped destructuring defaults, and shared non-`in` vs `in` `for` initializers.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit test calling factory, TsPrinter, the pinned legacy parser oracle, and Function syntax check with zero files or subprocesses.
 */
export const test_printer_preserves_associativity_type_lists_and_shared_for_in =
  (): void => {
    // 1. CommaToken is associative (omits redundant right parens); string `+`
    // concatenation is associative and omits redundant parens; IEEE-754 numeric
    // `+` and mixed-kind `+` keep parens.
    const sameComma = f.createBinaryExpression(
      id("a"),
      SyntaxKind.CommaToken,
      f.createBinaryExpression(id("b"), SyntaxKind.CommaToken, id("c")),
    );
    assert.equal(print(sameComma), "a, b, c");
    assert.equal(structure(print(sameComma)), structure("((a, b), c)"));

    const sameStringPlus = f.createBinaryExpression(
      str("a"),
      SyntaxKind.PlusToken,
      f.createBinaryExpression(str("b"), SyntaxKind.PlusToken, str("c")),
    );
    assert.equal(print(sameStringPlus), `"a" + "b" + "c"`);

    const sameNumberPlus = f.createBinaryExpression(
      num("1"),
      SyntaxKind.PlusToken,
      f.createBinaryExpression(num("2"), SyntaxKind.PlusToken, num("3")),
    );
    assert.equal(print(sameNumberPlus), "1 + (2 + 3)");

    const mixedPlus = f.createBinaryExpression(
      str("a"),
      SyntaxKind.PlusToken,
      f.createBinaryExpression(num("1"), SyntaxKind.PlusToken, num("2")),
    );
    assert.equal(print(mixedPlus), `"a" + (1 + 2)`);

    // 2. `< ... >` disambiguation through array children, binary template openers,
    // PartiallyEmittedExpression destructuring defaults, and non-closing neighbors.
    const less = (): Expression =>
      f.createBinaryExpression(id("a"), SyntaxKind.LessThanToken, id("b"));
    const greaterParen = (): Expression =>
      f.createBinaryExpression(
        id("c"),
        SyntaxKind.GreaterThanToken,
        f.createParenthesizedExpression(id("d")),
      );

    // Array child (`arguments` of `g(...)`) holds the closing `>` opener.
    const nestedArrayClosing = f.createExpressionStatement(
      f.createCallExpression(id("f"), undefined, [
        less(),
        f.createCallExpression(id("g"), undefined, [greaterParen()]),
      ]),
    );
    const nestedArrayPrinted = print(nestedArrayClosing);
    assert.equal(nestedArrayPrinted, "f((a < b), g(c > (d)));");
    assert.equal(
      structure(nestedArrayPrinted),
      structure("f((a < b), g((c > (d))));"),
    );

    // Binary expression on the right of `>` whose leftmost leaf is a template literal.
    const binaryTemplateOpener = f.createExpressionStatement(
      f.createCallExpression(id("f"), undefined, [
        less(),
        f.createBinaryExpression(
          id("c"),
          SyntaxKind.GreaterThanToken,
          f.createBinaryExpression(
            f.createNoSubstitutionTemplateLiteral("x"),
            SyntaxKind.PlusToken,
            id("e"),
          ),
        ),
      ]),
    );
    const binaryTemplatePrinted = print(binaryTemplateOpener);
    assert.equal(binaryTemplatePrinted, "f((a < b), c > `x` + e);");
    assert.equal(
      structure(binaryTemplatePrinted),
      structure("f((a < b), (c > (`x` + e)));"),
    );

    // PartiallyEmittedExpression wrapping a destructuring assignment default target.
    const wrappedTargetDefault = f.createExpressionStatement(
      f.createBinaryExpression(
        f.createArrayLiteralExpression([
          f.createPartiallyEmittedExpression(
            f.createBinaryExpression(id("x"), SyntaxKind.EqualsToken, less()),
          ),
          f.createElementAccessExpression(id("y"), greaterParen()),
        ]),
        SyntaxKind.EqualsToken,
        id("o"),
      ),
    );
    const wrappedTargetPrinted = print(wrappedTargetDefault);
    assert.equal(wrappedTargetPrinted, "[x = (a < b), y[c > (d)]] = o;");
    assert.equal(syntaxErrorOf(wrappedTargetPrinted), undefined);
    new Function(wrappedTargetPrinted);

    // No later closing `>` opener: `<` stays unparenthesized.
    const unclosedLess = f.createExpressionStatement(
      f.createCallExpression(id("f"), undefined, [less(), id("c")]),
    );
    assert.equal(print(unclosedLess), "f(a < b, c);");

    // Object literal with shorthand skip followed by computed property name closing
    // a type list, and with a trailing spread assignment (laterNameClosesTypeList).
    const shorthandComputed = f.createObjectLiteralExpression([
      f.createPropertyAssignment("x", less()),
      f.createShorthandPropertyAssignment("s"),
      f.createPropertyAssignment(
        f.createComputedPropertyName(greaterParen()),
        num("1"),
      ),
    ]);
    assert.equal(print(shorthandComputed), "{ x: (a < b), s, [c > (d)]: 1 }");
    assert.equal(
      structure(`(${print(shorthandComputed)})`),
      structure("({ x: (a < b), s, [(c > (d))]: 1 })"),
    );

    const shorthandSpread = f.createObjectLiteralExpression([
      f.createPropertyAssignment("x", less()),
      f.createShorthandPropertyAssignment("s"),
      f.createSpreadAssignment(id("rest")),
    ]);
    assert.equal(print(shorthandSpread), "{ x: a < b, s, ...rest }");

    // Trailing shorthand-only members exhaust laterNameClosesTypeList and return false.
    const shorthandOnlyTail = f.createObjectLiteralExpression([
      f.createPropertyAssignment("x", less()),
      f.createShorthandPropertyAssignment("s"),
    ]);
    assert.equal(print(shorthandOnlyTail), "{ x: a < b, s }");

    // Multi-line raw JsxText inside a JSDoc type expression exercises jsDocLines `raw`.
    const jsxInJsDoc = f.createJSDocComment(undefined, [
      f.createJSDocTypeTag(
        undefined,
        f.createJSDocTypeExpression(
          f.createTypeLiteralNode([
            f.createPropertySignature(
              undefined,
              f.createComputedPropertyName(
                f.createJsxElement(
                  f.createJsxOpeningElement(
                    id("div"),
                    undefined,
                    f.createJsxAttributes([]),
                  ),
                  [f.createJsxText("a\nb")],
                  f.createJsxClosingElement(id("div")),
                ),
              ),
              undefined,
              f.createKeywordTypeNode(SyntaxKind.NumberKeyword),
            ),
          ]),
        ),
      ),
    ]);
    assert.equal(
      print(jsxInJsDoc),
      [
        "/**",
        " * @type {{",
        "   * [<div>",
        "     * a",
        "     * b",
        "   * </div>]: number;",
        " * }}",
        " */",
      ].join("\n"),
    );

    // Work-count guard: shared subtrees hit `containsClosingOpener` and
    // `startsWithOpener` memo caches instead of re-traversing repeated nodes.
    let sharedRightReads = 0;
    const sharedRight = new Proxy(
      f.createBinaryExpression(id("d"), SyntaxKind.PlusToken, id("e")),
      {
        get(target, property, receiver) {
          if (property === "kind") sharedRightReads++;
          return Reflect.get(target, property, receiver);
        },
      },
    );
    const closingA = f.createBinaryExpression(
      id("c"),
      SyntaxKind.GreaterThanToken,
      sharedRight,
    );
    const closingB = f.createBinaryExpression(
      id("k"),
      SyntaxKind.GreaterThanToken,
      sharedRight,
    );
    const sharedTailExpr = f.createBinaryExpression(
      less(),
      SyntaxKind.BarToken,
      f.createBinaryExpression(
        f.createBinaryExpression(closingA, SyntaxKind.PlusToken, closingA),
        SyntaxKind.PlusToken,
        closingB,
      ),
    );
    assert.equal(
      print(f.createExpressionStatement(sharedTailExpr)),
      "a < b | (c > d + e) + (c > d + e) + (k > d + e);",
    );
    assert.ok(sharedRightReads > 0);

    // 3. Shared DAG expression in a `for` initializer exercises exposesIn memoization.
    const sharedSafe = f.createBinaryExpression(
      id("a"),
      SyntaxKind.PlusToken,
      id("b"),
    );
    const forSharedSafe = f.createForStatement(
      f.createBinaryExpression(
        f.createBinaryExpression(id("x"), SyntaxKind.EqualsToken, sharedSafe),
        SyntaxKind.CommaToken,
        f.createBinaryExpression(id("y"), SyntaxKind.EqualsToken, sharedSafe),
      ),
      undefined,
      undefined,
      f.createBlock([]),
    );
    const forSafePrinted = print(forSharedSafe);
    assert.equal(forSafePrinted, "for (x = a + b, y = a + b; ; ) {}");
    assert.equal(syntaxErrorOf(forSafePrinted), undefined);

    const sharedIn = f.createBinaryExpression(
      id("k"),
      SyntaxKind.InKeyword,
      id("o"),
    );
    const forSharedIn = f.createForStatement(
      f.createBinaryExpression(
        f.createBinaryExpression(id("x"), SyntaxKind.EqualsToken, sharedIn),
        SyntaxKind.CommaToken,
        f.createBinaryExpression(id("y"), SyntaxKind.EqualsToken, sharedIn),
      ),
      undefined,
      undefined,
      f.createBlock([]),
    );
    const forInPrinted = print(forSharedIn);
    assert.equal(syntaxErrorOf(forInPrinted), undefined);
    assert.equal(
      structure(forInPrinted),
      structure("for ((x = (k in o), y = (k in o)); ; ) {}"),
    );
  };
