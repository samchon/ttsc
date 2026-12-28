import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { unpluginState } from "../../../../../packages/ttsc/src/internal/unpluginState";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { loadNext } from "../internal/adapter-next/loadNext";
import { loadersOf } from "../internal/adapter-next/loadersOf";

/**
 * Verifies the Next.js config loads over a fallback folder that refuses the
 * proof of its records, and hands the refusal to Turbopack.
 *
 * Every Next command loads the config, `next start` too, which compiles
 * nothing. A folder that another account prepared must not end them all.
 *
 * 1. Name a fallback folder below a file and below a link, and load the config
 *    twice.
 * 2. Assert that both loads return, and that the rule's options differ from the
 *    caller's and from each other.
 * 3. Name a folder that does not exist yet, and assert the caller's own options.
 *
 * @evidence contracts/testing.md#behavioral-verification The config wrapper proves real folders, and the options of its returned rule are read.
 * @evidence contracts/testing.md#independent-expectations Neither a file nor a link can own private records. Turbopack keys a module by its rule's options, so only options that change at each start run it again.
 * @evidence contracts/testing.md#distinguishing-cases Two folders that refuse stand beside a missing one, which holds no record and changes nothing.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over temporary folders; no bundler starts, and the session and the notice are left out.
 */
export async function test_a_blocked_fallback_folder_ends_no_next_command(): Promise<void> {
  const options = { project: "tsconfig.json" };
  const ledger = new TestFailureLedger();
  for (const [name, blocks, prepare] of [
    [
      "a file in its place",
      true,
      (state: string) => fs.writeFileSync(state, ""),
    ],
    [
      "a link in its place",
      true,
      (state: string) => {
        const target = `${state}-target`;
        fs.mkdirSync(target);
        fs.symlinkSync(
          target,
          state,
          process.platform === "win32" ? "junction" : "dir",
        );
      },
    ],
    ["a folder that is missing", false, () => {}],
  ] as const) {
    const root = TestProject.physicalPath(
      TestProject.tmpdir("ttsc-next-blocked-"),
    );
    const state = path.join(root, unpluginState.userDirectoryName());
    prepare(state);
    const next = await loadNext({
      cwd: () => root,
      fallbackDirectory: () => path.join(state, "hosts", "a".repeat(32)),
    });
    const load = (): unknown => {
      try {
        const rules = next({}, options).turbopack?.rules ?? {};
        return (loadersOf(rules["*.ts"])[0] as { options: unknown }).options;
      } catch (error) {
        throw new Error("a Next command must load its config", {
          cause: error,
        });
      }
    };
    ledger.row(name, () => {
      const [first, second] = [load(), load()];
      if (!blocks) {
        assert.deepEqual([first, second], [options, options]);
        return;
      }
      assert.notDeepEqual(first, options, "Turbopack is told");
      assert.notDeepEqual(first, second, "and at the next start again");
    });
  }
  ledger.throwIfFailed("a blocked fallback folder");
}
