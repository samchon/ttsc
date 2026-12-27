import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { buildSingleRootProject } from "../../../../../packages/ttsc/src/launcher/internal/buildSingleRootProject";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies a response-file root survives a private single-root config. The
 * compiler shows paths relative to that config, outside the source tree.
 *
 * 1. Select scripts as the root from an argument in the project directory.
 * 2. Answer each option query relative to the actual private config.
 * 3. Check the returned root, script ownership and number of emits.
 *
 * @evidence contracts/testing.md#behavioral-verification The single-root builder writes its overlay, asks for the layout, runs the emit and returns the coordinates used by the launcher.
 * @evidence contracts/testing.md#independent-expectations The response names scripts. The supplied compiler reports its path from the config and one write directly below outDir.
 * @evidence contracts/testing.md#distinguishing-cases A different config and argument directory separates the two path bases. The snapshot unit covers incremental writes.
 * @evidence contracts/testing.md#execution-ownership The single-root unit answers compiler requests in process and owns one temporary project.
 */
export function test_single_root_uses_the_shown_config_directory(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": "{}",
      "tsconfig.json": '{"include":["src"]}',
      "flags.rsp": "--rootDir scripts",
      "scripts/tool.ts": "export const tool = 1;",
    }),
  );
  const { binary } = new AuthoredCompiler(root);
  const scripts = path.join(root, "scripts");
  const source = path.join(scripts, "tool.ts");
  const emitDir = path.join(root, "run", "emit");
  const output = path.join(emitDir, "tool.js");
  let emits = 0;
  const built = answerCommands(
    (command) => {
      assert.equal(command.binary, binary);
      assert.equal(command.cwd, root);
      assert.ok(command.args.includes("@flags.rsp"));
      if (command.args.at(-1) === "--showConfig") {
        const config = command.args[command.args.lastIndexOf("-p") + 1]!;
        const base = path.dirname(config);
        assert.notEqual(base, root);
        return {
          stdout: JSON.stringify({
            compilerOptions: {
              rootDir: path.relative(base, scripts),
              outDir: path.relative(base, emitDir),
            },
          }),
        };
      }
      emits++;
      fs.writeFileSync(output, "export const tool = 1;");
      return { stdout: `TSFILE: ${output}\n${source}\n` };
    },
    () =>
      buildSingleRootProject({
        source,
        tsconfig: path.join(root, "tsconfig.json"),
        projectRoot: root,
        key: "tool",
        checked: true,
        role: "entry",
        emitDir,
        options: { binary, passthrough: ["@flags.rsp"] },
      }),
  );
  assert.equal(emits, 1);
  assert.deepEqual({ ...built.emittedSources }, { [output]: [source] });
  assert.equal(built.rootDir, scripts, "shown root resolved from project cwd");
}
