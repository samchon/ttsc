import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ensureExecutable } from "../../../../../packages/ttsc/src/compiler/internal/ensureExecutable";
import { spawnNative } from "../../../../../packages/ttsc/src/compiler/internal/spawnNative";
import { TestProject } from "../../../../utils/src/TestProject";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies that a native program without its execute bit gets it before it is
 * started, and that no permission question stops a start.
 *
 * Some installers and archives drop the bit from the compiler or a plugin host.
 * Every build then ends in `EACCES`, which only a real start showed
 * (samchon/ttsc#2350).
 *
 * 1. Ask for each state of the file on each kind of host, and list the changes.
 * 2. Start a program and a script, and look at the file at that moment.
 *
 * @evidence contracts/testing.md#behavioral-verification The production permission step and launcher run; only the file system of the table and the started program are answered.
 * @evidence contracts/testing.md#independent-expectations The modes are written out, and a kept bit of the old mode shows in the new one.
 * @evidence contracts/testing.md#distinguishing-cases A runnable, a plain, a private and a missing file, a refused change, and Windows, which has no such bit.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned directory; no program starts.
 */
export function test_native_programs_are_made_executable_before_they_start(): void {
  const refuse = (code: string): never => {
    throw Object.assign(new Error(code), { code });
  };
  // 1. The mode after the step, or nothing where it stays as it is.
  for (const [platform, mode, changed, denied] of [
    ["linux", 0o755, undefined],
    ["linux", 0o644, 0o755],
    ["darwin", 0o600, 0o755],
    ["linux", 0o664, 0o775],
    ["linux", 0o644, undefined, true],
    ["linux", undefined, undefined],
    ["win32", 0o644, undefined],
  ] as [NodeJS.Platform, number | undefined, number | undefined, true?][]) {
    const name = `${platform} ${mode?.toString(8)}`;
    let result: number | undefined;
    ensureExecutable("tsc", platform, {
      accessSync: (_, asked) => {
        assert.notEqual(platform, "win32", name);
        assert.equal(asked, fs.constants.X_OK, name);
        if (mode === undefined) refuse("ENOENT");
        if ((mode! & 0o100) === 0) refuse("EACCES");
      },
      chmodSync: (file, next) => {
        assert.equal(file, "tsc", name);
        if (denied) refuse("EPERM");
        result = Number(next);
      },
      statSync: (() =>
        mode === undefined
          ? refuse("ENOENT")
          : { mode: 0o100000 | mode }) as unknown as typeof fs.statSync,
    });
    assert.equal(result, changed, name);
  }

  // 2. A script is Node's argument and needs no bit of its own.
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-native-"));
  for (const [name, runnable] of [
    ["host", true],
    ["host.cjs", false],
  ] as const) {
    const file = path.join(root, name);
    fs.writeFileSync(file, "", { mode: 0o644 });
    const bits = (): number => fs.statSync(file).mode & 0o111;
    const before = bits();
    const result = answerCommands(
      ({ args, binary }) => {
        assert.deepEqual(
          [binary, ...args],
          runnable ? [file, "check"] : [process.execPath, file, "check"],
        );
        if (process.platform !== "win32")
          assert.equal(bits(), runnable ? 0o111 : before, name);
        return { status: 3, stdout: "said" };
      },
      () => spawnNative(file, ["check"], { cwd: root }),
    );
    assert.deepEqual([result.status, result.stdout], [3, "said"], name);
  }
}
