import { ITtscGraphDump } from "../structures/ITtscGraphDump";
import { ITtscGraphSnapshot } from "../structures/ITtscGraphSnapshot";
import { TtscGraphReadonly } from "./TtscGraphReadonly";
import { TtscGraphRows } from "./TtscGraphRows";
import { copyGraphSnapshot } from "./copyGraphSnapshot";

/**
 * The dump of one generation, whose rows are written out when they are read.
 *
 * Writing them out costs the project, and a model that advances by a delta
 * reads none of them (samchon/ttsc#2694).
 *
 * @param transaction What the generation was committed by; its rows are not
 *   read.
 * @param universe The frozen build universe of the generation.
 * @param rows Every row of the generation.
 * @evidence contracts/common.md#principled-implementation Each row array is a property that asks its list when it is read, so a reader gets the complete array and nobody else pays for it.
 * @evidence contracts/common.md#clear-and-simple-design One function builds the object; the lists know whether they are written out.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The dump has every row it promises; nothing is left out for speed.
 * @evidence contracts/common.md#meaningful-documentation Native prose states what is deferred and for whom.
 * @evidence contracts/performance.md#efficient-algorithms Only the coordinates are copied, which do not grow with the project.
 * @evidence contracts/performance.md#reuse-equivalent-work The universe is borrowed, and a second read of a list returns the same array.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The dump holds the lists of its own generation and no other one.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation builds an object in memory.
 */
export function assembleGraphDump(
  transaction: ITtscGraphSnapshot.ITransaction,
  universe: TtscGraphReadonly<ITtscGraphDump.IUniverse>,
  { sources, diagnostics, nodes, edges }: assembleGraphDump.IRows,
): TtscGraphReadonly<ITtscGraphDump> {
  return Object.freeze({
    project: transaction.project,
    tsconfig: transaction.tsconfig,
    provenance: Object.freeze({
      ...copyGraphSnapshot({
        schemaVersion: transaction.schemaVersion,
        capabilities: transaction.capabilities,
        producer: transaction.producer,
      }),
      universe,
      get sources() {
        return sources.all;
      },
    }),
    get diagnostics() {
      return diagnostics.all;
    },
    get nodes() {
      return nodes.all;
    },
    get edges() {
      return edges.all;
    },
  });
}

/**
 * The input of the function, which its caller keeps between generations.
 *
 * @evidence contracts/common.md#principled-implementation Each member of the rows is one row array of the dump, held as a list that can advance.
 * @evidence contracts/common.md#clear-and-simple-design The namespace holds the type of the function's own parameter and nothing else.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The order is the caller's to prove, and the member's headline says so.
 * @evidence contracts/common.md#meaningful-documentation The headline names who keeps the input, and the member states completeness and order.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation In-memory records only.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The type describes data; the lists own their work.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The type describes data; the lists decide what they share.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type describes data; the store owns its lifetime.
 */
export namespace assembleGraphDump {
  /** Every row of one generation, in the order its dump promises. */
  export interface IRows {
    readonly sources: TtscGraphRows<
      TtscGraphReadonly<ITtscGraphDump.ISourceDigest>
    >;
    readonly diagnostics: TtscGraphRows<
      TtscGraphReadonly<ITtscGraphDump.IDiagnostic>
    >;
    readonly nodes: TtscGraphRows<TtscGraphReadonly<ITtscGraphDump.INode>>;
    readonly edges: TtscGraphRows<TtscGraphReadonly<ITtscGraphDump.IEdge>>;
  }
}
