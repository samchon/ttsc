import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { refreshFilesystemClockReference } from "../../../../../packages/unplugin/src/core/transform/clock/refreshFilesystemClockReference";
import { createHostPathIdentityContext } from "../../../../../packages/unplugin/src/core/transform/filesystem/createHostPathIdentityContext";
import { inheritedProjectWalkProof } from "../../../../../packages/unplugin/src/core/transform/generation/inheritedProjectWalkProof";
import { collectProjectInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/project/collectProjectInputSnapshot";
import { compilerGraphInputProofFailures } from "../../../../../packages/unplugin/src/core/transform/validation/compilerGraphInputProofFailures";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a capture after an edit reads only the edited file, and its graph
 * replay reads no file its walk already proved.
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
 * 3. Replay a graph whose compiler reads the walk proved: require no read; a
 *    proven hash that differs, and a real change, each read the file and only
 *    the change fails.
 *
 * @evidence contracts/testing.md#behavioral-verification The production walker, inheritance rule and graph replay run over real files through the cache filesystem seam, which counts every content read.
 * @evidence contracts/testing.md#independent-expectations One edited file in eight, and a compiler hash authored from the bytes, fix the expected reads independently of the code.
 * @evidence contracts/testing.md#distinguishing-cases An edited and an unedited file, a lending and a refused generation, and a proven, a mismatched and a changed graph read take different paths.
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

  // 3. The graph replay takes the walk's proven hashes.
  const main = path.join(root, names[0]!);
  const other = path.join(root, names[1]!);
  const hash = (file: string) =>
    createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  const result: ITtscCompilerTransformation.ISuccess = {
    type: "success",
    typescript: {},
    graph: {
      edges: { [names[0]!]: [other] },
      configs: [],
      globals: [],
      inputObservations: Object.fromEntries(
        [main, other].map((file) => [
          file,
          {
            readFile: { hash: hash(file), ok: true },
            realpath: { ok: true, path: fs.realpathSync.native(file) },
          },
        ]),
      ),
      inputHashes: Object.fromEntries(
        [main, other].map((file) => [file, hash(file)]),
      ),
      inputRealpaths: Object.fromEntries(
        [main, other].map((file) => [file, fs.realpathSync.native(file)]),
      ),
    },
  };
  TRANSFORM_RESULT_FILESYSTEM.set(result, filesystem);
  const generation = {
    inputHashes: after.hashes,
    membershipPolicy: policy,
    projectRoot: root,
    result,
    tsconfig: path.join(root, "tsconfig.json"),
  } as TtscCachedProjectTransform;
  const replay = (proven: Record<string, string | undefined>) => {
    reads.clear();
    const failures = compilerGraphInputProofFailures(
      generation,
      (file) => proven[file],
    );
    return {
      failures: failures.entries.length,
      read: [...reads.keys()].sort(),
    };
  };
  assert.deepEqual(
    replay({ [main]: hash(main), [other]: hash(other) }),
    { failures: 0, read: [] },
    "proven reads are not read again",
  );
  assert.deepEqual(
    replay({ [main]: "0".repeat(64), [other]: hash(other) }),
    { failures: 0, read: [names[0]!] },
    "a proof that differs replays the read",
  );
  fs.writeFileSync(other, "export const v1 = 11;\n");
  assert.deepEqual(
    replay({ [main]: hash(main) }),
    { failures: 1, read: [names[1]!] },
    "a change is still found",
  );
}
