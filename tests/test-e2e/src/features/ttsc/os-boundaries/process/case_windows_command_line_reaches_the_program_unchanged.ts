import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import type * as Processes from "../../../../../../../packages/ttsc/src/system/process/index";
import { E2eProcessTrace } from "../../../../../../utils/src/E2eProcessTrace";
import { TestProject } from "../../../../../../utils/src/TestProject";

const { spawnSync } = E2eProcessTrace;

/**
 * Verifies a program behind `cmd.exe` receives its arguments unchanged (#4029).
 *
 * The unit compares the text of the line. Only the command processor can tell
 * whether a caret holds in front of each character, and a `.cmd` file reads its
 * arguments a second time when it hands them to Node, as the shims of npm do.
 *
 * 1. Write a `.cmd` file in a folder whose name holds every special character
 *    that Windows allows.
 * 2. Start it through the line of the installed compiler.
 * 3. Compare what Node received with what was passed.
 *
 * @param installedTtsc Launcher of the installed compiler, which names its
 *   package.
 * @evidence contracts/testing.md#behavioral-verification The function that both benchmarks call makes the line, the system's command processor reads it, and a Node child records its arguments.
 * @evidence contracts/testing.md#independent-expectations The arguments are literals, and the record is written by the child from its own argument vector.
 * @evidence contracts/testing.md#distinguishing-cases The variable of the folder and of an argument exists, so an expansion shows as another text. A lost caret ends the name of the program at a space, a comma, an equals sign or an ampersand, and the start fails.
 * @evidence contracts/testing.md#execution-ownership The Windows cell alone calls the case, and it needs the installed compiler. No other system has a command processor to start.
 * @evidence contracts/e2e.md#necessary-boundary The rules of cmd.exe for a caret in a program name stand in no document that a unit could quote. Only its own reading decides.
 * @evidence contracts/e2e.md#shared-execution One command processor and one Node child carry all characters at once. The case uses the installed compiler of the cell and builds nothing.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The case owns its folder and gives the variables to the child alone. A synchronous return does not prove the end of a descendant, so the folder is kept.
 * @evidence contracts/e2e.md#preserved-coverage The two cases of the editor cover the lines that pass each argument in a variable. This one covers the line with carets.
 */
export const case_windows_command_line_reaches_the_program_unchanged = (
  installedTtsc: string,
): void => {
  // No other system has a command processor to start.
  if (process.platform !== "win32") return;
  const { WindowsCommandLine } = createRequire(installedTtsc)(
    "ttsc/internal/process",
  ) as typeof Processes;
  const root = TestProject.tmpdir("ttsc-command-line-");
  TestProject.retainTemporaryDirectory(
    root,
    "a command processor does not acknowledge the end of its descendants",
  );
  const folder = path.join(root, "a b=c&d,e %TTSC_LINE% !TTSC_LINE! ^ (f)");
  const program = path.join(folder, "tool.cmd");
  const recorder = path.join(root, "record.cjs");
  const record = path.join(root, "record.json");
  fs.mkdirSync(folder);
  fs.writeFileSync(
    recorder,
    'require("node:fs").writeFileSync(process.env.TTSC_LINE_RECORD, JSON.stringify(process.argv.slice(2)));\n',
  );
  fs.writeFileSync(
    program,
    '@echo off\r\n"%TTSC_LINE_NODE%" "%TTSC_LINE_RECORDER%" %*\r\n',
  );
  const args: string[] = [
    "init",
    "a b",
    "%TTSC_LINE%",
    "!TTSC_LINE!",
    'x&"y"',
    "C:\\a\\",
    "",
    "a=b,c;d",
    "^",
  ];
  const result = spawnSync(
    process.env.ComSpec ?? "cmd.exe",
    WindowsCommandLine.shell(program, args),
    {
      encoding: "utf8",
      env: {
        ...process.env,
        TTSC_LINE: "EXPANDED",
        TTSC_LINE_NODE: process.execPath,
        TTSC_LINE_RECORD: record,
        TTSC_LINE_RECORDER: recorder,
      },
      windowsHide: true,
      windowsVerbatimArguments: true,
    },
  );
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(record, "utf8")), args);
};
