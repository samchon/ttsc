import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { TtscSharedPayloadError } from "../../../../../packages/unplugin/src/core/transform/errors/TtscSharedPayloadError";
import { claimSharedCompile } from "../../../../../packages/unplugin/src/core/transform/session/claimSharedCompile";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a stored compile is adopted only when every field has its shape, and
 * a stored source map only when provenance can read it.
 *
 * Another version or a stopped write can leave any JSON in the store. An
 * adopted result replaces a compile, so a damaged field must lead to a compile
 * instead of a crash or a wrong module.
 *
 * 1. Adopt a manifest with every field, then without each optional one.
 * 2. Remove each required field, give every field each wrong shape and add each
 *    marker that forbids sharing. Require a compile for every row.
 * 3. Adopt manifests whose source map payload has each wrong shape. Require the
 *    read to fail and the next claim to compile.
 *
 * @evidence contracts/testing.md#behavioral-verification The real claim reads one authored manifest per row, and the kind of the claim is compared. Source maps are read through the adopted result.
 * @evidence contracts/testing.md#independent-expectations The manifest, its payloads and their SHA-256 names are authored here. No publication writes them.
 * @evidence contracts/testing.md#distinguishing-cases Every field stands once in an adopted manifest and once per wrong shape, so one dropped check fails the row that names its field.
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
  const complete = {
    environment: "publisher",
    externalInputHashes: { "/lib": "x" },
    externalInputRealpaths: { "/gone": null, "/lib": "/real" },
    format: 2,
    programGeneration: "host-1",
    result: {
      diagnostics: [{ character: 1, file: "/main", line: 1, messageText: "x" }],
      environmentInputs: {},
      graph: {},
      hostInputProofFailures: {},
      sourceMaps: { main: payload(JSON.stringify(map)) },
      type: "success",
      typescript: { main: code },
    },
    scratchDirectory: "/scratch",
    temporaryTsconfig: "/scratch/tsconfig.json",
  };
  const text = [1, null, ["x"]];
  const count = ["1", null];
  const dictionary = [null, [], "x", 1];
  const key = ["x", 1, code.toUpperCase(), "0".repeat(64)];
  const optional: Record<string, readonly unknown[]> = {
    programGeneration: text,
    "result.diagnostics": [null, {}, "x", [null], ["x"]],
    "result.diagnostics.0.character": count,
    "result.diagnostics.0.file": text,
    "result.diagnostics.0.line": count,
    environment: text,
    "result.environmentInputs": dictionary,
    "result.graph": dictionary,
    "result.hostInputProofFailures": [...dictionary, { "/lib": "moved" }],
    "result.sourceMaps": dictionary,
    temporaryTsconfig: text,
  };
  const required: Record<string, readonly unknown[]> = {
    externalInputHashes: dictionary,
    externalInputRealpaths: dictionary,
    format: [1, "2", null],
    result: dictionary,
    "result.diagnostics.0.messageText": text,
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

  // 1. The complete manifest, its optional fields, and a failed compile.
  assert.equal((await claim(complete))?.kind, "adopt");
  for (const at of Object.keys(optional))
    assert.equal(
      (await claim(changed(complete, at, undefined)))?.kind,
      "adopt",
      `without ${at}`,
    );
  const failure = changed(complete, "result.type", "failure") as object;
  assert.equal((await claim(failure))?.kind, "adopt");
  assert.equal(
    (await claim(changed(failure, "result.diagnostics", undefined)))?.kind,
    "compile",
    "a failure without its diagnostics",
  );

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
    assert.equal(
      (await claim(changed(complete, at, value)))?.kind,
      "compile",
      `${at}: ${JSON.stringify(value)}`,
    );
  for (const whole of [null, [], "x"])
    assert.equal((await claim(whole))?.kind, "compile");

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
    const smaller = changed(map, at, undefined);
    assert.deepEqual(await readMap(JSON.stringify(smaller)), smaller, at);
  }
  assert.deepEqual(await readMap(JSON.stringify(map)), map);
  for (const [at, values] of Object.entries({
    mappings: [...text, undefined],
    names: ["x", [1], null, undefined],
    sourceRoot: text,
    sources: ["x", [1], null, undefined],
    sourcesContent: ["x", [1], null],
    version: [2, "3", undefined],
  }))
    for (const value of values)
      assert.equal(
        await readMap(JSON.stringify(changed(map, at, value))),
        undefined,
        `${at}: ${JSON.stringify(value)}`,
      );
  for (const stored of ["null", "[]", "1", "{"])
    assert.equal(await readMap(stored), undefined, stored);
}
