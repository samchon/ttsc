import assert from "node:assert/strict";

import { TtscGraphViewSnapshot } from "../../../../packages/graph/src/TtscGraphViewSnapshot";
import { TtscGraphMemory } from "../../../../packages/graph/src/model/TtscGraphMemory";
import { TtscGraphProtocol } from "../../../../packages/graph/src/model/TtscGraphProtocol";
import {
  DUMP_SCHEMA_VERSION,
  parseDump,
} from "../../../../packages/graph/src/model/loadGraph";
import { runDetails } from "../../../../packages/graph/src/server/runDetails";
import { runTour } from "../../../../packages/graph/src/server/runTour";
import type { ITtscGraphDump } from "../../../../packages/graph/src/structures/ITtscGraphDump";
import type { ITtscGraphSnapshot } from "../../../../packages/graph/src/structures/ITtscGraphSnapshot";

/**
 * Verifies wire decoders reject malformed contracts before consuming facts.
 *
 * A peer of another version is entitled to another shape, so the version has to
 * be settled before any field is blamed.
 *
 * 1. Accept an authored dump and envelope in the dump, protocol and viewer
 *    decoders, and a saved dump of schema 8. Require details and a tour of the
 *    saved one to say that it holds no documentation, and those of the same
 *    nodes in the current schema to leave the field out.
 * 2. Reject broken syntax, a missing version and another version with the owned
 *    diagnostic, although a field of the same input is wrong too.
 * 3. Reject a wrong field by its path behind one owned prefix, and map each dump
 *    rejection to viewer code one.
 *
 * @evidence contracts/testing.md#behavioral-verification The shipped parseDump, TtscGraphProtocol.decode and TtscGraphViewSnapshot.decode judge authored wire text. The viewer must map every malformed dump to ok false, code one and an owned diagnostic.
 * @evidence contracts/testing.md#independent-expectations The dump at the client's declared schema version and the protocol-one envelope follow the declared contracts. Release 0.41.2 wrote schema 8, and no doc on a node; a stale dump is of schema 7. The expected diagnostic text and forbidden log strings are authored separately.
 * @evidence contracts/testing.md#distinguishing-cases The former schema is read and the one before it refused. Each decoder separates broken syntax, an absent version, another version and a wrong field. Version rows also carry a wrong field, so blaming the field first fails them. Each error requires one owned prefix.
 * @evidence contracts/testing.md#execution-ownership This entry calls the source decoders in process with the authored guard the unit loader supplies, whose fields test_ttscgraph_wire_guard_checks_every_declared_field holds. What the generated guards refuse belongs to case_ttscgraph_installed_decoders_validate_wire_shapes, which loads the built package.
 */
export function test_ttscgraph_wire_decoders_reject_malformed_contracts(): void {
  // The client's own schema version, so a schema bump changes no expectation.
  const current = DUMP_SCHEMA_VERSION;
  const saved = 8;
  const older = 7;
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

  assert.deepEqual(parseDump(JSON.stringify(dump)), dump);
  assert.deepEqual(
    TtscGraphProtocol.decode(JSON.stringify(envelope)),
    envelope,
  );
  assert.deepEqual(TtscGraphViewSnapshot.decode(JSON.stringify(dump)), {
    ok: true,
    raw: dump,
  });

  // A dump saved by 0.41.2 has no doc on any node.
  const old: ITtscGraphDump = {
    ...dump,
    provenance: { ...dump.provenance, schemaVersion: saved },
    nodes: ["openOrder", "closeOrder"].map((name, index) => ({
      id: `src/a.ts#${name}:function`,
      name,
      kind: "function" as const,
      file: "src/a.ts",
      external: false,
      exported: true,
      evidence: { startLine: index + 1 },
    })),
    edges: [
      {
        from: "src/a.ts#openOrder:function",
        to: "src/a.ts#closeOrder:function",
        kind: "calls",
      },
    ],
  };
  assert.deepEqual(parseDump(JSON.stringify(old)), old);
  assert.deepEqual(TtscGraphViewSnapshot.decode(JSON.stringify(old)), {
    ok: true,
    raw: old,
  });
  const untold =
    "(This saved dump holds no documentation. Dump the project again to see it.)";
  for (const [schemaVersion, doc] of [
    [saved, untold],
    [current, undefined],
  ] as const) {
    const graph = TtscGraphMemory.from(
      parseDump(
        JSON.stringify({
          ...old,
          provenance: { ...old.provenance, schemaVersion },
        }),
      ),
    );
    const details = runDetails(graph, {
      type: "details",
      handles: ["openOrder", "src/a.ts"],
    }).result.nodes;
    assert.deepEqual(
      details.map((node) => [node.kind, node.doc]),
      [
        ["function", doc],
        ["file", undefined],
      ],
      `details of schema ${schemaVersion}`,
    );
    const [entrypoint] = runTour(
      graph,
      { type: "tour", reinterpretations: ["openOrder"] },
      "Follow it",
    ).result.entrypoints;
    assert.equal(entrypoint?.name, "openOrder");
    assert.equal(entrypoint.doc, doc, `a tour of schema ${schemaVersion}`);
  }

  const owned = (message: string, pattern: RegExp, label: string): void => {
    assert.match(message, pattern, label);
    assert.equal(message.match(/@ttsc\/graph:/gu)?.length, 1, label);
    assert.doesNotMatch(message, /serving the 3D viewer|node:/u, label);
  };
  const remedy = String.raw`[\s\S]*Reinstall @ttsc/graph so its platform package matches[\s\S]*TTSC_GRAPH_BINARY`;
  const malformed = { ...dump, nodes: null };
  const dumps: [string, string, string][] = [
    ["dump syntax", "not json", "dump output is not valid JSON:"],
    [
      "dump stale schema",
      JSON.stringify({
        ...malformed,
        provenance: { ...dump.provenance, schemaVersion: older },
      }),
      `dump is schema v${older}, this client reads v${current}${remedy}`,
    ],
    [
      "dump absent schema",
      JSON.stringify({ ...malformed, provenance: {} }),
      `dump is schema unknown, this client reads v${current}`,
    ],
    [
      "dump shape",
      JSON.stringify(malformed),
      String.raw`dump output does not match schema v${current}: expected array at \$input\.nodes, but got null`,
    ],
  ];
  const frame = (change: object): string =>
    JSON.stringify({ ...envelope, ...change });
  const refused = (expected: string): string =>
    "session returned an unreadable response: expected " + expected;
  const frames: [string, string, string][] = [
    [
      "frame syntax",
      "not-json",
      String.raw`native session returned invalid JSON: \S`,
    ],
    [
      "frame version two",
      frame({ protocolVersion: 2, id: "wrong" }),
      "speaks serve protocol v2, this client speaks v1",
    ],
    [
      "frame absent version",
      frame({ protocolVersion: undefined, id: "wrong" }),
      "speaks serve protocol an unknown version, this client speaks v1",
    ],
    [
      "frame string id",
      frame({ id: "wrong" }),
      refused(String.raw`number at \$input\.id, but got "wrong"`),
    ],
    [
      "frame unknown mode",
      frame({ mode: "future" }),
      refused(String.raw`initial \| .* at \$input\.mode, but got "future"`),
    ],
    [
      "frame boolean mode",
      frame({ mode: true }),
      refused(String.raw`initial \| .* at \$input\.mode, but got true`),
    ],
    [
      "frame string changed flag",
      frame({ changed: "false" }),
      refused(String.raw`boolean at \$input\.changed, but got "false"`),
    ],
    [
      "frame malformed dump",
      frame({ dump: malformed }),
      refused(String.raw`array at \$input\.dump\.nodes, but got null`),
    ],
  ];
  for (const [decode, rows] of [
    [parseDump, dumps],
    [TtscGraphProtocol.decode, frames],
  ] as const)
    for (const [label, text, pattern] of rows)
      assert.throws(
        () => decode(text),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          owned(error.message, new RegExp(pattern, "u"), label);
          return true;
        },
        label,
      );
  for (const [label, text, pattern] of dumps) {
    const result = TtscGraphViewSnapshot.decode(text);
    if (result.ok) assert.fail("viewer admitted a malformed " + label);
    assert.equal(result.code, 1, label);
    owned(result.diagnostic, new RegExp(pattern, "u"), "viewer " + label);
  }
}
