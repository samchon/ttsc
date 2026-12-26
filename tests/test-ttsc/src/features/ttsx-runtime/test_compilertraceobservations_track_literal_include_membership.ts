import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { CompilerTraceObservations } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerTraceObservations";
import { RuntimeBuildInputs } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildInputs";
import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { RuntimeInputProof } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";
import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";

/**
 * Verifies that a new literal include invalidates the runtime build even when
 * no source imports it (#3287).
 *
 * 1. Record an authored trace while three named files are missing.
 * 2. Add a sibling, then each named file, and replay after each edit.
 * 3. Change a name or remove its parent after the compile began.
 * 4. Reject old requests and a config changed after root selection.
 *
 * @evidence contracts/testing.md#behavioral-verification Production trace capture and replay read an actual temporary project. The request uses a package selected by the build context.
 * @evidence contracts/testing.md#independent-expectations The include array names the only new roots. A missing file can appear without ever becoming a directory.
 * @evidence contracts/testing.md#distinguishing-cases An unrelated sibling, added and removed sources, a missing parent and a parent removed during compilation separate replay from publication.
 * @evidence contracts/testing.md#execution-ownership This unit supplies the compiler report and uses an authored compiler without starting a process.
 */
export function test_compilertraceobservations_track_literal_include_membership(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": "{}",
      "tsconfig.json": JSON.stringify({
        include: [
          "main.ts",
          "extra.ts",
          "lib/nested/added.ts",
          "mixed.ts/**/*.ts",
          "mixed.ts",
        ],
      }),
      "main.ts": "export {};",
    }),
  );
  const config = path.join(root, "tsconfig.json");
  const main = path.join(root, "main.ts");
  const extra = path.join(root, "extra.ts");
  const library = path.join(root, "lib");
  fs.mkdirSync(library);
  const nested = path.join(library, "nested");
  const added = path.join(nested, "added.ts");
  const emit = path.join(root, "private");
  const selection = readProjectConfig({ tsconfig: config });
  const observe = (
    stamped: ReadonlyMap<bigint, bigint> | false,
    ...files: string[]
  ) => {
    const contents = RuntimeInputContents.open(
      config,
      undefined,
      RuntimeInputProof.textCodec,
      stamped,
    );
    try {
      return CompilerTraceObservations.observe({
        ...selection,
        output: [main, ...files].join("\n"),
        configInputs: [],
        compilerArgs: [],
        contents,
      });
    } finally {
      contents.close();
    }
  };
  const record = (...args: Parameters<typeof observe>) => {
    const result = observe(...args);
    assert.ok(result);
    return result;
  };
  const replay = (proof: ReturnType<typeof record>) => {
    const contents = RuntimeInputContents.open(
      config,
      undefined,
      RuntimeInputProof.textCodec,
    );
    try {
      return RuntimeInputProof.replay(proof, emit, contents);
    } finally {
      contents.close();
    }
  };
  const references = path.join(root, "references");
  fs.mkdirSync(references);
  const mint = () => {
    nextFilesystemTick();
    const stamps = PluginContentIdentities.mintReference(references);
    nextFilesystemTick();
    return stamps;
  };
  const missing = record(mint());
  fs.writeFileSync(path.join(root, "unrelated.ts"), "export {};");
  assert.equal(replay(missing), undefined);
  const before = mint();
  fs.writeFileSync(extra, "export const x: string = 1;");
  assert.equal(
    replay(missing),
    extra,
    "runtime hit missed an added literal include",
  );
  assert.throws(() => record(before), RuntimeInputContents.UnsettledInput);
  const present = record(false, extra);
  assert.equal(replay(present), undefined);
  fs.unlinkSync(extra);
  assert.equal(replay(present), extra);
  assert.equal(replay(missing), undefined);
  fs.mkdirSync(nested);
  fs.writeFileSync(added, "export {};");
  assert.equal(replay(missing), added);
  const compiled = mint();
  fs.unlinkSync(added);
  fs.rmdirSync(nested);
  assert.throws(() => record(compiled), RuntimeInputContents.UnsettledInput);
  assert.equal(replay(missing), undefined);
  const mixed = path.join(root, "mixed.ts");
  fs.writeFileSync(mixed, "export {};");
  assert.equal(replay(missing), mixed);
  fs.unlinkSync(mixed);
  fs.mkdirSync(mixed);
  const directory = record(false);
  assert.equal(replay(directory), undefined);
  fs.writeFileSync(path.join(mixed, "new.ts"), "export {};");
  assert.equal(replay(directory), mixed);

  const compiler = new AuthoredCompiler(root);
  const identity = compiler.run(() => {
    const execution = BuildExecution.resolveExecutionContext({
      cwd: root,
      env: { TTSC_TSGO_BINARY: undefined },
      plugins: false,
    });
    return RuntimeBuildInputs.create(
      {
        emit: true,
        forceEmitProvenance: true,
        isolateOutputsTo: emit,
        runtimeCacheDir: path.join(root, "cache"),
      },
      execution,
    )?.identity();
  });
  assert.ok(identity);
  const { format } = JSON.parse(identity);
  assert.ok(
    format > 5,
    "a request could replay an incomplete native graph proof",
  );
  assert.ok(
    format > 7,
    "a request could replay an incomplete project reference proof",
  );
  fs.writeFileSync(config, JSON.stringify({ include: ["*.ts"] }));
  assert.equal(observe(false), undefined);
}
