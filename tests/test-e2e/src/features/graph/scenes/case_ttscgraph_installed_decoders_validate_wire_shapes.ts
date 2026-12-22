import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";

import type { ITtscGraphDump } from "../../../../../../packages/graph/src/structures/ITtscGraphDump";
import type { ITtscGraphSnapshot } from "../../../../../../packages/graph/src/structures/ITtscGraphSnapshot";

const require_ = createRequire(import.meta.url);

/**
 * Verifies the guards generated into the built package refuse each wrong field.
 *
 * Only the ttsc build writes the typia guards, so source units decide the
 * decoders' order with an authored guard and cannot show what the generated one
 * refuses.
 *
 * 1. Accept an authored dump and envelope through the built decoders.
 * 2. Break one field at a time, and require the owned shape diagnostic naming it.
 *
 * @evidence contracts/testing.md#behavioral-verification The built parseDump, TtscGraphProtocol.decode and TtscGraphViewSnapshot.decode run the generated guards on authored wire text.
 * @evidence contracts/testing.md#independent-expectations The accepted values follow the declared wire types and each refusal names the field the row broke.
 * @evidence contracts/testing.md#distinguishing-cases Absent versions, null nodes, a string id, an unknown and a boolean mode, a string changed flag and a malformed carried dump are refused separately, beside the accepted values.
 * @evidence contracts/testing.md#execution-ownership graph.native-lifetimes calls this scene against the built workspace package.
 * @evidence contracts/e2e.md#necessary-boundary The guards exist only after the native transform ran over the package.
 * @evidence contracts/e2e.md#shared-execution It loads the package the batch already built and starts no process.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Every input is a local string; nothing is written.
 * @evidence contracts/e2e.md#preserved-coverage Holds the shape refusals the source unit cannot reach; the unit holds syntax, version order and viewer mapping.
 */
export function case_ttscgraph_installed_decoders_validate_wire_shapes(): void {
  const lib = path.dirname(require_.resolve("@ttsc/graph"));
  const { DUMP_SCHEMA_VERSION, parseDump } = require_(
    path.join(lib, "model/loadGraph.js"),
  ) as typeof import("../../../../../../packages/graph/lib/model/loadGraph");
  const { TtscGraphProtocol } = require_(
    path.join(lib, "model/TtscGraphProtocol.js"),
  ) as typeof import("../../../../../../packages/graph/lib/model/TtscGraphProtocol");
  const { TtscGraphViewSnapshot } = require_(
    path.join(lib, "TtscGraphViewSnapshot.js"),
  ) as typeof import("../../../../../../packages/graph/lib/TtscGraphViewSnapshot");
  const dump: ITtscGraphDump = {
    project: "/fixture",
    tsconfig: "tsconfig.json",
    provenance: {
      schemaVersion: DUMP_SCHEMA_VERSION,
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
  const malformed = { ...dump, nodes: null };
  const frame = (change: object): (() => unknown) => {
    const text = JSON.stringify({ ...envelope, ...change });
    return () => TtscGraphProtocol.decode(text);
  };

  assert.deepEqual(parseDump(JSON.stringify(dump)), dump);
  assert.deepEqual(frame({})(), envelope);
  assert.deepEqual(TtscGraphViewSnapshot.decode(JSON.stringify(dump)), {
    ok: true,
    raw: dump,
  });
  const rows: [string, () => unknown, RegExp][] = [
    [
      "dump without a version",
      () => parseDump(JSON.stringify({ ...dump, provenance: {} })),
      /dump is schema unknown/u,
    ],
    [
      "dump with null nodes",
      () => parseDump(JSON.stringify(malformed)),
      /dump output does not match schema v\d+:[\s\S]*nodes/u,
    ],
    [
      "frame without a version",
      () => TtscGraphProtocol.decode("{}"),
      /speaks serve protocol an unknown version/u,
    ],
    ["string id", frame({ id: "wrong" }), /unreadable response[\s\S]*id/u],
    [
      "unknown mode",
      frame({ mode: "future" }),
      /unreadable response[\s\S]*mode/u,
    ],
    ["boolean mode", frame({ mode: true }), /unreadable response[\s\S]*mode/u],
    [
      "string changed flag",
      frame({ changed: "false" }),
      /unreadable response[\s\S]*changed/u,
    ],
    [
      "malformed carried dump",
      frame({ dump: malformed }),
      /unreadable response[\s\S]*nodes/u,
    ],
  ];
  for (const [label, run, pattern] of rows)
    assert.throws(
      run,
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, pattern, label);
        assert.equal(error.message.match(/@ttsc\/graph:/gu)?.length, 1, label);
        assert.doesNotMatch(error.message, /TypeGuardError|node:/u, label);
        return true;
      },
      label,
    );
}
