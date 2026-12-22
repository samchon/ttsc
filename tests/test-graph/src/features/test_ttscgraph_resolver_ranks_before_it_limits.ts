import assert from "node:assert/strict";

import { resolveGraphHandle } from "../../../../packages/graph/src/server/resolveHandle";
import {
  type ResolverGraphNode,
  createSyntheticGraph,
} from "../internal/resolverGraph";

/**
 * Verifies resolver ranking: every handle form ranks all of its candidates
 * before the limit cuts them.
 *
 * Each form collects its candidates on its own, and each once cut them to
 * twelve before the score ran, so compiler visitation order could hide the
 * strongest match. The limit bounds the answer, not the search, and equal
 * scores need an order of their own because the input order is only the
 * visitation order.
 *
 * 1. For each handle form, build thirteen candidates whose only exported
 *    declaration has the last identity, visited last and visited first.
 * 2. Resolve the form with the default limit, zero, small, exact and oversized
 *    ones, on both sides of the size where ranking sorts instead of inserting.
 * 3. Require the exported declaration first, then the others by ascending
 *    identity, cut to the limit.
 *
 * @evidence contracts/testing.md#behavioral-verification resolveGraphHandle over real memory indexes must return, for an exact name, a file-qualified name, a dotted suffix, a value-receiver member and a stale id, the exported declaration followed by the others in ascending identity order, cut to twelve by default and to each requested limit, whichever end of the input it is visited from.
 * @evidence contracts/testing.md#independent-expectations The exported flag is the only ranking difference, so publication policy names the winner; the remaining order is the authored numbering of the identities and the lengths are literals. No resolver index or score is consulted.
 * @evidence contracts/testing.md#distinguishing-cases The winner lies beyond the default cap in visitation and in identity order, so an early cut or a missing score loses it. The suffix handle matches no exact name, the file-qualified one no suffix, the member one no receiver and the stale id no file. Reversed input exposes a tie order borrowed from a stable sort. Limits of 0, 1, 3, 13, 20 and 40 cover an empty, partial, exact and oversized answer in both ranking paths. Weights other than publication belong to the provenance sibling.
 * @evidence contracts/testing.md#execution-ownership The named exported src/features entry executes authored graph memory and resolver through the unit loader; no installed consumer, native producer or child process is used.
 */
export function test_ttscgraph_resolver_ranks_before_it_limits(): void {
  const forms: [
    form: string,
    handle: string,
    declare: (index: string) => {
      file: string;
      name: string;
      qualifiedName?: string;
    },
  ][] = [
    [
      "exact name",
      "Shared",
      (index) => ({ file: `src/exact-${index}.ts`, name: "Shared" }),
    ],
    [
      "file-qualified name",
      "shared.Thing",
      (index) => ({ file: `packages/p${index}/shared.ts`, name: "Thing" }),
    ],
    [
      "dotted suffix",
      "Inner.run",
      (index) => ({
        file: `src/suffix-${index}.ts`,
        name: "run",
        qualifiedName: `Outer${index}.Inner.run`,
      }),
    ],
    [
      "member of a value",
      "client.run",
      (index) => ({
        file: `src/service-${index}.ts`,
        name: "run",
        qualifiedName: `Service${index}.run`,
      }),
    ],
    [
      "stale id",
      "src/old.ts#Moved:class",
      (index) => ({ file: `src/current-${index}.ts`, name: "Moved" }),
    ],
  ];
  const failures: unknown[] = [];
  for (const [form, handle, declare] of forms) {
    const nodes = Array.from({ length: 13 }, (_, index): ResolverGraphNode => {
      const declaration = declare(String(index).padStart(2, "0"));
      const kind = declaration.qualifiedName === undefined ? "class" : "method";
      return {
        id: `${declaration.file}#${declaration.qualifiedName ?? declaration.name}:${kind}`,
        kind,
        ...declaration,
        external: false,
        ...(index === 12 ? { exported: true } : {}),
      };
    });
    const ranked = [nodes[12]!, ...nodes.slice(0, 12)].map((node) => node.id);
    for (const [visit, input] of [
      ["last", nodes],
      ["first", [...nodes].reverse()],
    ] as const) {
      const graph = createSyntheticGraph(input);
      for (const [limit, length] of [
        [undefined, 12],
        [0, 0],
        [1, 1],
        [3, 3],
        [13, 13],
        [20, 13],
        [40, 13],
      ] as const)
        try {
          const resolved = resolveGraphHandle(graph, handle, limit);
          assert.strictEqual(resolved.node, undefined);
          assert.deepStrictEqual(
            resolved.candidates?.map((node) => node.id),
            ranked.slice(0, length),
          );
        } catch (error) {
          failures.push(
            new Error(
              `${form}, winner visited ${visit}, limit ${String(limit)}`,
              { cause: error },
            ),
          );
        }
    }
  }
  if (failures.length) throw new AggregateError(failures, "resolver ranking");
}
