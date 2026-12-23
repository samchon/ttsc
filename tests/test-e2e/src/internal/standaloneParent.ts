import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { TestProject } from "../../../utils/src/TestProject";

/**
 * Return the physical temporary directory the run inherited, which must lie
 * outside the checkout.
 *
 * The suite's own temporary parent lies inside the checkout, where the
 * repository's `pnpm-workspace.yaml` becomes every fixture's workspace. The
 * default ttsc cache then resolves to the repository's own `node_modules`,
 * which an earlier run may have filled, and `pnpm install` in a fixture
 * installs the repository instead. A project below the returned directory is a
 * workspace of its own.
 *
 * @evidence contracts/common.md#principled-implementation The inherited directory is the one the suite saved before it bound its own, and its physical path decides whether it lies in the checkout.
 * @evidence contracts/common.md#clear-and-simple-design Projects, scenario parents and the session store take the place from this one rule.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An inherited directory inside the checkout is refused, because no path below it could be standalone.
 * @evidence contracts/common.md#meaningful-documentation States what a project inside the checkout takes from the repository.
 * @evidence contracts/portability.md#os-neutral-implementation The physical path resolves macOS's /var link, and path.relative decides containment even across Windows volumes.
 * @evidence contracts/performance.md#efficient-algorithms One realpath and one path comparison.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The environment is read on every call and nothing is kept.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources It creates and opens nothing.
 */
export function standaloneParent(): string {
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
  return inherited;
}
