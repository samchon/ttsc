import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { GraphWireGuard } from "../../../../packages/graph/src/internal/GraphWireGuard";
import type { ITtscGraphDump } from "../../../../packages/graph/src/structures/ITtscGraphDump";
import type { ITtscGraphSnapshot } from "../../../../packages/graph/src/structures/ITtscGraphSnapshot";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies the wire guard refuses every declared field that carries another
 * type.
 *
 * The guard is written by hand beside the wire interfaces. The fields under
 * test come from the interface declarations, so a field added without its check
 * fails here and not in a consumer that reads `undefined`.
 *
 * 1. Accept a frame that fills every field, every declared literal, and a field
 *    this client does not know.
 * 2. Require the frame to hold exactly the fields each interface declares.
 * 3. Give each field null, another type and no value; only an optional field may be
 *    absent.
 *
 * @evidence contracts/testing.md#behavioral-verification The shipped GraphWireGuard.snapshot and GraphWireGuard.dump answer for a complete frame with one change at a time.
 * @evidence contracts/testing.md#independent-expectations Field names, optional marks and literals are read from the interface declarations, not from the guard's shapes; the replacement values are of another JSON type.
 * @evidence contracts/testing.md#distinguishing-cases Null, another type, an absent value and a wrong array element are separate changes, and each refusal must name exactly the changed path. An unknown literal is refused beside every declared one.
 * @evidence contracts/testing.md#execution-ownership The unit runs the source guard in process and reads declaration text; test_ttscgraph_wire_decoders_reject_malformed_contracts holds version order and diagnostics.
 */
export function test_ttscgraph_wire_guard_checks_every_declared_field(): void {
  const span = {
    file: "a.ts",
    startLine: 1,
    startCol: 2,
    endLine: 3,
    endCol: 4,
  };
  const producer = { tool: "ttscgraph", version: "1", typescript: "7" };
  const universe = {
    configs: [{ file: "tsconfig.json", digest: "c0" }],
    roots: [{ config: "tsconfig.json", file: "a.ts" }],
  };
  const source = { file: "a.ts", checkerDigest: "c1", diskDigest: "d1" };
  const facts: Pick<ITtscGraphDump, "nodes" | "edges" | "diagnostics"> = {
    nodes: [
      {
        id: "a.ts#A:class",
        kind: "class",
        parent: "docs.md",
        name: "A",
        qualifiedName: "N.A",
        file: "a.ts",
        external: false,
        ignored: false,
        exported: true,
        closure: false,
        modifiers: ["export"],
        literals: ['"a"'],
        enumMembers: [{ name: "Red", value: "1" }],
        objectMembers: [
          { name: "run", kind: "method", line: 1, signature: "run()" },
        ],
        decorators: [{ name: "Get", arguments: [{ literal: "/" }] }],
        docTags: [{ name: "evidence", text: "docs.md" }],
        signature: "class A",
        evidence: span,
        implementation: span,
      },
    ],
    edges: [
      {
        from: "a.ts#A:class",
        to: "a.ts#B:class",
        kind: "calls",
        evidence: span,
      },
    ],
    diagnostics: [
      {
        file: "a.ts",
        line: 1,
        column: 2,
        code: 2322,
        category: "error",
        message: "wrong",
      },
    ],
  };
  const dump: ITtscGraphDump = {
    project: "/fixture",
    tsconfig: "tsconfig.json",
    provenance: {
      schemaVersion: 1,
      capabilities: ["universe"],
      producer,
      artifactProducer: producer,
      universe,
      sources: [source],
    },
    ...facts,
  };
  const frame: ITtscGraphSnapshot = {
    id: 1,
    protocolVersion: 1,
    mode: "initial",
    capabilities: ["universe"],
    changed: true,
    dump,
    snapshot: {
      protocolVersion: 1,
      schemaVersion: 1,
      project: "/fixture",
      tsconfig: "tsconfig.json",
      producer,
      capabilities: ["universe"],
      universe,
      sequence: 2,
      generation: "g2",
      baseSequence: 1,
      baseGeneration: "g1",
      upserts: [
        {
          digest: "s1",
          shard: {
            key: "a.ts",
            source,
            config: { file: "tsconfig.json", digest: "c0" },
            ...facts,
          },
        },
      ],
      deletes: ["b.ts"],
      manifest: [{ key: "a.ts", digest: "s1" }],
    },
    error: "none",
  };

  /** The frame with one path replaced; `undefined` leaves the field out. */
  const change = (at: readonly (string | number)[], value: unknown): unknown => {
    const copy = JSON.parse(JSON.stringify(frame));
    let owner = copy;
    for (const key of at.slice(0, -1)) owner = owner[key];
    owner[at.at(-1)!] = value;
    return JSON.parse(JSON.stringify(copy));
  };
  const accepted = (value: unknown): void =>
    assert.deepEqual(GraphWireGuard.snapshot(value), value);
  const refused = (
    at: readonly (string | number)[],
    value: unknown,
    label: string,
  ): void => {
    const locator = at
      .map((key) => (typeof key === "number" ? `[${key}]` : `.${key}`))
      .join("");
    assert.throws(
      () => GraphWireGuard.snapshot(change(at, value)),
      (error: unknown) => {
        assert.ok(error instanceof Error, label);
        assert.ok(
          error.message.includes(` at $input${locator}, but got `),
          `${label} ${locator}: ${error.message}`,
        );
        return true;
      },
      `${label} ${locator}`,
    );
  };

  accepted(frame);
  accepted(change(["future"], { any: 1 }));
  assert.deepEqual(GraphWireGuard.dump(dump), dump);

  const text = new Map<string, string>();
  const declaration = (file: string): string => {
    let content = text.get(file);
    if (content === undefined)
      text.set(
        file,
        (content = fs
          .readFileSync(
            path.join(
              TestProject.WORKSPACE_ROOT,
              "packages/graph/src/structures",
              `${file}.ts`,
            ),
            "utf8",
          )
          .replaceAll("\r\n", "\n")),
      );
    return content;
  };
  /** The declared fields of an interface, and whether each is optional. */
  const fields = (file: string, name: string): [string, boolean][] => {
    const body = new RegExp(
      String.raw`^( *)export interface ${name}\b[^{]*\{\n([\s\S]*?)^\1\}`,
      "mu",
    ).exec(declaration(file));
    assert.ok(body, `${file} declares ${name}`);
    return [...body[2]!.matchAll(/^ *(?:readonly )?(\w+)(\?)?:/gmu)].map(
      (match) => [match[1]!, match[2] !== undefined],
    );
  };

  const provenance = ["dump", "provenance"];
  const node = ["dump", "nodes", 0];
  const shard = ["snapshot", "upserts", 0, "shard"];
  const rows: [string, string[], (string | number)[]][] = [
    ["ITtscGraphSnapshot", ["ITtscGraphSnapshot"], []],
    ["ITtscGraphSnapshot", ["ITransaction"], ["snapshot"]],
    ["ITtscGraphSnapshot", ["IShardUpsert"], ["snapshot", "upserts", 0]],
    ["ITtscGraphSnapshot", ["IShard"], shard],
    ["ITtscGraphSnapshot", ["IShardReference"], ["snapshot", "manifest", 0]],
    ["ITtscGraphDump", ["ITtscGraphDump"], ["dump"]],
    ["ITtscGraphDump", ["IProvenance"], provenance],
    ["ITtscGraphDump", ["IProducer"], [...provenance, "producer"]],
    ["ITtscGraphDump", ["IUniverse"], [...provenance, "universe"]],
    [
      "ITtscGraphDump",
      ["IFileDigest"],
      [...provenance, "universe", "configs", 0],
    ],
    ["ITtscGraphDump", ["IRootFile"], [...provenance, "universe", "roots", 0]],
    ["ITtscGraphDump", ["ISourceDigest"], [...provenance, "sources", 0]],
    ["ITtscGraphDump", ["IDiagnostic"], ["dump", "diagnostics", 0]],
    ["ITtscGraphDump", ["INode", "ITtscGraphNode"], node],
    ["ITtscGraphDump", ["IEdge", "ITtscGraphEdge"], ["dump", "edges", 0]],
    ["ITtscGraphNode", ["IEnumMember"], [...node, "enumMembers", 0]],
    ["ITtscGraphNode", ["IObjectMember"], [...node, "objectMembers", 0]],
    ["ITtscGraphSpan", ["ITtscGraphSpan"], [...node, "evidence"]],
    [
      "ITtscGraphDecorator",
      ["ITtscGraphDecorator"],
      [...node, "decorators", 0],
    ],
    [
      "ITtscGraphDecorator",
      ["IArgument"],
      [...node, "decorators", 0, "arguments", 0],
    ],
    ["ITtscGraphDocTag", ["ITtscGraphDocTag"], [...node, "docTags", 0]],
  ];
  for (const [file, names, at] of rows) {
    const declared = new Map(
      names.flatMap((name) =>
        // A wire interface that extends another one declares it in its own file.
        fields(name.startsWith("ITtsc") ? name : file, name),
      ),
    );
    let owner: any = frame;
    for (const key of at) owner = owner[key];
    assert.deepEqual(
      Object.keys(owner).sort(),
      [...declared.keys()].sort(),
      `the complete frame holds every field of ${names[0]}`,
    );
    for (const [key, optional] of declared) {
      const field = [...at, key];
      const value = owner[key];
      refused(field, null, "null");
      refused(
        field,
        Array.isArray(value)
          ? {}
          : typeof value === "object" || key === "literal"
            ? []
            : typeof value === "string"
              ? 1
              : String(value),
        "another type",
      );
      if (Array.isArray(value)) refused([...field, 0], null, "null element");
      if (optional) accepted(change(field, undefined));
      else refused(field, undefined, "absent");
    }
  }

  for (const [file, at] of [
    ["TtscGraphDumpNodeKind", [...node, "kind"]],
    ["TtscGraphDumpEdgeKind", ["dump", "edges", 0, "kind"]],
    ["TtscGraphNodeModifier", [...node, "modifiers", 0]],
    ["ITtscGraphSnapshot", ["mode"]],
  ] as [string, (string | number)[]][]) {
    const literals = [...declaration(file).matchAll(/^ *\| "(\w+)"/gmu)];
    assert.ok(literals.length > 1, file);
    for (const match of literals) accepted(change(at, match[1]));
    refused(at, "future", "unknown literal");
  }
  for (const [at, literals] of [
    [["dump", "diagnostics", 0, "category"], ["error", "warning"]],
    [[...node, "objectMembers", 0, "kind"], ["property", "method"]],
    [[...node, "decorators", 0, "arguments", 0, "literal"], ["/", 1, true]],
  ] as [(string | number)[], unknown[]][])
    for (const literal of literals) accepted(change(at, literal));
  refused(["dump", "diagnostics", 0, "category"], "future", "unknown literal");
  refused([...node, "objectMembers", 0, "kind"], "future", "unknown literal");
}
