import type {
  Expression,
  ImportAttributes,
  ImportClause,
  ImportDeclaration,
  ModifierLike,
} from "../../ast";
import { make } from "../internal/make";
import { createStringLiteral } from "../literals/createStringLiteral";

/**
 * Create an {@link ImportDeclaration}: an `import ... from "..."` statement.
 *
 * The `importClause` carries the default binding, namespace binding, and named
 * bindings. Omit it to emit a side-effect-only import that just runs the module
 * for its effects. The `moduleSpecifier` is the `from` target; pass a raw
 * string and it is wrapped in a string literal for you, or pass an expression
 * node directly. The `attributes` print behind it as `with { ... }`.
 *
 * Given a named import of `a` from `"./mod"`, this prints:
 *
 * ```ts
 * import { a } from "./mod";
 * ```
 *
 * @author Jeongho Nam - https://github.com/samchon
 * @param modifiers The leading modifiers and decorators, if any.
 * @param importClause The import clause; omitted for a side-effect-only import.
 * @param moduleSpecifier The module specifier (the `from` target).
 * @param attributes The import attributes, if any.
 * @returns The created {@link ImportDeclaration}.
 * @evidence contracts/common.md#principled-implementation
 *   Undefined importClause represents a side-effect import. String module
 *   targets become StringLiteral while supplied expression nodes stay unchanged.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   Bindings are delegated to ImportClause and quote representation to the
 *   string builder; this node only joins them into the import statement.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   A module target describes source syntax, not a loader or resolution patch.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   Native prose explains omitted bindings and string normalization, with a
 *   concrete import example and separate acknowledgment paragraphs.
 */
export const createImportDeclaration = (
  modifiers: readonly ModifierLike[] | undefined,
  importClause: ImportClause | undefined,
  moduleSpecifier: Expression | string,
  attributes?: ImportAttributes,
): ImportDeclaration =>
  make("ImportDeclaration", {
    modifiers,
    importClause,
    moduleSpecifier:
      typeof moduleSpecifier === "string"
        ? createStringLiteral(moduleSpecifier)
        : moduleSpecifier,
    attributes,
  });
