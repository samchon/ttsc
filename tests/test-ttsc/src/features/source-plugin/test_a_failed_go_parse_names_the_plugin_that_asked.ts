import assert from "node:assert/strict";
import path from "node:path";

import { SourcePluginWorkspace } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePluginWorkspace";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredGoTool } from "../../internal/AuthoredGoTool";
import { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies that a manifest which Go cannot parse is reported for the plugin
 * that asked, because plugins of one load share a reader and the first of them
 * would otherwise be blamed for all.
 *
 * 1. Give one reader to two plugins and let the second one read. Refuse the
 *    launch, end it with a status and answer with no JSON.
 * 2. Select a launcher that is missing or a folder. It is asked to parse and
 *    nothing before, for no answer of it could be kept.
 *
 * @evidence contracts/testing.md#behavioral-verification The production reader asks for the parse through the launch owner, and the error of its caller is read.
 * @evidence contracts/testing.md#independent-expectations The names of the plugins and the number of commands are literals.
 * @evidence contracts/testing.md#distinguishing-cases The plugin that made the reader and the one that reads differ in every row. A file that stands is asked for its environment once and one that does not stand never.
 * @evidence contracts/testing.md#execution-ownership One temporary module; the commands are answered in process and nothing starts.
 */
export function test_a_failed_go_parse_names_the_plugin_that_asked(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "plugin/go.mod": "module example.com/plugin\n",
    }),
  );
  const standing = AuthoredGoTool.install(path.join(root, "sdk"));
  const stdout = "{no JSON";
  const refused = {
    error: Object.assign(new Error("native launch refused"), { code: "EIO" }),
    stdout,
  };
  const ledger = new TestFailureLedger();
  for (const [name, tool, reply, environments] of [
    // 1. A launcher that stands.
    ["a refused launch", standing, refused, 1],
    ["a failed parse", standing, { status: 2, stdout }, 1],
    ["an answer that is no JSON", standing, { stdout }, 1],

    // 2. One that does not.
    ["a missing launcher", path.join(root, "absent-go.exe"), refused, 0],
    ["a folder in its place", root, refused, 0],
  ] as const)
    ledger.row(name, () => {
      const readers = new Map<string, SourcePluginWorkspace.GoModReader>();
      const readerOf = (plugin: string): SourcePluginWorkspace.GoModReader =>
        SourcePluginWorkspace.createGoModReader(
          tool,
          plugin,
          { GOENV: "off" },
          readers,
        );
      readerOf("previous-caller");
      const current = readerOf("active-caller");
      const asked: string[] = [];
      assert.throws(
        () =>
          answerCommands(
            ({ args }) => {
              asked.push(args[0]!);
              return args[0] === "env" ? { stdout: "{}" } : reply;
            },
            () => current.read(path.join(root, "plugin")),
          ),
        /reading go.mod for plugin "active-caller"/,
      );
      assert.equal(asked.filter((command) => command === "mod").length, 1);
      assert.equal(asked.length - 1, environments);
    });
  ledger.throwIfFailed("A failed parse was reported or asked for wrongly");
}
