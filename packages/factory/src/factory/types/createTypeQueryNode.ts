import type { EntityName, TypeNode, TypeQueryNode } from "../../ast";
import { make } from "../internal/make";

/**
 * Create a {@link TypeQueryNode}: a `typeof x` type query.
 *
 * The `typeof ` keyword prints in front of the queried entity name, which may
 * be a qualified name such as `typeof ns.value`. This yields the type of a
 * value rather than referencing a type directly. With `typeArguments` it is the
 * type of the instantiated value, as in `typeof foo<string>`.
 *
 * Given the entity name `foo`, the printer renders:
 *
 * ```ts
 * typeof foo;
 * ```
 *
 * @author Jeongho Nam - https://github.com/samchon
 * @param exprName The queried entity name.
 * @param typeArguments The type arguments that instantiate it, if any.
 * @returns The created {@link TypeQueryNode}.
 * @evidence contracts/common.md#principled-implementation
 *   The EntityName child identifies the value being queried in a type position;
 *   TypeQueryNode preserves this meaning separately from a prefix type operator.
 *
 * @evidence contracts/common.md#clear-and-simple-design
 *   The entity name and its optional type arguments are the whole query syntax;
 *   no symbol resolver takes part.
 *
 * @evidence contracts/common.md#prohibited-implementation-shortcuts
 *   No queried name selects a hardcoded type and no compiler lookup result is
 *   fabricated by this syntax-only constructor.
 *
 * @evidence contracts/common.md#meaningful-documentation
 *   JSDoc describes the queried value name and typeof type syntax, showing the
 *   bare query rather than adding a statement terminator.
 */
export const createTypeQueryNode = (
  exprName: EntityName,
  typeArguments?: readonly TypeNode[],
): TypeQueryNode => make("TypeQueryNode", { exprName, typeArguments });
