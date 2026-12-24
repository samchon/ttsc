import assert from "node:assert/strict";
import path from "node:path";

import { resolveCompileHost } from "../../../../../packages/ttsc/src/compiler/internal/resolveCompileHost";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies where a watch finds the program that stands for the installed
 * compiler (samchon/ttsc#2902).
 *
 * The helper does not hold the compiler. A program of another installation could
 * hold another compiler, and a path that does not exist would fail to start in
 * every cycle instead of letting the compiler run.
 *
 * 1. Select a helper by an override or by the installed package: the program beside
 *    it answers, by the file name its platform runs.
 * 2. Leave the program out: there is none, whatever helper is selected.
 * 3. Leave the helper out: there is none, and no place is guessed.
 *
 * @evidence contracts/testing.md#behavioral-verification The real resolver runs; the places it asks for and its answer are observed.
 * @evidence contracts/testing.md#independent-expectations The file names are written out from the published layout.
 * @evidence contracts/testing.md#distinguishing-cases An override and an installed helper, each with and without the program beside it, and no helper, on all three platforms.
 * @evidence contracts/testing.md#execution-ownership Installed packages and files are supplied, so the unit depends on no installation and starts nothing.
 */
export function test_compile_host_is_found_beside_the_helper(): void {
  const ledger = new TestFailureLedger();
  for (const [platform, name] of [
    ["win32", "ttsc-compile.exe"],
    ["linux", "ttsc-compile"],
    ["darwin", "ttsc-compile"],
  ] as const)
    ledger.row(platform, () => {
      const [custom, installed] = [path.resolve("own"), path.resolve("bin")];
      const find = (
        env: NodeJS.ProcessEnv,
        packaged: boolean,
        exists: (file: string) => boolean,
      ) =>
        resolveCompileHost({
          env,
          exists,
          installed: () => {
            if (!packaged) throw new Error("Cannot find module");
            return path.join(installed, "helper");
          },
          platform,
        });
      const override = { TTSC_BINARY: path.join(custom, "helper") };
      for (const [env, directory] of [
        [override, custom],
        [{}, installed],
      ] satisfies [NodeJS.ProcessEnv, string][]) {
        const host = path.join(directory, name);
        assert.equal(
          find(env, true, (file) => file === host),
          host,
        );
        assert.equal(
          find(env, true, () => false),
          undefined,
        );
      }
      assert.equal(
        find({}, false, () => false),
        undefined,
      );
    });
  ledger.throwIfFailed("a platform found the wrong compile host");
}
