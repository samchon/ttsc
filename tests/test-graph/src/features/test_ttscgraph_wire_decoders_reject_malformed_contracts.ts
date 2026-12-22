import assert from "node:assert/strict";

import { TtscGraphViewSnapshot } from "../../../../packages/graph/src/TtscGraphViewSnapshot";
import type { IGraphWireGuard } from "../../../../packages/graph/src/internal/IGraphWireGuard";
import { TtscGraphProtocol } from "../../../../packages/graph/src/model/TtscGraphProtocol";
import {
  DUMP_SCHEMA_VERSION,
  parseDump,
} from "../../../../packages/graph/src/model/loadGraph";
import type { ITtscGraphDump } from "../../../../packages/graph/src/structures/ITtscGraphDump";
import type { ITtscGraphSnapshot } from "../../../../packages/graph/src/structures/ITtscGraphSnapshot";

/**
 * Verifies wire decoders reject malformed contracts before consuming facts.
 *
 * A peer of another version is entitled to another shape, so the version has to
 * be settled before any field is blamed. The generated guards exist only in the
 * built package, so an authored guard answers for them here and counts what it
 * is asked.
 *
 * 1. Accept an authored dump and envelope in the dump, protocol and viewer
 *    decoders.
 * 2. Reject broken syntax and a missing or other version with the owned
 *    diagnostic, without asking for the shape.
 * 3. Reject a refused shape with the guard's own reason behind one owned prefix,
 *    and map each dump rejection to viewer code one.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual parseDump, TtscGraphProtocol.decode and TtscGraphViewSnapshot.decode handle the authored wire input. The viewer must map every malformed dump to ok false, code one and an owned diagnostic.
 * @evidence contracts/testing.md#independent-expectations The dump at the client's declared schema version and the protocol-one envelope follow the declared contracts; a stale dump is one version older. The expected diagnostic text and forbidden log strings are authored separately.
 * @evidence contracts/testing.md#distinguishing-cases Each decoder separates broken syntax, an absent version, another version and a refused shape. Only the last one and the accepted input reach the shape guard. Each error requires one owned prefix.
 * @evidence contracts/testing.md#execution-ownership This entry calls the source decoders in process with a supplied guard. The fields the generated guards refuse belong to case_ttscgraph_installed_decoders_validate_wire_shapes, which loads the built package.
 */
export function test_ttscgraph_wire_decoders_reject_malformed_contracts(): void {
  // The client's own schema version, so a schema bump changes no expectation.
  const current = DUMP_SCHEMA_VERSION;
  const older = current - 1;
  const dump: ITtscGraphDump = {
    project: "/fixture",
    tsconfig: "tsconfig.json",
    provenance: {
      schemaVersion: current,
      capabilities: [],
      producer: { tool: "authored-schema-input", version: "", typescript: "" },
      universe: { configs: [], roots: [] },
      sources: [],
    },
    nodes: [],
    edges: [],
    diagnostics: [],
  };
  const envelope: ITtscGraphSnapshot = {
    id: 1,
    protocolVersion: 1,
    mode: "initial",
    changed: true,
    capabilities: [],
    dump,
  };
  let shapes = 0;
  const guard: IGraphWireGuard = {
    schemaVersion: (value) =>
      (value as Partial<ITtscGraphDump>).provenance?.schemaVersion,
    dump: (value) => {
      ++shapes;
      if (!Array.isArray((value as ITtscGraphDump).nodes))
        throw new Error("expected an array at $input.nodes");
      return value as ITtscGraphDump;
    },
    protocolVersion: (value) =>
      (value as Partial<ITtscGraphSnapshot>).protocolVersion,
    snapshot: (value) => {
      ++shapes;
      if (typeof (value as ITtscGraphSnapshot).id !== "number")
        throw new Error("expected a number at $input.id");
      return value as ITtscGraphSnapshot;
    },
  };
  const asked = (task: () => void): number => {
    const before = shapes;
    task();
    return shapes - before;
  };

  assert.equal(
    asked(() => assert.deepEqual(parseDump(JSON.stringify(dump), guard), dump)),
    1,
  );
  assert.equal(
    asked(() =>
      assert.deepEqual(
        TtscGraphProtocol.decode(JSON.stringify(envelope), guard),
        envelope,
      ),
    ),
    1,
  );
  assert.deepEqual(TtscGraphViewSnapshot.decode(JSON.stringify(dump), guard), {
    ok: true,
    raw: dump,
  });

  const owned = (message: string, pattern: RegExp, label: string): void => {
    assert.match(message, pattern, label);
    assert.equal(message.match(/@ttsc\/graph:/gu)?.length, 1, label);
    assert.doesNotMatch(message, /serving the 3D viewer|node:/u, label);
  };
  const remedy = String.raw`[\s\S]*Reinstall @ttsc/graph so its platform package matches[\s\S]*TTSC_GRAPH_BINARY`;
  const dumps: [string, string, string, number][] = [
    ["dump syntax", "not json", "dump output is not valid JSON:", 0],
    [
      "dump stale schema",
      JSON.stringify({
        ...dump,
        nodes: null,
        provenance: { ...dump.provenance, schemaVersion: older },
      }),
      `dump is schema v${older}, this client reads v${current}${remedy}`,
      0,
    ],
    [
      "dump absent schema",
      JSON.stringify({ ...dump, provenance: {} }),
      `dump is schema unknown, this client reads v${current}`,
      0,
    ],
    [
      "dump shape",
      JSON.stringify({ ...dump, nodes: null }),
      String.raw`dump output does not match schema v${current}: expected an array at \$input\.nodes`,
      1,
    ],
  ];
  const frames: [string, string, string, number][] = [
    [
      "frame syntax",
      "not-json",
      String.raw`native session returned invalid JSON: \S`,
      0,
    ],
    [
      "frame version two",
      '{"protocolVersion":2,"id":"wrong"}',
      "speaks serve protocol v2, this client speaks v1",
      0,
    ],
    [
      "frame absent version",
      "{}",
      "speaks serve protocol an unknown version, this client speaks v1",
      0,
    ],
    [
      "frame shape",
      JSON.stringify({ ...envelope, id: "wrong" }),
      String.raw`unreadable response: expected a number at \$input\.id`,
      1,
    ],
  ];
  for (const [decode, rows] of [
    [parseDump, dumps],
    [TtscGraphProtocol.decode, frames],
  ] as const)
    for (const [label, text, pattern, reached] of rows)
      assert.equal(
        asked(() =>
          assert.throws(
            () => decode(text, guard),
            (error: unknown) => {
              assert.ok(error instanceof Error);
              owned(error.message, new RegExp(pattern, "u"), label);
              return true;
            },
            label,
          ),
        ),
        reached,
        label,
      );
  for (const [label, text, pattern] of dumps) {
    const result = TtscGraphViewSnapshot.decode(text, guard);
    if (result.ok) assert.fail("viewer admitted a malformed " + label);
    assert.equal(result.code, 1, label);
    owned(result.diagnostic, new RegExp(pattern, "u"), "viewer " + label);
  }
}
