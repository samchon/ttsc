import assert from "node:assert/strict";
import ts from "ts-legacy";

import factory, {
  type Node,
  SyntaxKind,
  type TypeElement,
  addSyntheticLeadingComment,
} from "../../../../../packages/factory/src/index";
import { id, kw, print, ref } from "../../internal/helpers";
import { parseClean } from "../../internal/oracle";

const f = factory;

const property = (name: string) =>
  f.createPropertySignature(
    undefined,
    name,
    undefined,
    kw(SyntaxKind.StringKeyword),
  );
/** A label whose comment ends its line. */
const label = () =>
  addSyntheticLeadingComment(
    id("outer"),
    SyntaxKind.SingleLineCommentTrivia,
    " c",
  );

/**
 * Verifies the text of members, tags, types and jumps whose neighbors are
 * absent, placeholders or comments, and the refusal of a kind no printer
 * knows.
 *
 * An identifier among type members asks for an empty line, a placeholder prints
 * nothing, and a union of one type is that type. A comment that ends its line
 * may not stand between `break` and its label, where the grammar ends the
 * statement.
 *
 * 1. Print an interface with a spacer and a placeholder, and a mapped type with
 *    members.
 * 2. Print a tag whose comment is a list of nodes, and a union of one type.
 * 3. Print both jumps to a label with a line comment, and parse them.
 * 4. Print a node of an unknown kind.
 *
 * @evidence contracts/testing.md#behavioral-verification TsPrinter prints each node; the texts are compared whole, the jumps must parse to one statement with its label, and the unknown kind must throw.
 * @evidence contracts/testing.md#independent-expectations The texts are authored from the documentation of the builders and the grammar of the two jump statements.
 * @evidence contracts/testing.md#distinguishing-cases A spacer beside a placeholder, members with and without a placeholder, both jumps, and a kind outside the union.
 * @evidence contracts/testing.md#execution-ownership Factory calls and the legacy parser in process.
 */
export const test_printer_spaces_members_and_refuses_an_unknown_kind =
  (): void => {
    const parameter = f.createTypeParameterDeclaration(
      undefined,
      "K",
      ref("T"),
    );
    const mapped = (...members: TypeElement[]) =>
      f.createMappedTypeNode(
        undefined,
        parameter,
        undefined,
        undefined,
        ref("X"),
        members,
      );
    const rows: [string, Node][] = [
      [
        "interface I {\n  a: string;\n\n  b: string;\n}",
        f.createInterfaceDeclaration(undefined, "I", undefined, undefined, [
          property("a"),
          id("\n") as never,
          f.createNotEmittedTypeElement(),
          property("b"),
        ]),
      ],
      [
        "{ [K in T]: X; a: string; b: string; }",
        mapped(property("a"), property("b")),
      ],
      [
        "{ [K in T]: X; a: string; }",
        mapped(f.createNotEmittedTypeElement(), property("a")),
      ],
      ["{ [K in T]: X }", mapped(f.createNotEmittedTypeElement())],
      ["T", f.createUnionTypeNode([ref("T")])],
      [
        "/**\n * @deprecated use {@link b}\n */",
        f.createJSDocComment(undefined, [
          f.createJSDocDeprecatedTag(undefined, [
            f.createJSDocText("use "),
            f.createJSDocLink(id("b"), ""),
          ]),
        ]),
      ],
    ];
    const failures: string[] = [];
    for (const [expected, tree] of rows) {
      const text = print(tree);
      if (text !== expected)
        failures.push(
          `expected ${JSON.stringify(expected)}, printed ${JSON.stringify(text)}`,
        );
    }

    for (const [word, tree] of [
      ["break", f.createBreakStatement(label())],
      ["continue", f.createContinueStatement(label())],
    ] as const) {
      const text = print(tree);
      const loop = parseClean(`outer: for (;;) {\n${text}\n}`)
        .statements[0] as ts.LabeledStatement;
      const body = (loop.statement as ts.ForStatement).statement as ts.Block;
      const jump = body.statements[0] as ts.BreakOrContinueStatement;
      if (
        body.statements.length !== 1 ||
        jump.label?.text !== "outer" ||
        !text.includes("// c")
      )
        failures.push(`${word} lost its label or comment: ${text}`);
    }

    assert.throws(() => print({ kind: "Nope" } as never), /"Nope"/);
    assert.equal(failures.length, 0, failures.join("\n"));
  };
