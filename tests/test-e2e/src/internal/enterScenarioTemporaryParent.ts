import { TestProject } from "../../../utils/src/TestProject";
import { standaloneParent } from "./standaloneParent";

/**
 * Point the temporary directory at a private parent outside the checkout for
 * standalone scenarios.
 *
 * The scenarios were written for a standalone project in the system temporary
 * directory. While they run, `TEMP`, `TMP` and `TMPDIR` name a private
 * directory under the standalone parent, so every directory they allocate is
 * outside the checkout too.
 *
 * 1. Allocate a private directory below the standalone parent.
 * 2. Name it through the three variables.
 * 3. Return a function that restores the previous variables.
 *
 * @evidence contracts/common.md#clear-and-simple-design Standalone boundary scenarios share this one allocation instead of duplicating the same temporary-parent environment rules per scenario.
 * @evidence contracts/portability.md#os-neutral-implementation The standalone parent is physical on every platform. All three platform variables name the same directory.
 * @evidence contracts/performance.md#efficient-algorithms One directory allocation and three variable writes per call, independent of the scenario count.
 */
export function enterScenarioTemporaryParent(): () => void {
  const parent = TestProject.tmpdir("ttsc-e2e-scenarios-", standaloneParent());
  const names = ["TEMP", "TMP", "TMPDIR"] as const;
  const previous = names.map((name) => process.env[name]);
  for (const name of names) process.env[name] = parent;
  return () =>
    names.forEach((name, index) => {
      const value = previous[index];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
}
