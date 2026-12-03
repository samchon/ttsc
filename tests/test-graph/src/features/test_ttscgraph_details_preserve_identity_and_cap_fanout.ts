import assert from "node:assert/strict";

import { TtscGraphApplication } from "../../../../packages/graph/src/TtscGraphApplication";
import {
  type ResolverGraphNode,
  createSyntheticGraph,
} from "../internal/resolverGraph";

/**
 * Verifies default details keeps the declaration outline and caps its fan-out.
 *
 * 1. Author enum facts with string, implicit and duplicate values.
 * 2. Give a class twenty members, a union twenty literals and exact use edges.
 * 3. Inspect the authored declarations with and without an explicit limit.
 *
 * @evidence contracts/testing.md#behavioral-verification The production details request synthesizes qualified outlines and a bounded neighbor list from the supplied graph.
 * @evidence contracts/testing.md#independent-expectations Expected enum names, signatures, literal sets and member count follow from authored data. The default fan-out cap admits two incoming use edges despite twenty authored uses.
 * @evidence contracts/testing.md#distinguishing-cases Duplicate values keep distinct member names, implicit numbers render signatures and class members retain their own structure. Default, explicit and absent limits preserve their distinct member and neighbor policies.
 * @evidence contracts/testing.md#execution-ownership The test-graph entry runs the application directly. The compiler's enum, body and literal extraction and real wire transport retain native owners.
 */
export async function test_ttscgraph_details_preserve_identity_and_cap_fanout(): Promise<void> {
  const file = "src/details.ts";
  const node = (
    name: string,
    kind: ResolverGraphNode["kind"],
    extra: Pick<ResolverGraphNode, "enumMembers" | "literals"> = {},
  ): ResolverGraphNode => ({
    id: `${file}#${name}:${kind}`,
    name: name.split(".").at(-1)!,
    qualifiedName: name,
    kind,
    file,
    external: false,
    ...extra,
  });
  const colorValues = ['"red"', '"green"', '"blue"'];
  const colors = node("Colors", "enum", {
    literals: colorValues,
    enumMembers: [
      { name: "Red", value: '"red"' },
      { name: "Green", value: '"green"' },
      { name: "Blue", value: '"blue"' },
    ],
  });
  const implicit = node("Implicit", "enum", {
    enumMembers: [
      { name: "First", value: "0" },
      { name: "Second", value: "1" },
    ],
    literals: ["0", "1"],
  });
  const duplicate = node("Duplicate", "enum", {
    enumMembers: [
      { name: "A", value: '"x"' },
      { name: "B", value: '"x"' },
    ],
    literals: ['"x"'],
  });
  const wide = node("Wide", "class");
  const members = Array.from({ length: 20 }, (_, index) =>
    node(`Wide.method${index}`, "method"),
  );
  const references = Array.from({ length: 20 }, (_, index) =>
    node(`useWide${index}`, "function"),
  );
  const literals = Array.from({ length: 20 }, (_, index) =>
    JSON.stringify(`value-${index}`),
  );
  const graph = createSyntheticGraph(
    [
      colors,
      implicit,
      duplicate,
      wide,
      ...members,
      ...references,
      node("Service", "class"),
      node("Service.run", "method"),
      node("Values", "type", { literals }),
      node("Widened", "type"),
    ],
    references.map(({ id }) => ({
      from: id,
      to: wide.id,
      kind: "type_ref" as const,
    })),
  );
  const application = new TtscGraphApplication(graph);
  const details = async (limit?: number) => {
    const { result } = await application.inspect_typescript_graph({
      question: "Which values and members do these declarations contain?",
      draft: {
        type: "details",
        reason: "The graph holds the declaration outline.",
      },
      review: "Keep the explicit details request.",
      request: {
        type: "details",
        handles: [
          "Colors",
          "Implicit",
          "Duplicate",
          "Service",
          "Wide",
          "Values",
          "Widened",
        ],
        neighbors: true,
        ...(limit === undefined
          ? {}
          : { memberLimit: limit, neighborLimit: limit }),
      },
    });
    assert.equal(result.type, "details");
    if (result.type !== "details") assert.fail("expected details");
    assert.deepEqual(result.unknown, []);
    return new Map(result.nodes.map((value) => [value.name, value]));
  };
  const full = await details();
  assert.deepEqual(
    full.get("Colors")?.members?.map(({ name }) => name),
    ["Colors.Red", "Colors.Green", "Colors.Blue"],
  );
  assert.equal(full.get("Colors")?.members?.[0]?.signature, 'Red = "red"');
  assert.deepEqual(full.get("Colors")?.literals, [
    '"red"',
    '"green"',
    '"blue"',
  ]);
  assert.deepEqual(
    full.get("Implicit")?.members?.map(({ signature }) => signature),
    ["First = 0", "Second = 1"],
  );
  assert.deepEqual(
    full.get("Duplicate")?.members?.map(({ name }) => name),
    ["Duplicate.A", "Duplicate.B"],
  );
  assert.deepEqual(full.get("Duplicate")?.literals, ['"x"']);
  assert.deepEqual(
    full.get("Service")?.members?.map(({ name }) => name),
    ["Service.run"],
  );
  assert.equal(full.get("Wide")?.members?.length, 20);
  assert.equal(full.get("Wide")?.dependedOnBy?.length, 2);
  assert.deepEqual(full.get("Values")?.literals, literals);
  assert.equal(full.get("Widened")?.literals, undefined);

  const limited = await details(1);
  assert.equal(limited.get("Colors")?.members?.length, 1);
  assert.equal(limited.get("Wide")?.members?.length, 1);
  assert.equal(limited.get("Wide")?.dependedOnBy?.length, 1);
  assert.deepEqual(limited.get("Values")?.literals, literals);
}
