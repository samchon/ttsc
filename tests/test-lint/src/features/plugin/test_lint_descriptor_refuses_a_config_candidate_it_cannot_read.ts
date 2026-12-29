import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestProject } from "../../../../utils/src/TestProject";
import { TestLintPlugin } from "../internal/TestLintPlugin";

/**
 * Verifies the lint descriptor refuses a config candidate it cannot read.
 *
 * The search for the config climbs past a directory without one. If it climbed
 * past a candidate that the system does not let it read, the project would be
 * checked by the rules of a farther config. The native host refuses the same
 * candidate, in
 * `find_lint_config_file_reports_a_candidate_it_cannot_read_test.go`.
 *
 * 1. Write a config that brings no contributor into the parent folder.
 * 2. Start the search below a folder that is missing, and below a path that is a
 *    file: the parent's config is the last observed input.
 * 3. Start it below a name with a NUL byte, which every system refuses, and name
 *    such a path in `configFile`: both throw with the path of the candidate, in
 *    the text and as the input to watch.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the authored factory. An absent candidate lets the search reach the config of the parent, and an unreadable one throws an error with its path. Before the repair the factory returned a descriptor from the parent's config, or one that called the named file missing.
 * @evidence contracts/testing.md#independent-expectations Node.js and the operating systems define the two outcomes: nothing can stand below a missing folder or a file, while a path with a NUL byte is refused before the file system can tell. The paths are written out by the test.
 * @evidence contracts/testing.md#distinguishing-cases Two absent places contrast with an unreadable one, and the climb contrasts with the explicit file.
 * @evidence contracts/testing.md#execution-ownership This matching source-unit entry runs the factory in its own process over a temporary folder that it removes. Plain JSON needs no evaluator, and no native code is built.
 */
export function test_lint_descriptor_refuses_a_config_candidate_it_cannot_read(): void {
  const root = TestProject.tmpdir("ttsc-lint-unreadable-candidate-");
  try {
    const config = path.join(root, "lint.config.json");
    fs.writeFileSync(config, '{"rules":{}}\n');
    fs.writeFileSync(path.join(root, "file"), "");
    const factory = TestLintPlugin.loadFactory();
    const describe = (directory: string, configFile?: string) =>
      factory({
        ...TestLintPlugin.factoryContext({
          transform: "@ttsc/lint",
          ...(configFile === undefined ? {} : { configFile }),
        }),
        cwd: root,
        pluginConfigDir: directory,
        projectRoot: root,
        tsconfig: path.join(root, "tsconfig.json"),
      });

    for (const name of ["missing", "file"]) {
      assert.ok(
        describe(path.join(root, name)).hostInputs?.includes(config),
        name,
      );
    }

    // The candidate is the only file that a repair can touch here
    // (samchon/ttsc#3903).
    const refused = path.join(root, "re\0fused");
    for (const [candidate, load] of [
      [path.join(refused, "lint.config.json"), () => describe(refused)],
      [`${refused}.json`, () => describe(root, "re\0fused.json")],
    ] as const)
      assert.throws(load, (error: Error & { hostInputs?: string[] }) => {
        assert.ok(
          error.message.includes(`cannot read lint config file ${candidate}: `),
          error.message,
        );
        assert.deepEqual(error.hostInputs, [candidate]);
        return true;
      });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
