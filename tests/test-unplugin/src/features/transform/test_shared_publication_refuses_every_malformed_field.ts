import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { TtscSharedPayloadError } from "../../../../../packages/unplugin/src/core/transform/errors/TtscSharedPayloadError";
import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a stored compile is adopted only when every field has its shape, and
 * a stored source map only when provenance can read it.
 *
 * Another version or a stopped write can leave any JSON in the store. An
 * adopted result replaces a compile, so a damaged field must lead to a compile
 * instead of a crash or a wrong module.
 *
 * 1. Adopt a complete graph and host witnesses, then omit each optional section.
 *    Check global diagnostics and projection of supported fields.
 * 2. Remove each required field, give every field each wrong shape and add each
 *    marker that forbids sharing. Require a compile for every row.
 * 3. Adopt manifests whose source map payload has each wrong shape. Require the
 *    read to fail and the next claim to compile.
 *
 * @evidence contracts/testing.md#behavioral-verification The real claim reads one authored manifest per row, and the kind of the claim is compared. Source maps are read through the adopted result.
 * @evidence contracts/testing.md#independent-expectations The manifest, its payloads and their SHA-256 names are authored here. No publication writes them.
 * @evidence contracts/testing.md#distinguishing-cases A graph may be absent but a present graph needs every adjacency, list and membership field. Empty leaf lists, explicit null witnesses, negative predicates and global diagnostics contrast with malformed nested evidence. Both successful and failed publications must pass the same guards.
 * @evidence contracts/testing.md#execution-ownership Unit layer: claims of one process over a temporary store. No compile or second process runs.
 */
export async function test_shared_publication_refuses_every_malformed_field(): Promise<void> {
  const store = TestProject.tmpdir("ttsc-unplugin-shared-schema-");
  const identity = "a".repeat(32);
  const state = "b".repeat(32);
  const manifestFile = path.join(store, `${identity}-${state}.json`);
  fs.mkdirSync(path.join(store, "payloads"));
  const payload = (text: string): string => {
    const key = crypto.createHash("sha256").update(text).digest("hex");
    fs.writeFileSync(path.join(store, "payloads", key), text);
    return key;
  };
  const claim = async (manifest: unknown) => {
    fs.writeFileSync(manifestFile, JSON.stringify(manifest));
    const claimed = await claimSharedCompile(store, identity, state, {
      adopt: true,
      environment: {},
    });
    if (claimed?.kind === "compile") claimed.release();
    return claimed;
  };
  /** `source` with the value at a dotted path replaced, or removed. */
  const changed = (source: object, at: string, value: unknown): unknown => {
    const copy: Record<string, unknown> = JSON.parse(JSON.stringify(source));
    const keys = at.split(".");
    const last = keys.pop()!;
    let owner = copy;
    for (const key of keys) {
      owner = owner[key] as Record<string, unknown>;
      assert.ok(owner, at);
    }
    if (value === undefined) delete owner[last];
    else owner[last] = value;
    return copy;
  };

  const map = {
    mappings: "AAAA",
    names: ["value"],
    sourceRoot: "",
    sources: ["main.ts"],
    sourcesContent: ["export {};\n", null],
    version: 3,
  };
  const code = payload("export {};\n");
  const file = path.join(store, "package.json");
  const complete = {
    environment: "publisher",
    externalInputHashes: { "/lib": "x" },
    externalInputRealpaths: { "/gone": null, "/lib": "/real" },
    format: 3,
    programGeneration: "host-1",
    result: {
      dependencies: { main: ["lib"] },
      dependenciesComplete: ["main"],
      diagnostics: [
        {
          category: "warning",
          character: 1,
          code: 123,
          file: "/main",
          length: 1,
          line: 1,
          messageText: "x",
          start: 0,
        },
      ],
      discoveryManifestProjections: { [file]: code },
      environmentInputs: {},
      graph: {
        candidates: { main: ["lib"] },
        compilationSnapshot: "snapshot",
        configs: ["tsconfig.json"],
        contentMapperInputs: ["template"],
        edges: { main: ["lib"], lib: [] },
        globals: ["env.d.ts"],
        inputHashes: { main: code, absent: null },
        inputObservations: { absent: { fileExists: false } },
        inputProofFailures: { other: "unavailable" },
        inputRealpaths: { main: file, absent: null },
        membership: {
          declarationDir: null,
          inputExtensions: [".ts"],
          outDir: path.join(store, "dist"),
        },
        resolutionInputs: ["lib"],
        useCaseSensitiveFileNames: false,
      },
      hostInputs: [file],
      hostInputHashes: { [file]: code, [store]: null },
      hostInputProofFailures: {},
      hostInputRealpaths: { [file]: file, [store]: null },
      pluginSources: { [store]: "source-state" },
      sourceMaps: { main: payload(JSON.stringify(map)) },
      type: "success",
      typescript: { main: code },
      volatile: ["main"],
    },
    scratchDirectory: "/scratch",
    temporaryTsconfig: "/scratch/tsconfig.json",
  };
  const text = [1, null, ["x"]];
  const count = ["1", null];
  const dictionary = [null, [], "x", 1];
  const paths = [null, {}, "x", [1], [""], ["main", null]];
  const adjacency = [...dictionary, { main: 1 }, { "": [] }, { main: [1] }];
  const hashes = [...dictionary, { [file]: 1 }, { [file]: "wrong" }];
  const key = ["x", 1, code.toUpperCase(), "0".repeat(64)];
  const optional: Record<string, readonly unknown[]> = {
    programGeneration: text,
    "result.dependencies": adjacency,
    "result.dependenciesComplete": paths,
    "result.diagnostics": [null, {}, "x", [null], ["x"]],
    "result.diagnostics.0.character": count,
    "result.diagnostics.0.length": count,
    "result.diagnostics.0.line": count,
    "result.diagnostics.0.start": count,
    "result.discoveryManifestProjections": [...hashes, { [file]: null }],
    environment: text,
    "result.environmentInputs": dictionary,
    "result.graph": dictionary,
    "result.graph.candidates": adjacency,
    "result.graph.compilationSnapshot": [...text, ""],
    "result.graph.contentMapperInputs": paths,
    "result.graph.inputHashes": [...hashes, { "": code }],
    "result.graph.inputObservations": [
      ...dictionary,
      { main: {} },
      { main: { fileExists: 1 } },
      { main: { fileExists: true, rootExtensions: [1] } },
      { main: { fileExists: true, sourceRoot: {} } },
      { main: { directoryExists: true, fileExists: true } },
    ],
    "result.graph.inputProofFailures": [...dictionary, { main: "?" }],
    "result.graph.inputRealpaths": [...dictionary, { main: "relative" }],
    "result.graph.membership": dictionary,
    "result.graph.resolutionInputs": paths,
    "result.graph.useCaseSensitiveFileNames": ["false", null, 0],
    "result.hostInputs": paths,
    "result.hostInputHashes": [...hashes, { relative: code }],
    "result.hostInputProofFailures": [...dictionary, { "/lib": "moved" }],
    "result.hostInputRealpaths": [...dictionary, { [file]: "relative" }],
    "result.pluginSources": [...dictionary, { [file]: null }, { lib: "x" }],
    "result.sourceMaps": dictionary,
    "result.volatile": paths,
    temporaryTsconfig: text,
  };
  const required: Record<string, readonly unknown[]> = {
    externalInputHashes: dictionary,
    externalInputRealpaths: dictionary,
    format: [1, 2, "3", null],
    result: dictionary,
    "result.diagnostics.0.category": [...text, "unknown"],
    "result.diagnostics.0.code": [null, {}, false],
    "result.diagnostics.0.file": [1, ["x"]],
    "result.diagnostics.0.messageText": text,
    "result.graph.edges": adjacency,
    "result.graph.globals": paths,
    "result.graph.configs": paths,
    "result.graph.membership.inputExtensions": [
      ...paths,
      [],
      ["ts"],
      ["."],
      [".a/b"],
      [".a\\b"],
    ],
    "result.graph.membership.outDir": [1, {}, "relative"],
    "result.graph.membership.declarationDir": [1, {}, "relative"],
    "result.type": ["exception", "x", null],
    "result.typescript": dictionary,
    scratchDirectory: text,
  };
  // Entries of a dictionary: any number may stand there, none may be wrong.
  const entries: Record<string, readonly unknown[]> = {
    "externalInputHashes./lib": text,
    "externalInputRealpaths./lib": [1, ["x"]],
    "result.sourceMaps.main": key,
    "result.typescript.main": key,
  };
  // Fields that forbid sharing whatever they hold.
  const forbidden: Record<string, readonly unknown[]> = {
    // True where the environments differ, as this one's does.
    "result.environmentReadsUndeclared": [false, null, "x", true],
    "result.observationsComplete": [false, true, null],
    "result.workspaceInputs": [[], null],
    "result.workspaceReplayRequired": [true, false],
  };

  const ledger = new TestFailureLedger();

  // 1. The complete manifest, its optional fields, and a failed compile.
  await ledger.rowAsync("complete manifest", async () => {
    assert.equal((await claim(complete))?.kind, "adopt");
  });
  await ledger.rowAsync("missing graph edges", async () => {
    assert.equal(
      (await claim(changed(complete, "result.graph.edges", undefined)))?.kind,
      "compile",
      "missing graph edges require a fresh compile",
    );
  });
  await ledger.rowAsync("projected fields", async () => {
    const projected = await claim({
      ...complete,
      extra: "outside",
      result: { ...complete.result, extra: "inside" },
    });
    assert.ok(projected?.kind === "adopt");
    assert.equal("extra" in projected.publication, false);
    const projectedResult = projected.publication.result;
    assert.equal("extra" in projectedResult, false);
    assert.ok(projectedResult.type === "success");
    assert.deepEqual(projectedResult.graph, complete.result.graph);
    assert.deepEqual(
      projectedResult.hostInputHashes,
      complete.result.hostInputHashes,
    );
  });
  for (const at of Object.keys(optional))
    await ledger.rowAsync(`without ${at}`, async () => {
      assert.equal(
        (await claim(changed(complete, at, undefined)))?.kind,
        "adopt",
        `without ${at}`,
      );
    });
  const failure = changed(complete, "result.type", "failure") as object;
  await ledger.rowAsync("failure manifest", async () => {
    assert.equal((await claim(failure))?.kind, "adopt");
  });
  await ledger.rowAsync("global diagnostics", async () => {
    assert.equal(
      (await claim(changed(failure, "result.diagnostics.0.file", null)))?.kind,
      "adopt",
      "global diagnostics have no source file",
    );
  });
  await ledger.rowAsync("failure hostInputs shape", async () => {
    assert.equal(
      (await claim(changed(failure, "result.hostInputs", {})))?.kind,
      "compile",
      "diagnostics require the same evidence as successful output",
    );
  });
  await ledger.rowAsync("failure without diagnostics", async () => {
    assert.equal(
      (await claim(changed(failure, "result.diagnostics", undefined)))?.kind,
      "compile",
      "a failure without its diagnostics",
    );
  });

  // 2. Everything else is compiled again.
  const rows: [string, unknown][] = [
    ...Object.keys(required).map((at): [string, unknown] => [at, undefined]),
    ...[optional, required, entries, forbidden].flatMap((table) =>
      Object.entries(table).flatMap(([at, values]) =>
        values.map((value): [string, unknown] => [at, value]),
      ),
    ),
  ];
  for (const [at, value] of rows)
    await ledger.rowAsync(`${at}: ${JSON.stringify(value)}`, async () => {
      assert.equal(
        (await claim(changed(complete, at, value)))?.kind,
        "compile",
        `${at}: ${JSON.stringify(value)}`,
      );
    });
  for (const whole of [null, [], "x"])
    await ledger.rowAsync(`whole: ${JSON.stringify(whole)}`, async () => {
      assert.equal((await claim(whole))?.kind, "compile");
    });

  // 3. A source map is judged when it is read, once per publication.
  const readMap = async (stored: string): Promise<unknown> => {
    const manifest = changed(complete, "result.sourceMaps", {
      main: payload(stored),
    });
    const adopted = await claim(manifest);
    assert.ok(adopted?.kind === "adopt", stored);
    const { result } = adopted.publication;
    assert.ok(result.type === "success");
    try {
      return result.sourceMaps!.main;
    } catch (error) {
      assert.ok(error instanceof TtscSharedPayloadError, stored);
      assert.equal((await claim(manifest))?.kind, "compile", stored);
      return undefined;
    }
  };
  for (const at of ["sourceRoot", "sourcesContent"]) {
    await ledger.rowAsync(`map without ${at}`, async () => {
      const smaller = changed(map, at, undefined);
      assert.deepEqual(await readMap(JSON.stringify(smaller)), smaller, at);
    });
  }
  await ledger.rowAsync("complete map", async () => {
    assert.deepEqual(await readMap(JSON.stringify(map)), map);
  });
  for (const [at, values] of Object.entries({
    mappings: [...text, undefined],
    names: ["x", [1], null, undefined],
    sourceRoot: text,
    sources: ["x", [1], null, undefined],
    sourcesContent: ["x", [1], null],
    version: [2, "3", undefined],
  }))
    for (const value of values)
      await ledger.rowAsync(`map ${at}: ${JSON.stringify(value)}`, async () => {
        assert.equal(
          await readMap(JSON.stringify(changed(map, at, value))),
          undefined,
          `${at}: ${JSON.stringify(value)}`,
        );
      });
  for (const stored of ["null", "[]", "1", "{"])
    await ledger.rowAsync(`map damaged ${stored}`, async () => {
      assert.equal(await readMap(stored), undefined, stored);
    });
  ledger.throwIfFailed("Shared publication schema checks failed");
}
