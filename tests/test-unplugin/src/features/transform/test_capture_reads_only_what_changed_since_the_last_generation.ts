import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";
import { compilerInputTextHash } from "ttsc/internal/compiler-input";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { refreshFilesystemClockReference } from "../../../../../packages/unplugin/src/core/transform/clock/refreshFilesystemClockReference";
import { createHostPathIdentityContext } from "../../../../../packages/unplugin/src/core/transform/filesystem/createHostPathIdentityContext";
import { captureTransformSourceHashes } from "../../../../../packages/unplugin/src/core/transform/generation/captureTransformSourceHashes";
import { graphReplayProof } from "../../../../../packages/unplugin/src/core/transform/generation/graphReplayProof";
import { inheritedProjectWalkProof } from "../../../../../packages/unplugin/src/core/transform/generation/inheritedProjectWalkProof";
import { collectProjectInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/project/collectProjectInputSnapshot";
import { captureExternalInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/validation/captureExternalInputSnapshot";
import { compilerGraphInputProofFailures } from "../../../../../packages/unplugin/src/core/transform/validation/compilerGraphInputProofFailures";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";

/**
 * Verifies a capture after an edit reads only the edited file, and its graph
 * replay reads no file its walk or external snapshot already proved.
 *
 * Each generation's two walks read and hashed every project file, and the graph
 * replay read each Program file a third time, although the replaced generation
 * and the first walk had proven those hashes (samchon/ttsc#2163).
 *
 * 1. Walk a project of eight files as the last accepted generation, edit one, and
 *    walk with the proofs that generation lends, then again with the first
 *    walk's proofs as the capture does after its compile: require the edited
 *    file read at most twice and no other file read.
 * 2. Lend the same generation to a walk under another root and under another case
 *    rule: require nothing lent.
 * 3. Replay a graph through the capture's own proof composition: require no read
 *    of a walked or external input either proved, a read and a failure for a
 *    byte-order-marked file the compiler decoded differently, and a failure for
 *    a walk hash the file contradicts and for a real change.
 * 4. Capture an imported and a resolver input outside the walk again beside the
 *    generation that proved them: require no read. Change and restore each one:
 *    require a refusal, then a read of that file alone.
 * 5. Take the source baseline of two walked outputs and one outside the walk:
 *    require the walk's hashes and a read of the outside one alone.
 *
 * @evidence contracts/testing.md#behavioral-verification The production walker, inheritance rule and graph replay run over real files through the cache filesystem seam, which counts every content read.
 * @evidence contracts/testing.md#independent-expectations One edited file in eight, and a compiler hash authored from the bytes, fix the expected reads independently of the code.
 * @evidence contracts/testing.md#distinguishing-cases An edited and an unedited file, a lending and a refused generation, and a walk-proven, an externally proven, a byte-order-marked, a contradicted and a changed graph read take different paths. An imported input contrasts with one the compiler only consulted, each unchanged, changed and restored.
 * @evidence contracts/testing.md#execution-ownership Unit test: no compiler, watcher or host runs; the runner owns the temporary roots.
 */
export function test_capture_reads_only_what_changed_since_the_last_generation(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-capture-reads-"),
  );
  const names = Array.from({ length: 8 }, (_, index) => `src/mod${index}.ts`);
  TestProject.writeFiles(root, {
    "tsconfig.json": '{"include":["src"]}',
    ...Object.fromEntries(
      names.map((name, index) => [
        name,
        `export const v${index} = ${index};\n`,
      ]),
    ),
  });
  for (const name of names)
    fs.utimesSync(path.join(root, name), new Date(0), new Date(0));
  nextFilesystemTick();
  const reads = new Map<string, number>();
  const filesystem = transformFilesystem(
    createTtscTransformCache({
      readFile(file) {
        const name = path.relative(root, file).split(path.sep).join("/");
        reads.set(name, (reads.get(name) ?? 0) + 1);
        return fs.readFileSync(file);
      },
    }),
  );
  const clock = TestProject.tmpdir("ttsc-capture-reads-clock-");
  const mint = () => refreshFilesystemClockReference(clock, filesystem, root);
  const identities = createHostPathIdentityContext(filesystem);
  const policy = readProjectMembershipPolicy(path.join(root, "tsconfig.json"));
  const walk = (
    proven: Parameters<typeof collectProjectInputSnapshot>[3],
  ): ReturnType<typeof collectProjectInputSnapshot> =>
    collectProjectInputSnapshot(root, identities, filesystem, proven, {
      policy,
    });

  // 1. The last accepted generation lends its proofs to the next capture.
  mint();
  const last = walk(undefined);
  assert.equal(reads.size, names.length, "the first generation reads all");
  const accepted = {
    authority: GenerationAuthority.INCOMPLETE,
    inputHashes: last.hashes,
    inputSignatures: last.provenSignatures,
    membershipPolicy: policy,
    projectRoot: root,
  } as TtscCachedProjectTransform;
  const edited = names[3]!;
  fs.writeFileSync(path.join(root, edited), "export const v3 = 33;\n");
  reads.clear();
  mint();
  const before = walk(
    inheritedProjectWalkProof(accepted, root, policy.useCaseSensitiveFileNames),
  );
  mint();
  const after = walk({
    hashes: before.hashes,
    signatures: before.provenSignatures,
  });
  assert.deepEqual([...reads.keys()], [edited], "only the edited file is read");
  assert.ok(reads.get(edited)! <= 2, "the edited file is read at most twice");
  assert.equal(
    after.hashes[edited],
    createHash("sha256").update("export const v3 = 33;\n").digest("hex"),
  );

  // 2. Another root or case rule borrows nothing.
  assert.equal(
    inheritedProjectWalkProof(
      accepted,
      path.join(root, "src"),
      policy.useCaseSensitiveFileNames,
    ),
    undefined,
  );
  assert.equal(
    inheritedProjectWalkProof(
      accepted,
      root,
      policy.useCaseSensitiveFileNames === true ? false : true,
    ),
    undefined,
  );

  // 3. The graph replay takes what the walk and the external snapshot proved.
  const main = path.join(root, names[0]!);
  const other = path.join(root, names[1]!);
  const marked = path.join(root, "src", "marked.ts");
  const external = path.join(
    TestProject.physicalPath(TestProject.tmpdir("ttsc-capture-reads-ext-")),
    "index.d.ts",
  );
  const bom = Buffer.from([0xef, 0xbb, 0xbf]);
  const markedText = Buffer.from("export const marked = 1;\n");
  // The compiler read two marks and decoded one; the file now holds one.
  const compiledMarked = Buffer.concat([bom, bom, markedText]);
  fs.writeFileSync(marked, Buffer.concat([bom, markedText]));
  fs.writeFileSync(external, "export declare const external: 1;\n");
  fs.utimesSync(marked, new Date(0), new Date(0));
  const hash = (file: string) => compilerInputTextHash(fs.readFileSync(file));
  const graphed = [main, other, external];
  const result: ITtscCompilerTransformation.ISuccess = {
    type: "success",
    typescript: {},
    graph: {
      edges: { [names[0]!]: [other, marked, external] },
      configs: [],
      globals: [],
      inputObservations: Object.fromEntries([
        ...graphed.map((file) => [
          file,
          {
            readFile: { hash: hash(file), ok: true },
            realpath: { ok: true, path: fs.realpathSync.native(file) },
          },
        ]),
        [
          marked,
          {
            readFile: { hash: compilerInputTextHash(compiledMarked), ok: true },
            realpath: { ok: true, path: fs.realpathSync.native(marked) },
          },
        ],
      ]),
      inputHashes: {
        ...Object.fromEntries(graphed.map((file) => [file, hash(file)])),
        [marked]: compilerInputTextHash(compiledMarked),
      },
      inputRealpaths: Object.fromEntries(
        [...graphed, marked].map((file) => [
          file,
          fs.realpathSync.native(file),
        ]),
      ),
    },
  };
  TRANSFORM_RESULT_FILESYSTEM.set(result, filesystem);
  const generation = {
    authority: GenerationAuthority.INCOMPLETE,
    inputHashes: {},
    membershipPolicy: policy,
    projectRoot: root,
    result,
    tsconfig: path.join(root, "tsconfig.json"),
  } as TtscCachedProjectTransform;
  reads.clear();
  mint();
  const captured = walk({
    hashes: after.hashes,
    signatures: after.provenSignatures,
  });
  generation.inputHashes = captured.hashes;
  const snapshot = captureExternalInputSnapshot(
    generation,
    [external],
    undefined,
  );
  const replay = (walked: Parameters<typeof graphReplayProof>[0]["walk"]) => {
    reads.clear();
    const failures = compilerGraphInputProofFailures(
      generation,
      graphReplayProof({
        external: snapshot,
        identities,
        projectRoot: root,
        walk: walked,
      }),
    );
    return {
      failures: failures.entries
        .map((entry) => path.basename(entry.path ?? ""))
        .sort(),
      read: [...reads.keys()].map((name) => path.basename(name)).sort(),
    };
  };
  assert.deepEqual(
    replay(captured),
    { failures: ["marked.ts"], read: ["marked.ts"] },
    "proven reads are not read again, and a marked one is",
  );
  assert.deepEqual(
    replay({
      ...captured,
      hashes: { ...captured.hashes, [names[0]!]: "0".repeat(64) },
    }),
    { failures: ["marked.ts", "mod0.ts"], read: ["marked.ts", "mod0.ts"] },
    "a walk hash the file contradicts fails",
  );
  fs.writeFileSync(other, "export const v1 = 11;\n");
  assert.deepEqual(
    replay({
      ...captured,
      hashes: { [names[0]!]: captured.hashes[names[0]!]! },
    }),
    { failures: ["marked.ts", "mod1.ts"], read: ["marked.ts", "mod1.ts"] },
    "a change is still found",
  );

  // 4. The accepted generation lends what it proved outside the walk.
  const resolver = path.join(path.dirname(external), "resolver.d.ts");
  /** Write a file and let the clock leave the tick that stamped it. */
  const write = (file: string, text: string): void => {
    fs.writeFileSync(file, text);
    nextFilesystemTick();
  };
  write(resolver, "export declare const resolved: 1;\n");
  const outside = [external, resolver];
  const observations = Object.fromEntries(
    outside.map((file) => [
      file,
      {
        readFile: { hash: hash(file), ok: true as const },
        realpath: { ok: true as const, path: fs.realpathSync.native(file) },
      },
    ]),
  );
  const compiled = (): TtscCachedProjectTransform => {
    const answer: ITtscCompilerTransformation.ISuccess = {
      type: "success",
      typescript: {},
      graph: {
        edges: { [names[0]!]: [external] },
        configs: [],
        globals: [],
        resolutionInputs: [resolver],
        inputObservations: observations,
        inputHashes: { [external]: observations[external]!.readFile.hash },
        inputRealpaths: { [external]: fs.realpathSync.native(external) },
      },
    };
    TRANSFORM_RESULT_FILESYSTEM.set(answer, filesystem);
    return { ...generation, result: answer };
  };
  const recapture = (lender: TtscCachedProjectTransform | undefined) => {
    mint();
    reads.clear();
    const next = compiled();
    const proven = captureExternalInputSnapshot(
      next,
      outside,
      undefined,
      lender,
    );
    next.externalInputHashes = proven.hashes;
    next.externalInputObservations = proven.observations;
    next.externalInputRealpaths = proven.realpaths;
    next.externalInputSignatures = proven.signatures;
    return {
      complete: proven.complete,
      next,
      read: [...reads.keys()].map((name) => path.basename(name)).sort(),
    };
  };
  const both = ["index.d.ts", "resolver.d.ts"];
  const first = recapture(undefined);
  assert.equal(first.complete, true);
  assert.deepEqual(first.read, both);
  const second = recapture(first.next);
  assert.equal(second.complete, true);
  assert.deepEqual(second.read, [], "no unchanged input is read again");
  const ledger = new TestFailureLedger();
  for (const file of outside) {
    ledger.row(`external change ${path.basename(file)}`, () => {
      const text = fs.readFileSync(file, "utf8");
      try {
        write(file, text.replace("1", "2"));
        const changed = recapture(second.next);
        assert.equal(changed.complete, false, "the compiler read other text");
        assert.deepEqual(changed.read, [path.basename(file)]);
      } finally {
        write(file, text);
      }
      const restored = recapture(second.next);
      assert.equal(restored.complete, true);
      assert.deepEqual(
        restored.read,
        [path.basename(file)],
        "metadata that moved lends nothing",
      );
      // The accepted generation follows the restored file.
      second.next.externalInputSignatures = recapture(
        restored.next,
      ).next.externalInputSignatures;
    });
  }
  ledger.throwIfFailed("external input change/restore proof rows failed");

  // 5. The source baseline takes the walk's hash and reads what no walk covers.
  const outputs: ITtscCompilerTransformation.ISuccess = {
    type: "success",
    typescript: {
      [names[0]!]: "",
      [names[4]!]: "",
      [path.relative(root, external).split(path.sep).join("/")]: "",
    },
  };
  TRANSFORM_RESULT_FILESYSTEM.set(outputs, filesystem);
  reads.clear();
  const baseline = captureTransformSourceHashes(
    { ...generation, result: outputs },
    path.join(root, names[2]!),
    "selected by the caller",
  );
  assert.deepEqual(Object.values(baseline), [
    captured.hashes[names[0]!],
    captured.hashes[names[4]!],
    createHash("sha256").update(fs.readFileSync(external)).digest("hex"),
    "selected by the caller",
  ]);
  assert.deepEqual(
    [...reads].map(([name, count]) => [path.basename(name), count]),
    [["index.d.ts", 1]],
    "only the source outside the walk is read",
  );
}
