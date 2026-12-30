import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { membershipRecordDigest } from "../../../../packages/unplugin/src/core/bridge/membershipRecordDigest";
import { projectRecordFile } from "../../../../packages/unplugin/src/core/bridge/projectRecordFile";
import { readProjectRecordFile } from "../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { refreshProjectRecordFiles } from "../../../../packages/unplugin/src/core/bridge/refreshProjectRecordFiles";
import { shareInputProofs } from "../../../../packages/unplugin/src/core/bridge/shareInputProofs";
import { writeProjectRecordFile } from "../../../../packages/unplugin/src/core/bridge/writeProjectRecordFile";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { hostInputStateHash } from "../../../../packages/unplugin/src/core/transform/inputs/hostInputStateHash";
import { walkProjectInputs } from "../../../../packages/unplugin/src/core/transform/project/walkProjectInputs";
import { captureCompilerArguments } from "../../../../packages/unplugin/src/core/transform/tsconfig/captureCompilerArguments";
import { resolveCompilerEnvironment } from "../../../../packages/unplugin/src/core/transform/tsconfig/resolveCompilerEnvironment";
import { MISSING_INPUT_STATE } from "../../../../packages/unplugin/src/core/transform/validation/MISSING_INPUT_STATE";
import { readProjectMembershipPolicy } from "../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestFailureLedger } from "../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies a project's record, the one file a build host depends on for every
 * module of the project, is moved by a build start exactly when the project's
 * state on disk differs from what the record holds: an input edited, an absent
 * input appearing, a root file appearing, or the tsconfig vanishing, and never
 * for an unchanged project or a write the walk excludes (samchon/ttsc#1468).
 *
 * A host restoring a module from its persistent cache never runs the adapter
 * for it, so the record is what the host's snapshot compares, and a refresh
 * before the host validates anything is the only place the adapter can learn
 * what changed while nothing ran. The record holds the evidence a generation
 * recorded for each input, and a refresh proves each against the disk the way a
 * delivery proves a generation.
 *
 * A record keeps moving until a delivery writes the state a proof found. The
 * one project that can never deliver again, whose tsconfig is gone, is removed
 * instead, since a start would otherwise move it forever.
 *
 * 1. Write the record of a project from the state of its inputs: a read file, a
 *    file the compile found missing, and the walk's membership under a policy
 *    with an undefined member, which the record must still serialize as JSON a
 *    refresh can read back. Refresh, and assert nothing moved; write below the
 *    output directory and assert nothing moved either.
 * 2. Edit the read file, create the missing one, and add a root file below `src`,
 *    refreshing after each, and assert each moves the record; then assert a
 *    refresh with no delivery since moves it again, since only a delivery
 *    writes the state the refresh found.
 * 3. Remove the tsconfig, refresh twice, and assert the record is removed and
 *    stays removed.
 * 4. Start over three records that name one library in two states, and count its
 *    reads across an edit and its restoration (samchon/ttsc#2446). Then ask the
 *    shared proof about pairs of records, and require one proof for equal
 *    states of one file and two for every other pair.
 *
 * @evidence contracts/testing.md#behavioral-verification refreshProjectRecordFiles advances a real fixture record for content/missing-input/membership changes, stays quiet after restoration or excluded output, and removes a vanished-config record.
 * @evidence contracts/testing.md#independent-expectations Literal signal progression and unchanged timestamp specify the proof state transitions; input bytes are deliberately changed/restored independently of record validation.
 * @evidence contracts/testing.md#distinguishing-cases Unchanged and excluded writes contrast content edits, repeated stale proof, current delivery, missing file appearance/removal, new root member and config removal.
 * @evidence contracts/testing.md#execution-ownership Calls writeProjectRecordFile/readProjectRecordFile/refreshProjectRecordFiles over temporary fixture files in this entry; no native artifact or restarted consumer is required.
 */
export async function test_project_record_moves_exactly_when_the_project_state_does(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-unplugin-project-record-"),
  );
  const tsconfig = path.join(root, "tsconfig.json");
  TestProject.writeFiles(root, {
    "src/main.ts": 'import "./types";\nexport {};\n',
    "src/types.d.ts": "declare const before: 1;\n",
    "tsconfig.json": JSON.stringify({
      compilerOptions: { outDir: "dist" },
      include: ["src"],
    }),
  });
  const tool = path.join(root, ".ttsc");
  const read = path.join(root, "src", "types.d.ts");
  const absent = path.join(root, "src", "later.d.ts");
  const adapterPolicy = readProjectMembershipPolicy(tsconfig);
  const policy = {
    ...adapterPolicy,
    directoryExclusionOrigins: {
      exclude: [],
      ...adapterPolicy.directoryExclusionOrigins,
      declarationDir: undefined,
    },
  };
  const file = projectRecordFile(tool, tsconfig);
  assert.equal(path.dirname(path.dirname(file)), tool);
  const walked = walkProjectInputs(root, undefined, policy);
  assert.ok(
    writeProjectRecordFile(file, {
      compilerArguments: captureCompilerArguments(resolveCompilerEnvironment()),
      inputs: {
        [absent]: {
          identity: absent,
          missing: true,
          state: { codec: "host", hash: MISSING_INPUT_STATE },
          unavailable: "missing",
        },
        [read]: {
          identity: read,
          missing: false,
          state: { codec: "host", hash: hostInputStateHash(read)! },
        },
      },
      membership: {
        digest: membershipRecordDigest(policy, walked.directories),
        directories: walked.directories.map((directory) => directory.path),
        policy,
      },
      root,
      signal: 0,
      tsconfig,
    }),
    "the first write lands",
  );
  const signal = () => readProjectRecordFile(file)?.signal;
  const stamp = () => fs.statSync(file, { bigint: true }).mtimeNs;

  const settled = stamp();
  refreshProjectRecordFiles(tool);
  assert.equal(stamp(), settled, "an unchanged project moves nothing");
  assert.equal(signal(), 0);
  fs.mkdirSync(path.join(root, "dist"), { recursive: true });
  fs.writeFileSync(path.join(root, "dist", "emitted"), "");
  refreshProjectRecordFiles(tool);
  assert.equal(signal(), 0, "an excluded entry is not the project's state");

  fs.writeFileSync(read, "declare const after: 2;\n");
  refreshProjectRecordFiles(tool);
  assert.equal(signal(), 1, "an edited input moves the record");
  refreshProjectRecordFiles(tool);
  assert.equal(signal(), 2, "and keeps moving it until a delivery writes it");

  writeProjectRecordFile(file, {
    compilerArguments: captureCompilerArguments(resolveCompilerEnvironment()),
    ...readProjectRecordFile(file)!,
    inputs: {
      ...readProjectRecordFile(file)!.inputs,
      [read]: {
        identity: read,
        missing: false,
        state: { codec: "host", hash: hostInputStateHash(read)! },
      },
    },
    signal: 0,
  });
  refreshProjectRecordFiles(tool);
  assert.equal(signal(), 0, "the state a delivery wrote holds still");
  fs.writeFileSync(absent, "declare const later: 3;\n");
  refreshProjectRecordFiles(tool);
  assert.equal(signal(), 1, "an absent input appearing moves the record");
  fs.rmSync(absent);
  refreshProjectRecordFiles(tool);
  assert.equal(signal(), 1, "and its removal restores the recorded state");

  fs.writeFileSync(
    path.join(root, "src", "global.d.ts"),
    "declare const g: 1;\n",
  );
  refreshProjectRecordFiles(tool);
  assert.equal(signal(), 2, "a root file appearing moves the record");

  fs.rmSync(tsconfig);
  refreshProjectRecordFiles(tool);
  assert.equal(
    fs.existsSync(file),
    false,
    "a tsconfig that is gone removes the record",
  );
  refreshProjectRecordFiles(tool);
  assert.equal(fs.existsSync(file), false, "and no later start brings it back");
  assertOneStartReadsASharedInputOnce();
  assertOnlyEqualQuestionsShareAProof();
}

/**
 * Ask one start's shared proof about pairs of records. Only an equal state of
 * one file shares its answer, whether it holds or not.
 */
function assertOnlyEqualQuestionsShareAProof(): void {
  const asked: string[] = [];
  const prove: NonNullable<Parameters<typeof shareInputProofs>[0]> = (
    file,
    { state },
    _filesystem,
    projectRoot,
  ) => {
    asked.push(`${file} for ${projectRoot}`);
    return state?.codec !== "host" || state.hash === "held";
  };
  type Evidence = Parameters<typeof prove>[1];
  const base = { identity: "id", missing: false };
  const host = (hash: string): Evidence => ({
    ...base,
    state: { codec: "host", hash },
  });
  const tree: Evidence = { ...base, state: { codec: "tree", digest: "d" } };
  const workspace: Evidence = { ...host("held"), workspace: { entries: [] } };
  const rows: [string, Evidence, string, Evidence, boolean, number][] = [
    ["lib", host("held"), "lib", host("held"), true, 1],
    ["lib", host("moved"), "lib", host("moved"), false, 1],
    ["lib", host("moved"), "lib", host("held"), true, 2],
    ["lib", host("held"), "other", host("held"), true, 2],
    // A project builds its plugin and its workspace facts for itself.
    ["plugin", tree, "plugin", tree, true, 2],
    ["lib", workspace, "lib", workspace, true, 2],
    ["lib", host("held"), "lib", workspace, true, 2],
    ["lib", base, "lib", base, true, 2],
  ];
  const ledger = new TestFailureLedger();
  for (const [
    index,
    [first, left, second, right, answer, proofs],
  ] of rows.entries()) {
    ledger.row(`pair ${index}: ${first} -> ${second}`, () => {
      asked.length = 0;
      const holds = shareInputProofs(prove);
      holds(first, left, undefined, "a");
      assert.equal(holds(second, right, undefined, "b"), answer);
      assert.deepEqual(
        asked,
        [`${first} for a`, `${second} for b`].slice(0, proofs),
      );
    });
  }
  ledger.throwIfFailed("shared input proof pairs failed");
}

/**
 * Three projects name one library. Two expect its current state and one an
 * older one, so a start reads it once for each of the two states.
 */
function assertOneStartReadsASharedInputOnce(): void {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-unplugin-shared-input-"),
  );
  const tool = path.join(root, "tool");
  const library = path.join(root, "lib.d.ts");
  const current = "declare const current: 1;\n";
  fs.writeFileSync(library, "declare const older: 1;\n");
  const older = hostInputStateHash(library)!;
  fs.writeFileSync(library, current);
  const records = [hostInputStateHash(library)!, older, undefined].map(
    (expected, index) => {
      const project = path.join(root, `project-${index}`);
      const tsconfig = path.join(project, "tsconfig.json");
      const own = path.join(project, "own.d.ts");
      TestProject.writeFiles(project, {
        "own.d.ts": "",
        "tsconfig.json": "{}",
      });
      const file = projectRecordFile(tool, tsconfig);
      const evidence = (input: string, hash = hostInputStateHash(input)!) => ({
        identity: input,
        missing: false,
        state: { codec: "host" as const, hash },
      });
      writeProjectRecordFile(file, {
        compilerArguments: captureCompilerArguments(
          resolveCompilerEnvironment(),
        ),
        inputs: {
          [library]: evidence(library, expected),
          [own]: evidence(own),
        },
        membership: null,
        root: project,
        signal: 0,
        tsconfig,
      });
      return file;
    },
  );
  let reads: string[] = [];
  const start = () => {
    reads = [];
    refreshProjectRecordFiles(tool, undefined, {
      ...DEFAULT_FILESYSTEM_OPERATIONS,
      readFile: (input) => {
        reads.push(input);
        return DEFAULT_FILESYSTEM_OPERATIONS.readFile(input);
      },
    });
    return {
      library: reads.filter((input) => input === library).length,
      own: reads.filter((input) => path.basename(input) === "own.d.ts").length,
      signals: records.map((file) => readProjectRecordFile(file)?.signal),
    };
  };
  assert.deepEqual(start(), { library: 2, own: 2, signals: [0, 1, 0] });
  // The next start asks again, and every record hears the edit.
  fs.writeFileSync(library, "declare const edited: 1;\n");
  assert.deepEqual(start(), { library: 2, own: 0, signals: [1, 2, 1] });
  fs.writeFileSync(library, current);
  assert.deepEqual(start(), { library: 2, own: 2, signals: [1, 3, 1] });
}
