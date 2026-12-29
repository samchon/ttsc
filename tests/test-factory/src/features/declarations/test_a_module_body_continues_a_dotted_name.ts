import { TestValidator } from "@nestia/e2e";
import ts from "ts-legacy";

import factory, { NodeFlags } from "../../../../../packages/factory/src/index";
import type { ModuleBody } from "../../../../../packages/factory/src/index";
import { id, print } from "../../internal/helpers";
import { parseClean } from "../../internal/oracle";

/**
 * Verifies a module declaration that is the body of another one continues its
 * name.
 *
 * `namespace A.B { ... }` is such a tree. The printer wrote the keyword again,
 * as in `namespace A namespace B { ... }`, which does not parse
 * (samchon/ttsc#3658).
 *
 * 1. Print two and three names, with both keywords and without a block.
 * 2. Parse the text and read back the names from the outer to the inner one.
 *
 * @evidence contracts/testing.md#behavioral-verification TsPrinter prints each tree; the whole text and the names that the legacy parser reads from it are compared.
 * @evidence contracts/testing.md#independent-expectations The texts are authored from the namespace grammar, and the parser is the pinned legacy compiler.
 * @evidence contracts/testing.md#distinguishing-cases Two against three names, `namespace` against `module`, and a block against none; a single name is owned by test_namespace_flag.
 * @evidence contracts/testing.md#execution-ownership Factory calls and the legacy parser in process.
 */
export const test_a_module_body_continues_a_dotted_name = (): void => {
  const nested = (
    names: string[],
    flags: NodeFlags,
    block?: ModuleBody,
  ): ModuleBody =>
    names.reduceRight<ModuleBody | undefined>(
      (body, name) =>
        factory.createModuleDeclaration(undefined, name, body, flags),
      block,
    )!;
  const block = factory.createModuleBlock([
    factory.createExpressionStatement(id("x")),
  ]);
  const namesOf = (text: string): string[] => {
    const names: string[] = [];
    let node: ts.Node | undefined = parseClean(text).statements[0];
    for (; node !== undefined && ts.isModuleDeclaration(node); node = node.body)
      names.push(node.name.text);
    return names;
  };
  for (const [names, flags, keyword] of [
    [["A", "B"], NodeFlags.Namespace, "namespace"],
    [["A", "B", "C"], NodeFlags.Namespace, "namespace"],
    [["A", "B"], NodeFlags.None, "module"],
  ] as [string[], NodeFlags, string][]) {
    const dotted = names.join(".");
    const text = print(nested(names, flags, block));
    TestValidator.equals(
      `dotted name ${dotted}`,
      text,
      `${keyword} ${dotted} {\n  x;\n}`,
    );
    TestValidator.equals(`parsed names of ${dotted}`, namesOf(text), names);
  }
  TestValidator.equals(
    "dotted name without a block",
    print(nested(["A", "B"], NodeFlags.Namespace)),
    "namespace A.B;",
  );
};
