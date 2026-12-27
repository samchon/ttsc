import assert from "node:assert/strict";
import path from "node:path";

import { runSingleFileEmit } from "../../../../../packages/ttsc/src/compiler/internal/runSingleFileEmit";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";

/**
 * Verifies one selected project cannot certify a failed list of another.
 * A new selection can add a root after every member of the old one (#3540).
 *
 * 1. Establish the first project's complete list with a successful emit.
 * 2. Switch configs, stop after the old end and require an independent listing.
 * 3. Fail again with the complete list and require just the emit (#2461).
 *
 * @evidence contracts/testing.md#behavioral-verification The direct emitter discovers both projects and publishes its files through the watch callback before throwing.
 * @evidence contracts/testing.md#independent-expectations The configs name the roots in order. The supplied compiler lists its library first. Only its independent answer can restore the missing root.
 * @evidence contracts/testing.md#distinguishing-cases One caller keeps the same memory across two selections and a repeated failure. The watch loop unit covers notification loss and invalidation.
 * @evidence contracts/testing.md#execution-ownership The exported unit owns its temporary project. AuthoredCompiler answers every compiler command in process.
 */
export function test_single_file_emit_scopes_failed_lists_to_one_selection(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": '{"dependencies":{"typescript":"^7"}}',
      "tsconfig.json": '{"files":["a.ts"]}',
      "other.json": '{"files":["a.ts","b.ts"]}',
      "a.ts": "export const a = 1;",
      "b.ts": "export const b = 2;",
    }),
  );
  const compiler = new AuthoredCompiler(root);
  const library = path.join(path.dirname(compiler.binary), "lib.d.ts");
  const a = path.join(root, "a.ts");
  const b = path.join(root, "b.ts");
  const lastProgramFile = {};
  const reports: (readonly string[])[] = [];
  const emit = (tsconfig: string) =>
    compiler.run(() =>
      runSingleFileEmit({
        cwd: root,
        binary: compiler.binary,
        file: a,
        plugins: false,
        tsconfig,
        lastProgramFile,
        onProgramFiles: (files) => reports.push(files),
      }),
    );
  emit("tsconfig.json");
  assert.deepEqual(reports.splice(0), [[library, a]]);
  assert.equal(compiler.taken().length, 1);
  for (const cut of [true, false]) {
    compiler.interfere = () => ({
      status: 1,
      stdout: cut ? `${library}\n${a}\n` : `${library}\n${a}\n${b}\n`,
    });
    assert.throws(() => emit("other.json"), /single-file emit exited 1/);
    assert.deepEqual(
      reports.splice(0),
      [[library, a, b]],
      "single-file emit borrowed the previous selection's last path",
    );
    assert.deepEqual(
      compiler.taken().map(({ args }) => args.includes("--listFilesOnly")),
      cut ? [false, true] : [false],
    );
  }
}
