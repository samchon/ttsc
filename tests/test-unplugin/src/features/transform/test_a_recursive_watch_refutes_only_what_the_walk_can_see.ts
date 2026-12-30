import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { createHostPathIdentityContext } from "../../../../../packages/unplugin/src/core/transform/filesystem/createHostPathIdentityContext";
import { projectWalkStable } from "../../../../../packages/unplugin/src/core/transform/generation/projectWalkStable";
import { collectProjectInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/project/collectProjectInputSnapshot";
import { createProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/createProjectMutationTracker";
import { PERMISSIVE_PROJECT_MEMBERSHIP_POLICY } from "../../../../../packages/unplugin/src/core/tsconfig/PERMISSIVE_PROJECT_MEMBERSHIP_POLICY";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a recursive watch ignores writes the walk provably never sees, and
 * keeps every other notice as a reason to look again.
 *
 * A recursive backend hears each file a bundler writes below `node_modules`.
 * Counting those costs a compile, and ignoring one too many loses an edit.
 *
 * 1. Write each excluded file and restore it, and assert the walk still stands.
 * 2. Do the same with a source, and name it through a link in an excluded folder.
 * 3. Name a file without a parent, more files than a tracker lists, and nothing.
 * 4. Assert the walk no longer stands.
 *
 * @evidence contracts/testing.md#behavioral-verification The project tracker and projectWalkStable run over a real project, and the recursive watch is played by the test.
 * @evidence contracts/testing.md#independent-expectations Two literal lists name the files each policy walks. A file that was written and restored has equal bytes, so only the notice can tell.
 * @evidence contracts/testing.md#distinguishing-cases A readable against an unreadable config, an excluded against a walked file, and a link, a missing parent, an overflow and an unnamed notice.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project for each policy. No native watcher and no compiler runs.
 */
export async function test_a_recursive_watch_refutes_only_what_the_walk_can_see(): Promise<void> {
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
  const ledger = new TestFailureLedger();
  for (const [name, readable, walked] of [
    [
      "a readable config",
      true,
      ["src/main.ts", "src/feature/view.ts", "node_modules/pinned/index.ts"],
    ],
    [
      "no readable config",
      false,
      ["src/main.ts", "src/feature/view.ts", ".cache/output.ts"],
    ],
  ] as [string, boolean, string[]][])
    await ledger.rowAsync(name, async () => {
      const root = TestProject.tmpdir("ttsc-recursive-notices-");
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
      const link = path.join(root, "node_modules", "event-alias");
      fs.symlinkSync(
        path.join(root, "src"),
        link,
        process.platform === "win32" ? "junction" : "dir",
      );
      const policy = readable
        ? readProjectMembershipPolicy(path.join(root, "tsconfig.json"))
        : PERMISSIVE_PROJECT_MEMBERSHIP_POLICY;
      const collect = () =>
        collectProjectInputSnapshot(
          root,
          createHostPathIdentityContext(),
          DEFAULT_FILESYSTEM_OPERATIONS,
          undefined,
          { policy },
        );
      const before = collect();
      let emit: (type: string, file: string | null) => void = assert.fail;
      let closed = 0;
      const tracker = await createProjectMutationTracker(
        before.projectDirectories,
        new Set(walked.map((file) => path.join(root, file))),
        {
          ...DEFAULT_FILESYSTEM_OPERATIONS,
          watch: (directory, listener) => {
            assert.equal(directory, root);
            emit = listener;
            return { close: () => void ++closed };
          },
        },
        policy,
      );
      /** Write a file, tell the tracker, and restore the bytes. */
      const touch = (file: string): void => {
        const bytes = fs.readFileSync(path.join(root, file));
        fs.writeFileSync(path.join(root, file), "export const value = 2;\n");
        emit("change", file);
        fs.writeFileSync(path.join(root, file), bytes);
      };
      try {
        assert.equal(tracker.failed, false);
        assert.equal(tracker.contentAuthoritative, false);
        for (const file of planted.filter((each) => !walked.includes(each)))
          touch(file);
        assert.deepEqual([...tracker.changes], [], "excluded files");
        assert.equal(tracker.unverified, undefined, "they cost no proof");
        const after = collect();
        const stable = (): boolean =>
          projectWalkStable({
            before,
            snapshot: after,
            configStable: true,
            declared: undefined,
            projectRoot: root,
            tracker,
          });
        assert.equal(stable(), true);

        touch("src/main.ts");
        assert.equal(
          tracker.changes.has(path.join(root, "src/main.ts")),
          true,
          "a source written and restored",
        );
        const alias = path.join(link, "main.ts");
        emit("change", path.relative(root, alias));
        assert.equal(tracker.changes.has(alias), true, "a source by a link");
        assert.equal(tracker.unverified, true, "a link hides membership");
        const absent = path.join(root, "unobserved", "missing", "input.ts");
        emit("change", path.relative(root, absent));
        assert.equal(tracker.changes.has(absent), true, "no parent to judge");
        for (let index = 0; index < 12; index += 1)
          emit("change", path.join("unobserved", `unknown-${index}.ts`));
        assert.equal(tracker.changesOmitted, true, "more than it lists");
        emit("rename", null);
        assert.equal(
          tracker.membershipChanged,
          true,
          "a notice without a name",
        );
        assert.equal(stable(), false);
      } finally {
        tracker.close();
      }
      assert.equal(closed, 1);
    });
  ledger.throwIfFailed("the notices of a recursive watch");
}
