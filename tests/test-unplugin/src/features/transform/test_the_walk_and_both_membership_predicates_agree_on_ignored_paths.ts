import assert from "node:assert/strict";
import path from "node:path";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { isProjectWalkPath } from "../../../../../packages/unplugin/src/core/transform/project/isProjectWalkPath";
import { reportsProgramMembership } from "../../../../../packages/unplugin/src/core/transform/project/reportsProgramMembership";
import { walkProjectInputs } from "../../../../../packages/unplugin/src/core/transform/project/walkProjectInputs";
import { PERMISSIVE_PROJECT_MEMBERSHIP_POLICY } from "../../../../../packages/unplugin/src/core/tsconfig/PERMISSIVE_PROJECT_MEMBERSHIP_POLICY";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the walk, the walk predicate, and the tracker's membership predicate
 * give one answer for every path, under a readable policy and the permissive
 * fallback.
 *
 * The live tracker never consulted the walk's ignored names, so under a policy
 * that admitted everything, creating `node_modules/.vite-temp` or writing
 * `node_modules/.prisma/client/index.d.ts` was a membership event the walk
 * could never see (samchon/ttsc#1385). The three now share one rule: a readable
 * policy decides through TypeScript-Go's root-file selection, which reaches a
 * package or hidden directory only when a spec names it literally, and only a
 * config that cannot be read falls back to the name list.
 *
 * 1. Plant sources in ordinary, package, hidden, and literally included
 *    directories.
 * 2. Walk the project, and ask the walk predicate (`isProjectWalkPath`) and the
 *    membership predicate the trackers use (`reportsProgramMembership`) about
 *    every planted file, under a policy with a literal `files` entry and under
 *    the permissive fallback.
 * 3. Assert all three agree with an authored expected list per policy.
 *
 * @evidence contracts/testing.md#behavioral-verification The walk and both predicates select from one planted project under two policies.
 * @evidence contracts/testing.md#independent-expectations Two literal lists define the admitted files apart from all three operations, so three equal errors still fail.
 * @evidence contracts/testing.md#distinguishing-cases Every source, package, hidden and tool file is asked under both policies, and the walk may hold no other source.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. It opens no watch and starts no compiler.
 */
export async function test_the_walk_and_both_membership_predicates_agree_on_ignored_paths(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-unplugin-membership-agree-");
  const planted = [
    "src/main.ts",
    "src/feature/view.ts",
    "node_modules/.vite-temp/vite.config.ts",
    "node_modules/.prisma/client/index.d.ts",
    "node_modules/pinned/index.ts",
    ".cache/output.ts",
    ".git/hooks/hook.ts",
    ".ttsc/plugin.ts",
  ];
  TestProject.writeFiles(root, {
    ...Object.fromEntries(
      planted.map((file) => [file, "export const value = 1;\n"]),
    ),
    "tsconfig.json": JSON.stringify({
      compilerOptions: {},
      files: ["node_modules/pinned/index.ts"],
      include: ["src"],
    }),
  });
  const ledger = new TestFailureLedger();
  for (const [name, policy, expected] of [
    [
      "readable policy",
      readProjectMembershipPolicy(path.join(root, "tsconfig.json")),
      ["src/main.ts", "src/feature/view.ts", "node_modules/pinned/index.ts"],
    ],
    // Without a readable config only the name list bounds the walk, so a
    // hidden directory it does not name is still walked.
    [
      "permissive fallback",
      PERMISSIVE_PROJECT_MEMBERSHIP_POLICY,
      ["src/main.ts", "src/feature/view.ts", ".cache/output.ts"],
    ],
  ] as const) {
    const admitted = planted.filter((file) =>
      (expected as readonly string[]).includes(file),
    );
    ledger.row(`${name}: the walk`, () =>
      assert.deepEqual(
        walkProjectInputs(root, DEFAULT_FILESYSTEM_OPERATIONS, policy)
          .files.map((file) => path.relative(root, file).replace(/\\/g, "/"))
          .filter((file) => file.endsWith(".ts"))
          .sort(),
        [...expected].sort(),
      ),
    );
    ledger.row(`${name}: the walk predicate`, () =>
      assert.deepEqual(
        planted.filter((file) =>
          isProjectWalkPath(
            root,
            path.join(root, file),
            undefined,
            DEFAULT_FILESYSTEM_OPERATIONS,
            policy,
          ),
        ),
        admitted,
      ),
    );
    ledger.row(`${name}: the predicate of the trackers`, () =>
      assert.deepEqual(
        planted.filter((file) =>
          reportsProgramMembership(
            root,
            path.join(root, file),
            path.basename(file),
            policy,
            DEFAULT_FILESYSTEM_OPERATIONS,
          ),
        ),
        admitted,
      ),
    );
  }
  ledger.throwIfFailed("the admission of ignored paths");
}
