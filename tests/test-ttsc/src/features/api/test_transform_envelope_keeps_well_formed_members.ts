import assert from "node:assert/strict";
import path from "node:path";

import { parseNativeTransformOutput } from "../../../../../packages/ttsc/src/compiler/internal/parseNativeTransformOutput";
import { NativeTransformEnvelopeFixture } from "../../internal/NativeTransformEnvelopeFixture";

/**
 * Verifies the transform envelope decoder keeps every well-formed member and
 * drops malformed advisory ones without failing the transform.
 *
 * Dependencies, completeness, graph, maps and the volatile list decide what an
 * adapter watches and may cache (samchon/ttsc#214, #716, #720, #1392). A lost
 * member leaves a stale output; one malformed member must not cost the rest.
 *
 * 1. Decode valid envelopes and require every field unchanged.
 * 2. Decode mixed reports and withhold reuse after losing proof (#3305).
 * 3. Decode sources named like members of Object.prototype.
 * 4. Decode contradictory and malformed filesystem observations as failures.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls parseNativeTransformOutput and compares complete decoded results, so a lost, added or renamed field fails; reserved names are also checked as own keys and through a JSON round trip.
 * @evidence contracts/testing.md#independent-expectations Every expected record is an authored literal of the wire protocol. Object.fromEntries builds the __proto__ records without the legacy setter, and one filesystem state per entry decides which observations contradict themselves.
 * @evidence contracts/testing.md#distinguishing-cases Each section pairs surviving members with malformed neighbors: non-list and non-string dependencies, leaf and unnamed graph nodes, candidate order, map versions and members of files without text, relative host paths, short digests and every contradictory pair of file predicates beside compatible states.
 * @evidence contracts/testing.md#execution-ownership A unit over in-memory JSON; it reads no file and starts no compiler, producer or product host. Malformed fields that must fail belong to test_transform_envelope_refuses_unusable_fields.
 */
export function test_transform_envelope_keeps_well_formed_members(): void {
  const failures: Error[] = [];
  const check = (name: string, run: () => void): void => {
    try {
      run();
    } catch (cause) {
      failures.push(new Error(name, { cause }));
    }
  };
  const decode = (envelope: object) =>
    parseNativeTransformOutput(JSON.stringify(envelope), "");
  const digest = "a".repeat(64);

  check("a valid envelope keeps every field", () => {
    assert.deepEqual(decode(NativeTransformEnvelopeFixture.valid), {
      dependencies: { "src/main.ts": ["src/consulted.d.ts"] },
      dependenciesComplete: ["src/main.ts"],
      diagnostics: [],
      graph: {
        configs: ["tsconfig.json"],
        edges: { "src/main.ts": ["src/mytype.ts"] },
        globals: ["src/ambient.d.ts"],
      },
      typescript: {
        "src/main.ts": 'export const value = "PLUGIN";\nconsole.log(value);\n',
      },
      volatile: ["src/volatile.ts"],
    });
  });
  check("resolution candidates keep their importer and order", () => {
    assert.deepEqual(
      decode(NativeTransformEnvelopeFixture.resolutionCandidates).graph,
      {
        candidates: { "src/main.ts": ["src/mytype.ts", "src/mytype.tsx"] },
        configs: ["tsconfig.json"],
        edges: { "src/main.ts": ["src/mytype.ts"] },
        globals: ["src/ambient.d.ts"],
      },
    );
  });
  check("malformed advisory members leave their valid neighbors", () => {
    assert.deepEqual(decode(NativeTransformEnvelopeFixture.malformedAdvisory), {
      dependenciesComplete: ["src/main.ts"],
      diagnostics: [],
      observationsComplete: false,
      graph: {
        configs: ["tsconfig.json"],
        edges: { "src/main.ts": ["src/good.d.ts"], "src/worse.ts": [] },
        globals: [],
        inputHashes: { "src/good.d.ts": digest, "src/missing.d.ts": null },
        inputObservations: {
          "src/good.d.ts": { fileExists: true },
          "src/missing.d.ts": { directoryExists: true, fileExists: false },
        },
        inputProofFailures: {
          "src/bad.d.ts": "malformed-observation",
          "src/missing.d.ts": "content-unavailable",
          "src/worse.d.ts": "conflicting-observation",
        },
        inputRealpaths: { "src/good.d.ts": null, "src/missing.d.ts": null },
      },
      sourceMaps: {
        "src/main.ts": {
          file: "main.ts",
          mappings: "AAAA",
          names: [],
          sources: ["main.ts"],
          sourcesContent: ["export const value = 1\n"],
          version: 3,
        },
      },
      typescript: {
        "src/extra.ts": "export {};\n",
        "src/main.ts": "export const value = 1;\n",
      },
    });
  });
  for (const dependencies of [
    null,
    [],
    42,
    "invalid",
    { "src/main.ts": [42, null] },
  ])
    check(`dependencies ${JSON.stringify(dependencies)} are absent`, () => {
      assert.deepEqual(decode({ typescript: {}, dependencies }), {
        dependenciesIncomplete: true,
        diagnostics: [],
        typescript: {},
      });
    });

  check("a source map survives only in the version 3 grammar", () => {
    const map = { version: 3, names: [], sources: ["a.ts"], mappings: "AAAA" };
    const kept = {
      minimal: map,
      "null-content": { ...map, sourcesContent: [null], sourceRoot: "" },
    };
    const sourceMaps = {
      ...kept,
      "text-version": { ...map, version: "3" },
      "no-mappings": { ...map, mappings: undefined },
      "numeric-source": { ...map, sources: [1] },
      "no-names": { ...map, names: undefined },
      "numeric-file": { ...map, file: 1 },
      "numeric-root": { ...map, sourceRoot: 1 },
      "numeric-content": { ...map, sourcesContent: [1] },
      "null-map": null,
    };
    const typescript = Object.fromEntries(
      Object.keys(sourceMaps).map((key) => [key, "export {};"]),
    );
    assert.deepEqual(decode({ typescript, sourceMaps }).sourceMaps, kept);
  });
  check("host witnesses keep absolute paths and exact digests", () => {
    const [first, second, third] = ["first", "second", "third"].map((name) =>
      path.resolve(name),
    ) as [string, string, string];
    const { hostInputProofFailures, ...decoded } = decode({
      typescript: {},
      delta: {
        base: "held",
        removed: { typescript: ["b.ts"] },
        same: ["a.ts"],
      },
      hostInputHashes: {
        [first]: digest,
        [second]: "short",
        [third]: null,
        relative: digest,
      },
      hostInputProofFailures: { [second]: "observation-unavailable" },
      hostInputRealpaths: {
        [first]: second,
        [second]: "relative",
        [third]: null,
        relative: null,
      },
      hostInputs: [first, 1, "", second],
      observationsComplete: false,
    });
    assert.deepEqual(decoded, {
      delta: {
        base: "held",
        removed: { typescript: ["b.ts"] },
        same: ["a.ts"],
      },
      diagnostics: [],
      hostInputHashes: { [first]: digest, [third]: null },
      hostInputRealpaths: { [first]: second, [third]: null },
      hostInputs: [first, second],
      observationsComplete: false,
      typescript: {},
    });
    assert.deepEqual(Object.entries(hostInputProofFailures ?? {}), [
      [second, "observation-unavailable"],
    ]);
  });

  const keys = ["__proto__", "constructor", "toString"];
  const each = <T>(value: T): Record<string, T> =>
    Object.fromEntries(keys.map((key) => [key, value]));
  const graph = {
    candidates: each(["input.ts"]),
    edges: each<string[]>([]),
    inputHashes: each(digest),
    inputObservations: each({ fileExists: true }),
    inputProofFailures: each("content-unavailable"),
    inputRealpaths: each(null),
  };
  const reserved = {
    dependencies: each(["input.ts"]),
    sourceMaps: each({
      version: 3,
      names: [],
      sources: ["original.ts"],
      sourcesContent: ["export const value = 1;"],
      mappings: "AAAA",
    }),
    typescript: each("export const value = 1;"),
  };
  const named = decode({ ...reserved, graph });
  for (const [section, actual, expected] of [
    ...Object.entries(reserved).map(
      ([name, value]) =>
        [name, named[name as keyof typeof reserved], value] as const,
    ),
    ...Object.entries(graph).map(
      ([name, value]) =>
        [
          `graph.${name}`,
          named.graph?.[name as keyof typeof graph],
          value,
        ] as const,
    ),
  ])
    check(`${section} keeps reserved source names as own data`, () => {
      assert.deepEqual(Object.keys(actual ?? {}), keys);
      assert.deepEqual(actual, expected);
      assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected);
    });
  check("a refused observation keeps a reserved source name", () => {
    const refused = decode({
      typescript: {},
      graph: {
        edges: graph.edges,
        inputObservations: Object.fromEntries([
          ["__proto__", { fileExists: true, directoryExists: true }],
          ["constructor", { fileExists: true }],
        ]),
      },
    }).graph;
    assert.deepEqual(refused?.inputObservations, {
      constructor: { fileExists: true },
    });
    const expected = Object.fromEntries([
      ["__proto__", "conflicting-observation"],
    ]);
    assert.deepEqual(refused?.inputProofFailures, expected);
    assert.deepEqual(
      JSON.parse(JSON.stringify(refused?.inputProofFailures)),
      expected,
    );
  });

  // Each entry answers for one path at one moment, so two answers that no
  // single file, directory or absence can give are a failed proof.
  const read = { hash: digest, ok: true };
  const listing = { directories: ["child"], files: [] };
  const predicate = {
    digest,
    identityStable: true,
    kind: "file",
    realpath: null,
    scope: "cache",
    version: 1,
  };
  const compatible = {
    absence: {
      accessibleEntries: { directories: [], files: [] },
      directoryExists: false,
      fileExists: false,
      readFile: { ok: false },
      realpath: { ok: false },
      stat: "missing",
    },
    directory: {
      accessibleEntries: listing,
      directoryExists: true,
      fileExists: false,
      stat: "directory",
    },
    file: {
      directoryExists: false,
      fileExists: true,
      readFile: read,
      realpath: { ok: true, path: path.resolve("target.ts") },
      stat: "file",
    },
    "file with an empty listing": {
      accessibleEntries: { directories: [], files: [] },
      fileExists: true,
    },
    "native predicates": {
      nativePredicates: [predicate, { ...predicate, scope: "watch" }],
    },
  };
  const conflicting = [
    { directoryExists: true, fileExists: true },
    { directoryExists: true, stat: "file" },
    { directoryExists: true, stat: "missing" },
    { directoryExists: true, readFile: read },
    { directoryExists: false, stat: "directory" },
    { directoryExists: false, accessibleEntries: listing },
    { fileExists: true, stat: "directory" },
    { fileExists: true, stat: "missing" },
    { fileExists: true, accessibleEntries: listing },
    { fileExists: false, stat: "file" },
    { fileExists: false, readFile: read },
    { readFile: read, stat: "missing" },
    { readFile: read, stat: "directory" },
    { readFile: read, accessibleEntries: listing },
    { stat: "file", accessibleEntries: listing },
    { stat: "missing", accessibleEntries: listing },
  ];
  const malformed = [
    null,
    [],
    {},
    { unknown: true },
    { fileExists: 1 },
    { directoryExists: null },
    { stat: "pipe" },
    { readFile: null },
    { readFile: { ok: true } },
    { readFile: { hash: "short", ok: true } },
    { readFile: { hash: digest, ok: false } },
    { realpath: [] },
    { realpath: { ok: true, path: "relative" } },
    { realpath: { ok: false, path: path.resolve("target.ts") } },
    { accessibleEntries: [] },
    { accessibleEntries: { directories: [1], files: [] } },
    { accessibleEntries: { directories: [] } },
    { directoryLinks: [] },
    { accessibleEntries: listing, directoryLinks: ["foreign"] },
    { nativePredicates: [] },
    { nativePredicates: [null] },
    { nativePredicates: [predicate, predicate] },
    { nativePredicates: [{ ...predicate, version: 2 }] },
    { nativePredicates: [{ ...predicate, kind: "socket" }] },
    { nativePredicates: [{ ...predicate, scope: "none" }] },
    { nativePredicates: [{ ...predicate, digest: "short" }] },
    { nativePredicates: [{ ...predicate, identityStable: "yes" }] },
    { nativePredicates: [{ ...predicate, realpath: "relative" }] },
  ];
  const observed = decode({
    typescript: {},
    graph: {
      configs: ["tsconfig.json"],
      inputObservations: {
        ...compatible,
        ...Object.fromEntries(
          [...conflicting, ...malformed].map((entry) => [
            JSON.stringify(entry),
            entry,
          ]),
        ),
      },
    },
  }).graph;
  check("compatible observations survive unchanged", () => {
    assert.deepEqual(observed?.inputObservations, compatible);
  });
  check("impossible and malformed observations are failed proofs", () => {
    assert.deepEqual(
      observed?.inputProofFailures,
      Object.fromEntries([
        ...conflicting.map((entry) => [
          JSON.stringify(entry),
          "conflicting-observation",
        ]),
        ...malformed.map((entry) => [
          JSON.stringify(entry),
          "malformed-observation",
        ]),
      ]),
    );
  });
  if (failures.length !== 0)
    throw new AggregateError(failures, "Transform envelope members were lost");
}
