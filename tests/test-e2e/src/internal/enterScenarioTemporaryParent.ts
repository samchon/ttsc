import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { TestProject } from "../../../utils/src/TestProject";

/**
 * Point the temporary directory at a private parent outside the checkout for
 * standalone scenarios.
 *
 * The scenarios were written for a standalone project in the system temporary
 * directory. The suite's own temporary parent lies inside the checkout, where
 * the repository's `pnpm-workspace.yaml` becomes every fixture's workspace: the
 * default ttsc cache then resolves to the repository's own `node_modules`, and
 * `pnpm install` in a fixture installs the repository instead. So while they
 * run, `TEMP`, `TMP` and `TMPDIR` name a private directory under the parent the
 * run inherited, resolved to its physical path, which must lie outside the
 * checkout.
 *
 * 1. Resolve the inherited parent physically and refuse one inside the checkout.
 * 2. Name a private directory below it through the three variables.
 * 3. Return a function that restores the previous variables.
 *
 * The caller restores in its own `finally` instead of passing a callback, so a
 * registration loop stays in the caller's body, where the legacy ownership
 * index reads it.
 *
 * @evidence contracts/common.md#clear-and-simple-design The legacy fallback and the retained boundary scenarios share this one allocation instead of two copies of the same environment rules.
 * @evidence contracts/portability.md#os-neutral-implementation The physical parent resolves macOS's /var link, and path.relative decides containment even across Windows volumes. All three platform variables name the same directory.
 * @evidence contracts/performance.md#efficient-algorithms One realpath, one directory allocation and three variable writes per call, independent of the scenario count.
 */
export function enterScenarioTemporaryParent(): () => void {
  // Physical, as the suite's own parent is: macOS names its temporary directory
  // through /var, a link to /private/var, and the scenarios compare the paths
  // they allocate with the physical ones processes report.
  const inherited = fs.realpathSync.native(
    process.env.E2E_INHERITED_TMPDIR ?? os.tmpdir(),
  );
  const relative = path.relative(TestProject.WORKSPACE_ROOT, inherited);
  if (
    !path.isAbsolute(relative) &&
    relative !== ".." &&
    !relative.startsWith(".." + path.sep)
  )
    throw new Error(
      `The scenarios need a temporary parent outside the checkout: ${inherited}`,
    );
  const parent = TestProject.tmpdir("ttsc-e2e-scenarios-", inherited);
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
