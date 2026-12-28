import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { TtscProjectRecord } from "../../../../../packages/unplugin/src/core/bridge/TtscProjectRecord";
import { membershipRecordDigest } from "../../../../../packages/unplugin/src/core/bridge/membershipRecordDigest";
import { projectRecordMoved } from "../../../../../packages/unplugin/src/core/bridge/projectRecordMoved";
import { projectRecordWatchInputs } from "../../../../../packages/unplugin/src/core/bridge/projectRecordWatchInputs";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { hostInputStateHash } from "../../../../../packages/unplugin/src/core/transform/inputs/hostInputStateHash";
import { walkProjectInputs } from "../../../../../packages/unplugin/src/core/transform/project/walkProjectInputs";
import { captureCompilerArguments } from "../../../../../packages/unplugin/src/core/transform/tsconfig/captureCompilerArguments";
import { resolveCompilerEnvironment } from "../../../../../packages/unplugin/src/core/transform/tsconfig/resolveCompilerEnvironment";
import { RECOVERY_TREE_DIGEST } from "../../../../../packages/unplugin/src/core/transform/watch/RECOVERY_TREE_DIGEST";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a record that no longer matches the disk names the path that refuted
 * it, and that a record nobody can check counts as moved.
 *
 * A build start restores modules from this answer. An input without a state, a
 * project that cannot be walked or an invocation that cannot be rebuilt proves
 * nothing, and none of them may pass for an unchanged project.
 *
 * 1. Record a project with one input and its membership, and require that it
 *    stands.
 * 2. Change one member of the record or one answer of the disk, and compare the
 *    name that comes back.
 * 3. Read the watches of a record that kept a source tree for its recovery.
 *
 * @evidence contracts/testing.md#behavioral-verification The proof of a record and its watches run on a real project.
 * @evidence contracts/testing.md#independent-expectations The unit moves one path at a time, and so it knows the only name that can refute the record.
 * @evidence contracts/testing.md#distinguishing-cases The unchanged record stands. A missing config, a changed input, an unproven input, an unanswered case policy, an unreadable folder, a new member and an unusable invocation each refute it.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. Refused operations are supplied through the cache, and no host or compiler runs.
 */
export function test_project_record_names_what_refuted_it(): void {
  const ledger = new TestFailureLedger();
  const setup = () => {
    const root = TestProject.physicalPath(
      TestProject.createProject({
        "tsconfig.json": '{"include":["src"]}',
        "input.json": "{}",
        "src/main.ts": "export {};\n",
      }),
    );
    const tsconfig = path.join(root, "tsconfig.json");
    const input = path.join(root, "input.json");
    const policy = readProjectMembershipPolicy(tsconfig);
    const directories = walkProjectInputs(root, undefined, policy).directories;
    const record: TtscProjectRecord = {
      compilerArguments: captureCompilerArguments(resolveCompilerEnvironment()),
      inputs: {
        [input]: {
          identity: input,
          missing: false,
          state: { codec: "host", hash: hostInputStateHash(input)! },
        },
      },
      membership: {
        digest: membershipRecordDigest(policy, directories),
        directories: directories.map((directory) => directory.path),
        policy,
      },
      root,
      signal: 0,
      tsconfig,
    };
    return { input, record, root, tsconfig };
  };
  type Setup = ReturnType<typeof setup>;
  const rows: [
    string,
    (state: Setup) => string | undefined,
    (state: Setup) => string | undefined,
  ][] = [
    ["nothing", ({ record }) => projectRecordMoved(record), () => undefined],
    [
      "a missing config",
      ({ record, tsconfig }) => {
        fs.rmSync(tsconfig);
        return projectRecordMoved(record);
      },
      ({ tsconfig }) => tsconfig,
    ],
    [
      "a changed input",
      ({ input, record }) => {
        fs.writeFileSync(input, '{"changed":true}');
        return projectRecordMoved(record);
      },
      ({ input }) => input,
    ],
    [
      "an input without a state",
      ({ input, record }) =>
        projectRecordMoved({
          ...record,
          inputs: { [input]: { identity: input, missing: false } },
        }),
      ({ input }) => input,
    ],
    [
      "a case policy without an answer",
      ({ input, record, root }) =>
        projectRecordMoved(
          {
            ...record,
            inputs: {
              [input]: {
                identity: input,
                missing: false,
                state: {
                  codec: "graph",
                  hash: "digest",
                  realpath: path.join(root, "another.json"),
                },
              },
            },
          },
          transformFilesystem(
            createTtscTransformCache({
              caseSensitive: () => {
                throw Object.assign(new Error("deadline"), {
                  code: "ETIMEDOUT",
                });
              },
            }),
          ),
        ),
      ({ input }) => input,
    ],
    [
      "a folder that cannot be read",
      ({ record, root }) =>
        projectRecordMoved(
          record,
          transformFilesystem(
            createTtscTransformCache({
              readdir: (directory) => {
                if (directory === path.join(root, "src"))
                  throw new Error("authored refusal");
                return fs.readdirSync(directory, { withFileTypes: true });
              },
            }),
          ),
        ),
      ({ root }) => root,
    ],
    [
      "a new member",
      ({ record, root }) => {
        fs.writeFileSync(path.join(root, "src", "later.ts"), "export {};\n");
        return projectRecordMoved(record);
      },
      ({ root }) => root,
    ],
    [
      "an invocation that cannot be rebuilt",
      ({ record }) =>
        projectRecordMoved({
          ...record,
          compilerArguments: {
            ...record.compilerArguments!,
            runExternalCode: "yes" as unknown as boolean,
          },
        }),
      ({ root }) => root,
    ],
  ];
  for (const [title, act, expected] of rows)
    ledger.row(title, () => {
      const state = setup();
      assert.equal(act(state), expected(state));
    });

  ledger.row("the watches of a recovery", () => {
    const { input, record, root } = setup();
    const file = path.join(root, "plugin");
    const digest = "0".repeat(64);
    const watches = projectRecordWatchInputs({
      ...record,
      recoveryTree: { file, digest },
    });
    assert.deepEqual(
      watches.map((watch) => watch.file),
      [input, root, file],
    );
    assert.equal(RECOVERY_TREE_DIGEST.get(watches[2]!), digest);
    assert.equal(RECOVERY_TREE_DIGEST.has(watches[0]!), false);
  });
  ledger.throwIfFailed("a record was judged by the wrong path");
}
