import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";

import type { ITtscGraphDump } from "../../../../packages/graph/src/structures/ITtscGraphDump";
import type { ITtscGraphSnapshot } from "../../../../packages/graph/src/structures/ITtscGraphSnapshot";

/**
 * Verifies wire decoders reject malformed contracts before consuming facts.
 *
 * These portable decisions run the actual compiled graph operations in this
 * process. Their typia guards come from the common graph build preparation;
 * untransformed source transpilation cannot provide those generated guards. The
 * authored empty dump is a schema control, not a native-produced snapshot or a
 * certificate of producer, build freshness or artifact identity.
 *
 * 1. Load the prepared decoder modules and accept an authored dump at the
 *    client's schema version and a serve-one envelope in the dump, protocol and
 *    viewer decoders.
 * 2. Reject independent syntax, schema, body and envelope variants with their
 *    owned diagnostics, preserving each scenario's failure identity.
 * 3. Map each dump rejection to viewer code one and its owned diagnostic.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual parseDump, TtscGraphProtocol.decode and TtscGraphViewSnapshot.decode handle the authored wire input. The viewer must map every malformed dump to ok false, code one and an owned diagnostic before reduction or startup.
 * @evidence contracts/testing.md#independent-expectations The dump at the client's declared schema version and the protocol-one envelope follow the declared contracts; a stale dump is one version older. Authored invalid JSON, version disagreements, unexpected field types and an unknown mode each violate those contracts. The expected diagnostic text and forbidden log strings are authored separately.
 * @evidence contracts/testing.md#distinguishing-cases Each decoder accepts the current version. The dump and viewer separate syntax, stale schema, absent schema and invalid nodes. The session also separates an absent version, unknown numeric version, invalid routing and mode fields, and an invalid carried dump. Each error requires one owned prefix, with no TypeGuardError, node: or viewer startup text.
 * @evidence contracts/testing.md#execution-ownership This discoverable unit entry calls the graph build's actual decoder operations in-process with authored strings. The common preparation must supply graph lib with generated typia guards; this entry performs no build, new compiler Program, installation, native process, consumer or host startup. Actual native wire production/loading remains owned by the E2E graph boundary and is not certified here.
 */
export function test_ttscgraph_wire_decoders_reject_malformed_contracts(): void {
  const require_ = createRequire(import.meta.url);
  const lib = path.dirname(require_.resolve("@ttsc/graph"));
  const { DUMP_SCHEMA_VERSION, parseDump } = require_(
    path.join(lib, "model", "loadGraph.js"),
  ) as {
    DUMP_SCHEMA_VERSION: number;
    parseDump(text: string): ITtscGraphDump;
  };
  // The client's own schema version, so a schema bump changes no expectation.
  const current = DUMP_SCHEMA_VERSION;
  const older = current - 1;
  const { TtscGraphProtocol } = require_(
    path.join(lib, "model", "TtscGraphProtocol.js"),
  ) as {
    TtscGraphProtocol: { decode(line: string): ITtscGraphSnapshot };
  };
  const { TtscGraphViewSnapshot } = require_(
    path.join(lib, "TtscGraphViewSnapshot.js"),
  ) as {
    TtscGraphViewSnapshot: {
      decode(
        text: string,
      ):
        | { ok: true; raw: ITtscGraphDump }
        | { ok: false; code: 1; diagnostic: string };
    };
  };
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
  const stale = structuredClone(dump);
  stale.provenance.schemaVersion = older;
  const malformed = { ...dump, nodes: null };
  const dumpNegatives = [
    ["invalid JSON", "not json", /dump output is not valid JSON:/u],
    [
      "stale schema",
      JSON.stringify(stale),
      new RegExp(
        String.raw`dump is schema v${older}, this client reads v${current}[\s\S]*Reinstall @ttsc/graph so its platform package matches[\s\S]*TTSC_GRAPH_BINARY`,
        "u",
      ),
    ],
    [
      "absent schema",
      JSON.stringify({ ...dump, provenance: {} }),
      new RegExp(`dump is schema unknown, this client reads v${current}`, "u"),
    ],
    [
      "null nodes",
      JSON.stringify(malformed),
      new RegExp(
        String.raw`dump output does not match schema v${current}:[\s\S]*nodes`,
        "u",
      ),
    ],
  ] as const;
  const failures: unknown[] = [];
  for (const [label, run] of [
    [
      "valid dump",
      () => assert.deepEqual(parseDump(JSON.stringify(dump)), dump),
    ],
    [
      "valid protocol envelope",
      () =>
        assert.deepEqual(
          TtscGraphProtocol.decode(JSON.stringify(envelope)),
          envelope,
        ),
    ],
    [
      "valid viewer snapshot",
      () =>
        assert.deepEqual(TtscGraphViewSnapshot.decode(JSON.stringify(dump)), {
          ok: true,
          raw: dump,
        }),
    ],
  ] as const) {
    try {
      run();
    } catch (error) {
      failures.push(new Error(label, { cause: error }));
    }
  }
  const negatives: [string, () => unknown, RegExp][] = [
    ...dumpNegatives.map(
      ([label, text, pattern]): [string, () => unknown, RegExp] => [
        "dump " + label,
        () => parseDump(text),
        pattern,
      ],
    ),
    [
      "protocol invalid JSON",
      () => TtscGraphProtocol.decode("not-json"),
      /native session returned invalid JSON/u,
    ],
    [
      "protocol version two",
      () => TtscGraphProtocol.decode('{"protocolVersion":2}'),
      /speaks serve protocol v2, this client speaks v1/u,
    ],
    [
      "protocol absent version",
      () => TtscGraphProtocol.decode("{}"),
      /speaks serve protocol an unknown version, this client speaks v1/u,
    ],
    [
      "protocol string id",
      () =>
        TtscGraphProtocol.decode(JSON.stringify({ ...envelope, id: "wrong" })),
      /unreadable response/u,
    ],
    [
      "protocol unknown mode",
      () =>
        TtscGraphProtocol.decode(
          JSON.stringify({ ...envelope, mode: "future" }),
        ),
      /unreadable response/u,
    ],
    [
      "protocol boolean mode",
      () =>
        TtscGraphProtocol.decode(JSON.stringify({ ...envelope, mode: true })),
      /unreadable response/u,
    ],
    [
      "protocol malformed dump",
      () =>
        TtscGraphProtocol.decode(
          JSON.stringify({ ...envelope, dump: malformed }),
        ),
      /unreadable response[\s\S]*nodes/u,
    ],
    [
      "protocol string changed",
      () =>
        TtscGraphProtocol.decode(
          JSON.stringify({ ...envelope, changed: "false" }),
        ),
      /unreadable response/u,
    ],
  ];
  for (const [label, run, pattern] of negatives) {
    try {
      assert.throws(run, (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, pattern);
        assert.equal(error.message.match(/@ttsc\/graph:/gu)?.length, 1);
        assert.doesNotMatch(
          error.message,
          /serving the 3D viewer|TypeGuardError|node:/u,
        );
        return true;
      });
    } catch (error) {
      failures.push(new Error(label, { cause: error }));
    }
  }
  for (const [label, text, pattern] of dumpNegatives) {
    try {
      const result = TtscGraphViewSnapshot.decode(text);
      assert.equal(result.ok, false);
      if (result.ok) assert.fail("malformed viewer snapshot was admitted");
      assert.equal(result.code, 1);
      assert.match(result.diagnostic, pattern);
      assert.equal(
        result.diagnostic.match(
          /@ttsc\/graph: (?:dump output|ttscgraph dump is schema)/gu,
        )?.length,
        1,
      );
      assert.doesNotMatch(
        result.diagnostic,
        /serving the 3D viewer|TypeGuardError|node:/u,
      );
    } catch (error) {
      failures.push(new Error("viewer " + label, { cause: error }));
    }
  }
  if (failures.length !== 0)
    throw new AggregateError(
      failures,
      "wire decoder contract scenarios failed",
    );
}
