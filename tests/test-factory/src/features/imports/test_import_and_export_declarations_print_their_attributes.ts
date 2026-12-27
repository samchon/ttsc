import { TestValidator } from "@nestia/e2e";

import factory from "../../../../../packages/factory/src/index";
import { id, print, str } from "../../internal/helpers";

/**
 * Verifies import and export declarations take `attributes` where upstream does
 * and print them behind the module specifier.
 *
 * Both factories had no such parameter, so an attributes node that
 * `createImportAttributes` built fitted into no declaration, and one passed as
 * upstream passes it vanished (samchon/ttsc#3658).
 *
 * 1. Print an import with bindings and one without, a named and a star re-export.
 * 2. Print an import and a re-export without attributes.
 *
 * @evidence contracts/testing.md#behavioral-verification TsPrinter prints each declaration and the whole text is compared, so a dropped or misplaced clause fails.
 * @evidence contracts/testing.md#independent-expectations The texts are authored from the grammar of import attributes, which puts `with { ... }` between the specifier and the semicolon.
 * @evidence contracts/testing.md#distinguishing-cases A clause with bindings, no clause, a named and a star re-export share the slot; two declarations without attributes print none.
 * @evidence contracts/testing.md#execution-ownership Factory calls in process. The import type and the JSDoc tag are owned by test_import_attributes_reach_both_upstream_slots.
 */
export const test_import_and_export_declarations_print_their_attributes =
  (): void => {
    const attributes = factory.createImportAttributes([
      factory.createImportAttribute(id("type"), str("json")),
    ]);
    const bindings = factory.createImportClause(undefined, id("data"));
    const names = factory.createNamedExports([
      factory.createExportSpecifier(false, undefined, "a"),
    ]);
    for (const [node, text] of [
      [
        factory.createImportDeclaration(undefined, bindings, "m", attributes),
        'import data from "m" with { type: "json" };',
      ],
      [
        factory.createImportDeclaration(undefined, undefined, "m", attributes),
        'import "m" with { type: "json" };',
      ],
      [
        factory.createExportDeclaration(
          undefined,
          false,
          names,
          "m",
          attributes,
        ),
        'export { a } from "m" with { type: "json" };',
      ],
      [
        factory.createExportDeclaration(
          undefined,
          false,
          undefined,
          "m",
          attributes,
        ),
        'export * from "m" with { type: "json" };',
      ],
      [
        factory.createImportDeclaration(undefined, bindings, "m"),
        'import data from "m";',
      ],
      [
        factory.createExportDeclaration(undefined, false, names, "m"),
        'export { a } from "m";',
      ],
    ] as const)
      TestValidator.equals(`declaration ${text}`, print(node), text);
  };
