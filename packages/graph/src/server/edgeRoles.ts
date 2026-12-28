import type { TtscGraphEdgeKind } from "../structures/TtscGraphEdgeKind";

/** What an edge of one kind says about its two nodes. */
interface IEdgeRoles {
  /** Nesting or packaging, which is no dependency. */
  structure?: true;

  /** The code of the source runs, builds, reads or renders the target. */
  execution?: true;

  /** The source makes the target run. Every invocation is an execution. */
  invocation?: true;

  /** The source names the target as a type or as a base. */
  type?: true;

  /** The source implements the target. Every implementation is a type edge. */
  implementation?: true;
}

/**
 * The roles of every edge kind, for all operations of the server.
 *
 * `doc_ref` has no role: a comment names its target and the code does not.
 * `dispatches` exists in a trace only and continues a call, so it is an
 * execution. No operation asks a stored edge for it.
 *
 * A new kind does not compile until it has its row here.
 */
export const edgeRoles: Readonly<Record<TtscGraphEdgeKind, IEdgeRoles>> = {
  contains: { structure: true },
  exports: { structure: true },
  calls: { execution: true, invocation: true },
  instantiates: { execution: true, invocation: true },
  renders: { execution: true, invocation: true },
  accesses: { execution: true },
  dispatches: { execution: true },
  type_ref: { type: true },
  extends: { type: true },
  implements: { type: true, implementation: true },
  overrides: { type: true, implementation: true },
  doc_ref: {},
};
