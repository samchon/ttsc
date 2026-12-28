import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SingleRootTypeSearch } from "../../../../../packages/ttsc/src/launcher/internal/SingleRootTypeSearch";
import { buildSingleRootProject } from "../../../../../packages/ttsc/src/launcher/internal/buildSingleRootProject";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";

/**
 * Verifies a parent that refuses the private directory of a config for
 * permission passes on to the next one, and that the user is told of the first
 * refusal.
 *
 * A run's folder can be closed while the project is not. Any other failure, a
 * full disk for one, would meet every parent, and the last of them would hide
 * where it began.
 *
 * 1. Refuse one parent, every parent, and one for another reason.
 * 2. Close the folder of the outputs, and read the message of the build.
 *
 * @evidence contracts/testing.md#behavioral-verification The production search asks its parents through the caller's own allocation, and a real build writes the message.
 * @evidence contracts/testing.md#independent-expectations The case throws each failure, so identity shows which one was told. The message is written out.
 * @evidence contracts/testing.md#distinguishing-cases EACCES and EPERM pass on, and ENOSPC ends the search. A file mode does not refuse Windows or the superuser, so the closed folder is judged elsewhere only.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary project. The build stops before its compiler, so no command starts.
 */
export function test_a_refused_config_place_passes_on_to_the_next_parent(): void {
  const ledger = new TestFailureLedger();
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-place-"));
  const compiler = new AuthoredCompiler(root);
  TestProject.writeFiles(root, {
    "package.json": '{"name":"app"}',
    "tsconfig.json": '{"include":["src"]}',
    "scripts/tool.ts": "export const tool = 1;\n",
  });
  const run = path.join(root, "run");
  fs.mkdirSync(run);

  // 1.
  const failure = (code: string) => Object.assign(new Error(code), { code });
  const place = (answer: (turn: number) => string) => {
    const asked: string[] = [];
    try {
      return {
        asked,
        found: SingleRootTypeSearch.allocate(
          run,
          root,
          root,
          undefined,
          (_, directory) => {
            asked.push(directory);
            return answer(asked.length);
          },
        ),
      };
    } catch (thrown) {
      return { asked, thrown };
    }
  };
  const denied = [failure("EACCES"), failure("EPERM")];
  ledger.row("one refused parent", () => {
    const { found, asked } = place((turn) => {
      if (turn === 1) throw denied[0]!;
      return "elsewhere";
    });
    assert.equal(found, "elsewhere");
    assert.equal(asked.length, 2);
    assert.equal(asked[0], run);
  });
  ledger.row("every parent refused", () => {
    const { thrown, asked } = place((turn) => {
      throw denied[Math.min(turn, 2) - 1]!;
    });
    assert.equal(thrown, denied[0]);
    assert.ok(asked.length > 1);
  });
  ledger.row("another failure", () => {
    const full = failure("ENOSPC");
    const { thrown, asked } = place(() => {
      throw full;
    });
    assert.equal(thrown, full);
    assert.equal(asked.length, 1);
  });

  // 2.
  if (process.platform !== "win32" && process.getuid!() !== 0)
    ledger.row("a closed folder", () => {
      const closed = path.join(root, "closed");
      const source = path.join(root, "scripts", "tool.ts");
      const tsconfig = path.join(root, "tsconfig.json");
      fs.mkdirSync(closed, { mode: 0o500 });
      assert.throws(
        () =>
          compiler.run(() =>
            buildSingleRootProject({
              source,
              tsconfig,
              projectRoot: root,
              key: "1",
              emitDir: path.join(closed, "emit"),
              checked: false,
              role: "entry",
            }),
          ),
        (thrown: Error) =>
          thrown.message.startsWith(
            `ttsx: cannot compile ${source} with the options of ${tsconfig}: ${closed} is not writable (EACCES).\n`,
          ),
      );
    });
  ledger.throwIfFailed("places of a private config");
}
