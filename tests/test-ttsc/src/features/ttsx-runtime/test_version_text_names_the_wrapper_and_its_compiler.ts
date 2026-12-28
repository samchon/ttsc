import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { getCompilerVersionText } from "../../../../../packages/ttsc/src/launcher/internal/getCompilerVersionText";
import { runTtsc } from "../../../../../packages/ttsc/src/launcher/internal/runTtsc";
import { runTtsx } from "../../../../../packages/ttsc/src/launcher/internal/runTtsx";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { AuthoredLauncherSystem } from "../../internal/AuthoredLauncherSystem";
import type { answerCommands } from "../../internal/answerCommands";

/**
 * Verifies what `ttsc --version` and `ttsx --version` print, and how a failed
 * compiler is reported.
 *
 * A compiler that failed without a word made the command print `failed:
 * undefined` (samchon/ttsc#2402).
 *
 * 1. Ask with the installed compiler and compare the banner with both packages.
 * 2. Ask through both commands, in each spelling of the request.
 * 3. Let another compiler fail in every way a process can, and read the message.
 *
 * @evidence contracts/testing.md#behavioral-verification The production function selects the compiler, asks it and composes the text; only the compiler's answers are authored.
 * @evidence contracts/testing.md#independent-expectations The wrapper's version is read from its manifest, and each message is written out.
 * @evidence contracts/testing.md#distinguishing-cases Text on stderr, a process that did not start, a silent status and a signal are separate failures. Each command puts its own name before the version.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary project. Every command is answered in process, so none starts.
 */
export async function test_version_text_names_the_wrapper_and_its_compiler(): Promise<void> {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-version-"));
  const compiler = new AuthoredCompiler(root);
  fs.writeFileSync(path.join(root, "package.json"), "{}");
  const { version } = JSON.parse(
    fs.readFileSync(
      path.join(TestProject.WORKSPACE_ROOT, "packages/ttsc/package.json"),
      "utf8",
    ),
  ) as { version: string };
  assert.equal(
    compiler.run(() => getCompilerVersionText({ cwd: root })),
    `ttsc ${version} (Version 7.1.0)`,
  );
  // A relative library path of the compiler starts at the named directory.
  assert.deepEqual(
    compiler.taken().map((command) => command.cwd),
    [root],
  );

  // The commands name the compiler of the directory they run in.
  const latest = () => ({ stdout: "Version 9.9.9\n" });
  for (const request of ["--version", "-Version", "version"]) {
    let printed = "";
    const stream = { write: (text: string) => (printed += text) };
    const status = compiler.run(
      () => runTtsc([request], { stderr: stream, stdout: stream }),
      latest,
    );
    assert.equal(printed, `ttsc ${version} (Version 9.9.9)\n`);
    assert.equal(status, 0);
  }
  const system = new AuthoredLauncherSystem();
  const code = await compiler.run(() => runTtsx(["--version"], system), latest);
  assert.deepEqual(system.printed, {
    stderr: "",
    stdout: `ttsx ${version} (Version 9.9.9)\n`,
  });
  assert.equal(code, 0);
  assert.deepEqual(system.programs, []);

  const other = path.join(root, "other");
  fs.writeFileSync(other, "another compiler\n");
  fs.chmodSync(other, 0o755);
  const failures: [answerCommands.IReply, string][] = [
    [{ status: 3, stderr: "a broken library" }, "a broken library"],
    [{ error: new Error("spawn EACCES") }, "spawn EACCES"],
    [{ status: 3 }, `${other} ended with status 3`],
    [{ signal: "SIGKILL" }, `${other} ended with SIGKILL`],
  ];
  for (const [reply, text] of failures)
    assert.throws(
      () =>
        compiler.run(
          () => getCompilerVersionText({ binary: other, cwd: root }),
          ({ args }) => {
            assert.deepEqual(args, ["--version"]);
            return reply;
          },
        ),
      { message: `ttsc.version: failed: ${text}` },
    );
}
