import assert from "node:assert/strict";

import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { AuthoredLauncherProject } from "../../internal/AuthoredLauncherProject";
import { AuthoredLauncherSystem } from "../../internal/AuthoredLauncherSystem";

/**
 * Verifies an option before the entry reaches the compile of a run, whether
 * ttsx knows it or not.
 *
 * Ttsx reads only the few options that it needs itself. An option that it drops
 * checks the program under other rules than the user asked for, and nobody is
 * told.
 *
 * 1. Run an entry behind a flag, an option with a value and a flag that ttsx has
 *    no use for.
 * 2. Read them from the command that compiles.
 *
 * @evidence contracts/testing.md#behavioral-verification The production launcher parses the arguments and issues the command that the authored compiler records.
 * @evidence contracts/testing.md#independent-expectations The three values are the ones given on the command line. A flag alone means true.
 * @evidence contracts/testing.md#distinguishing-cases `--rootDir` is read by ttsx too, and `--exactOptionalPropertyTypes` stands last before the entry, whose name it must not take.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary project and starts no process.
 */
export async function test_an_option_before_the_entry_reaches_the_compiler(): Promise<void> {
  const project = new AuthoredLauncherProject();
  const { code } = await project.run(new AuthoredLauncherSystem(), [
    ...project.options,
    "--strict",
    "--rootDir",
    project.root,
    "--exactOptionalPropertyTypes",
    "src/main.ts",
  ]);
  assert.equal(code, 0);
  const forwarded = AuthoredCompiler.parse(
    project.commands.find(({ args }) => args.includes("--listEmittedFiles"))!
      .args,
  );
  assert.deepEqual(
    ["--strict", "--rootDir", "--exactOptionalPropertyTypes"].map((name) =>
      forwarded.get(name),
    ),
    ["true", project.root, "true"],
  );
}
