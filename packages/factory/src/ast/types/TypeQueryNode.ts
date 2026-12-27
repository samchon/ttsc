import type { EntityName } from "../names/EntityName";
import type { TypeNode } from "./TypeNode";

/**
 * A `typeof` type query (type space), e.g. `typeof value`.
 *
 * Built by {@link factory.createTypeQueryNode}.
 *
 * @author Jeongho Nam - https://github.com/samchon
 * @evidence contracts/common.md#principled-implementation EntityName retains a bare or qualified name after type-space typeof; this shape does not evaluate a runtime expression or resolve its binding.
 * @evidence contracts/common.md#clear-and-simple-design The queried name delegates qualification to EntityName, and the optional type arguments instantiate it, without compiler state.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The query records supplied names instead of substituting fixture-specific inferred types.
 * @evidence contracts/common.md#meaningful-documentation JSDoc distinguishes type-space typeof from value expressions and identifies the queried name; native spacing follows the documentation skill.
 */
export interface TypeQueryNode {
  /** Discriminant tag; always `"TypeQueryNode"`. */
  kind: "TypeQueryNode";

  /** The queried entity name. */
  exprName: EntityName;

  /** Type arguments that instantiate the queried value, if any. */
  typeArguments?: readonly TypeNode[];
}
