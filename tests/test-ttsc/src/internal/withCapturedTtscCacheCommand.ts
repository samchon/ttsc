import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SidecarEnvironment } from "../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { runTtsc } from "../../../../packages/ttsc/src/launcher/internal/runTtsc";
import { legacyGlobalCacheTargets } from "../../../../packages/ttsc/src/plugin/internal/source/legacyGlobalCacheTargets";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Run one synchronous command of the source dispatcher with cache inputs of the
 * fixture, and return its status and reports.
 *
 * @param inputs Variables to give beside the fixture's own, `undefined` for
 *   none; what runs the command, for a command that starts others; and the
 *   physical temporary directory of the account, an empty one by default. It
 *   lies outside the project, as the state of a user does.
 */
export function withCapturedTtscCacheCommand(
  root: string,
  argv: readonly string[],
  inputs: {
    environment?: Record<string, string | undefined>;
    run?: (command: () => number) => number;
    temporary?: string;
  } = {},
) {
  const home = path.join(root, "clean-process-home");
  fs.mkdirSync(home, { recursive: true });
  const temporary =
    inputs.temporary ??
    TestProject.physicalPath(TestProject.tmpdir("ttsc-clean-temporary-"));
  const environment = SidecarEnvironment.merge(process.env, {
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: path.join(home, "AppData", "Local"),
    XDG_CACHE_HOME: path.join(home, "xdg"),
    TTSC_CACHE_DIR: "",
    TTSC_GO_CACHE_DIR: "",
    GOCACHE: "",
    ...inputs.environment,
  });
  const directories = { homedir: () => home, tmpdir: () => temporary };
  // No cleanup call can reach a migration root outside this owned fixture.
  for (const target of legacyGlobalCacheTargets(environment, directories))
    assert.ok(
      [root, temporary].some((owned) => target.startsWith(owned + path.sep)),
      target,
    );
  let stdout = "";
  let stderr = "";
  const status = (inputs.run ?? ((command) => command()))(() =>
    runTtsc(argv, {
      directories,
      environment,
      stderr: { write: (text) => (stderr += text) },
      stdout: { write: (text) => (stdout += text) },
    }),
  );
  return { status, stderr, stdout };
}
