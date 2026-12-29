import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a project record is read back whole or not at all, whichever of its
 * fields is damaged.
 *
 * Another version, a stopped write or a cleaner can leave any JSON in the file.
 * A field that was let through with a wrong shape would crash a later observer,
 * or prove a module that nobody observed.
 *
 * 1. Round-trip a complete record. Reject live workspace metadata and attempts to
 *    supply the observer's root codec from disk.
 * 2. Remove each optional field, and require the record without it.
 * 3. Remove each required field and give every field each wrong shape, one at a
 *    time, and require no record.
 * 4. Read an absent file and texts that are no JSON object.
 *
 * @evidence contracts/testing.md#behavioral-verification The real reader runs over one authored file per row, and the complete result is compared.
 * @evidence contracts/testing.md#independent-expectations The complete record, the kind of each field and the wrong values are authored literals of the documented format. No writer or validator produces them.
 * @evidence contracts/testing.md#distinguishing-cases A replay marker survives while embedded workspace metadata is refused. A nested walk needs its membership codec while the root cannot supply one. Unrecognized root fields are omitted. Each damaged field is isolated, including null where a string is required.
 * @evidence contracts/testing.md#execution-ownership Unit layer: one synchronous reader over a temporary file. No compile, watcher or host runs.
 */
export function test_project_record_reader_refuses_every_malformed_field(): void {
  const file = path.join(
    TestProject.tmpdir("ttsc-unplugin-record-schema-"),
    "record.json",
  );
  const hash = "a".repeat(64);
  const policy = {
    directoryExclusionOrigins: {
      declarationDir: "/types",
      exclude: ["dist"],
      outDir: "/dist",
      useImplicitOutputExclusions: true,
    },
    excludedDirectories: ["/dist"],
    extensionOptionOrigins: {
      allowJs: true,
      checkJs: false,
      mapperExtensions: [".sql"],
      module: "esnext",
      moduleResolution: "bundler",
      resolveJsonModule: true,
    },
    inputExtensions: [".ts"],
    rootFileSpecs: {
      exclude: ["**/*.spec.ts"],
      files: ["main.ts"],
      include: ["src"],
      root: { nativepath: "/Root", path: "/root", realpath: "/root" },
    },
    sources: ["/root/tsconfig.json"],
    useCaseSensitiveFileNames: true,
  };
  const input = (state: object) => ({ identity: "id", missing: false, state });
  const complete = {
    compilerArguments: { identity: hash, runExternalCode: true },
    dependencies: ["/root/lib.d.ts"],
    environmentInputs: { MODE: hash },
    globals: ["/root/env.d.ts"],
    inputs: {
      folder: { identity: "id", missing: true, unavailable: "not-file" },
      gone: { identity: "id", missing: true, unavailable: "missing" },
      graph: input({ codec: "graph", hash: "x", realpath: null }),
      host: input({ codec: "host", hash: "x", manifest: "x" }),
      linked: input({ codec: "graph", hash: "x", realpath: "/real" }),
      predicates: input({
        codec: "predicates",
        observation: { fileExists: true },
      }),
      tree: input({ codec: "tree", digest: "x" }),
      walk: input({
        codec: "membership",
        digest: "x",
        directories: ["/root"],
        policy,
      }),
    },
    membership: { digest: "x", directories: ["/root"], policy },
    privateStorage: true,
    recoveryTree: { digest: null, file: path.resolve("compiler") },
    root: "/root",
    routed: ["/root/routing.json"],
    signal: 1,
    told: true,
    tsconfig: "/root/tsconfig.json",
    workspaceReplayRequired: true,
  };

  /** The complete record with one field replaced, or removed. */
  const changed = (at: string, value: unknown): unknown => {
    // Not `structuredClone`, which would keep the two policies one object.
    const record: Record<string, unknown> = JSON.parse(
      JSON.stringify(complete),
    );
    const keys = at.split(".");
    const last = keys.pop()!;
    let owner = record;
    for (const key of keys) {
      owner = owner[key] as Record<string, unknown>;
      assert.ok(owner, at);
    }
    assert.ok(last in owner, at);
    if (value === undefined) delete owner[last];
    else owner[last] = value;
    return record;
  };
  const read = (record: unknown) => {
    fs.writeFileSync(file, JSON.stringify(record));
    return readProjectRecordFile(file);
  };

  const ledger = new TestFailureLedger();

  // 1. The whole record, and the other values the format allows.
  ledger.row("complete record", () =>
    assert.deepEqual(read(complete), complete),
  );
  for (const key of ["host", "folder"] as const)
    for (const workspace of [null, {}, { entries: [] }])
      ledger.row(`workspace ${key}: ${JSON.stringify(workspace)}`, () =>
        assert.equal(
          read(
            changed(`inputs.${key}`, { ...complete.inputs[key], workspace }),
          ),
          undefined,
          "live workspace evidence cannot come from disk",
        ),
      );
  ledger.row("membership codec", () =>
    assert.equal(
      read(changed("membership", { ...complete.membership, codec: "host" })),
      undefined,
      "the observer chooses the membership codec",
    ),
  );
  ledger.row("membership extra", () =>
    assert.deepEqual(
      read(changed("membership", { ...complete.membership, extra: true })),
      complete,
    ),
  );
  for (const [at, value] of [
    ["membership", null],
    ["recoveryTree.digest", hash],
  ] as const) {
    ledger.row(`allowed ${at}`, () => {
      const record = changed(at, value);
      assert.deepEqual(read(record), record, at);
    });
  }
  for (const value of [false, 1, "true"])
    ledger.row(`privateStorage ${JSON.stringify(value)}`, () =>
      assert.deepEqual(
        read(changed("privateStorage", value)),
        changed("privateStorage", undefined),
        "only true marks private storage",
      ),
    );

  const P = "membership.policy";
  const text = [1, null, ["x"]];
  const flag = ["true", 1, null];
  const list = ["x", null, {}, ["x", 1]];
  const dictionary = [null, [], "x", 1];
  const optional: Record<string, readonly unknown[]> = {
    compilerArguments: dictionary,
    "compilerArguments.runExternalCode": flag,
    dependencies: list,
    // An older version kept the value itself, or null for an unset variable.
    environmentInputs: [
      ...dictionary,
      { MODE: "production" },
      { MODE: null },
      { MODE: hash.toUpperCase() },
      { "": hash },
    ],
    globals: list,
    "inputs.gone.unavailable": ["elsewhere", null, true],
    "inputs.host.state": dictionary,
    "inputs.host.state.manifest": text,
    recoveryTree: dictionary,
    routed: list,
    told: [false, 1, null],
    workspaceReplayRequired: [false, 1, null],
    [`${P}.directoryExclusionOrigins`]: dictionary,
    [`${P}.directoryExclusionOrigins.declarationDir`]: text,
    [`${P}.directoryExclusionOrigins.outDir`]: text,
    [`${P}.directoryExclusionOrigins.useImplicitOutputExclusions`]: flag,
    [`${P}.extensionOptionOrigins`]: dictionary,
    [`${P}.extensionOptionOrigins.allowJs`]: flag,
    [`${P}.extensionOptionOrigins.checkJs`]: flag,
    [`${P}.extensionOptionOrigins.module`]: text,
    [`${P}.extensionOptionOrigins.moduleResolution`]: text,
    [`${P}.extensionOptionOrigins.resolveJsonModule`]: flag,
    [`${P}.rootFileSpecs`]: dictionary,
    [`${P}.rootFileSpecs.exclude`]: list,
    [`${P}.rootFileSpecs.root`]: dictionary,
    [`${P}.rootFileSpecs.root.nativepath`]: text,
    [`${P}.useCaseSensitiveFileNames`]: flag,
  };
  const required: Record<string, readonly unknown[]> = {
    "compilerArguments.identity": [...text, hash.slice(1), hash.toUpperCase()],
    inputs: dictionary,
    "inputs.graph.state.hash": text,
    "inputs.graph.state.realpath": [1, ["x"]],
    "inputs.host.identity": text,
    "inputs.host.missing": flag,
    "inputs.host.state.codec": ["unknown", 1, null],
    "inputs.host.state.hash": text,
    "inputs.predicates.state.observation": dictionary,
    "inputs.tree.state.digest": text,
    "inputs.walk.state.digest": text,
    "inputs.walk.state.directories": list,
    "inputs.walk.state.policy": dictionary,
    membership: [[], "x", 1],
    "membership.digest": text,
    "membership.directories": list,
    [P]: dictionary,
    [`${P}.directoryExclusionOrigins.exclude`]: list,
    [`${P}.excludedDirectories`]: list,
    [`${P}.extensionOptionOrigins.mapperExtensions`]: list,
    [`${P}.inputExtensions`]: list,
    [`${P}.rootFileSpecs.files`]: list,
    [`${P}.rootFileSpecs.include`]: list,
    [`${P}.rootFileSpecs.root.path`]: text,
    [`${P}.rootFileSpecs.root.realpath`]: text,
    [`${P}.sources`]: list,
    "recoveryTree.digest": [1, "x", hash.slice(1), hash.toUpperCase()],
    "recoveryTree.file": [...text, "compiler"],
    root: text,
    signal: ["1", null, true],
    tsconfig: text,
  };

  // 2. An optional field may be absent.
  for (const at of Object.keys(optional)) {
    ledger.row(`without ${at}`, () => {
      const record = changed(at, undefined);
      assert.deepEqual(read(record), record, `without ${at}`);
    });
  }

  // 3. A wrong shape refuses the record, and so does a missing required field.
  const refused = (at: string, value: unknown): void =>
    ledger.row(`${at}: ${JSON.stringify(value)}`, () =>
      assert.equal(
        read(changed(at, value)),
        undefined,
        `${at}: ${JSON.stringify(value)}`,
      ),
    );
  for (const at of Object.keys(required)) refused(at, undefined);
  for (const table of [optional, required])
    for (const [at, values] of Object.entries(table))
      for (const value of values) refused(at, value);
  for (const value of dictionary) refused("inputs.host", value);

  // 4. No record at all. JSON can hold a number that overflows.
  for (const damaged of [
    "",
    "null",
    "[]",
    "1",
    JSON.stringify(complete).slice(0, -1),
    JSON.stringify(complete).replace('"signal":1', '"signal":1e999'),
  ]) {
    ledger.row(`damaged ${damaged.slice(0, 20)}`, () => {
      fs.writeFileSync(file, damaged);
      assert.equal(
        readProjectRecordFile(file),
        undefined,
        damaged.slice(0, 20),
      );
    });
  }
  ledger.row("absent", () => {
    fs.rmSync(file);
    assert.equal(readProjectRecordFile(file), undefined, "absent");
  });
  ledger.throwIfFailed("Project record reader schema checks failed");
}
