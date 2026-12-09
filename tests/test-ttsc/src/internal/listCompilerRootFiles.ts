import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";

import { TestProject } from "../../../utils/src/TestProject";

/**
 * The files the workspace's pinned TypeScript-Go selects for a project, as
 * paths relative to `root` with `/` separators.
 *
 * The project is listed with `--listFilesOnly` and without the default library,
 * so the listing holds the root files the config's `files` and `include`
 * select, and what they import. A fixture whose files import nothing therefore
 * gets exactly the compiler's own root-file selection. `args` are forwarded
 * after the config, as a build's command-line options are.
 */
export function listCompilerRootFiles(
  root: string,
  config: string,
  args: readonly string[] = [],
): string[] {
  const listed = spawnSync(
    TestProject.TSGO_BINARY,
    ["-p", config, ...args, "--listFilesOnly", "true", "--noLib", "true"],
    { cwd: root, encoding: "utf8", windowsHide: true },
  );
  assert.equal(listed.error, undefined);
  return String(listed.stdout)
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const relative = path.relative(root, path.resolve(line.trim()));
      assert.ok(
        relative !== "" &&
          !path.isAbsolute(relative) &&
          !relative.startsWith(".."),
        `the compiler listed a file outside the fixture: ${line}\n${listed.stderr}`,
      );
      return relative.split(path.sep).join("/");
    })
    .sort();
}
