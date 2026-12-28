import assert from "node:assert/strict";

import { FLAG_SCHEMA } from "../../../../../packages/ttsc/src/flags/FLAG_SCHEMA";
import type { FlagSpec } from "../../../../../packages/ttsc/src/flags/FlagSpec";
import { readCompilerOptionOccurrence } from "../../../../../packages/ttsc/src/flags/readCompilerOptionOccurrence";
import { parseTtscBuildArgs } from "../../../../../packages/ttsc/src/launcher/internal/parseTtscBuildArgs";
import { parseTtsxCLI } from "../../../../../packages/ttsc/src/launcher/internal/parseTtsxCLI";
import { prepareTtscBuildMode } from "../../../../../packages/ttsc/src/launcher/internal/prepareTtscBuildMode";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { withCapturedTtscCacheCommand } from "../../internal/withCapturedTtscCacheCommand";

/**
 * Verifies the option table names a command only for an option that it takes,
 * because the reference of the options is generated from the table.
 *
 * 1. Require the literal options of the three commands that build nothing.
 * 2. Ask each of them about the options of the table, with an argument behind that
 *    no command takes. The refusal names the option or that argument. `prepare`
 *    refuses neither, so its options are given without their value.
 * 3. Ask each command that builds about each option it is named for. It refuses
 *    `--build` alone.
 * 4. Require that the compiler knows what `ttsc` and `ttsx` forward to it.
 *
 * @evidence contracts/testing.md#behavioral-verification The dispatcher and the parsers of the commands answer for the rows, and their own refusals and forwarded options are compared.
 * @evidence contracts/testing.md#independent-expectations The options of the commands that build nothing are literals. What a build forwards is judged by the option declarations of the compiler, which know no command of the table.
 * @evidence contracts/testing.md#distinguishing-cases A command that takes an option refuses the argument behind it, and one that does not refuses the option itself. Only a command that takes an option misses its value. `--build` is named for every command that builds and refused by each.
 * @evidence contracts/testing.md#execution-ownership Every request is refused or only parsed, so nothing is built, cleaned or started. What a native host takes belongs to the units of the hosts.
 */
export function test_the_option_table_names_the_commands_that_take_an_option(): void {
  const failures = new TestFailureLedger();
  const root = TestProject.tmpdir("ttsc-option-table-");

  for (const [command, words, options] of [
    [
      "cache",
      ["cache", "paths"],
      ["--cache-dir", "--cwd", "--json", "--tsconfig"],
    ],
    ["clean", ["clean"], ["--binary", "--cache-dir", "--cwd", "--tsconfig"]],
    [
      "prepare",
      ["prepare"],
      ["--binary", "--cache-dir", "--cwd", "--tsconfig"],
    ],
  ] as const) {
    failures.row(command, () =>
      assert.deepEqual(
        named(command)
          .map((flag) => flag.name)
          .sort(),
        options,
        `the table names other options for ${command}`,
      ),
    );
    for (const flag of FLAG_SCHEMA) {
      const listed = flag.subcommands.includes(command);
      // The other two read past the options that they do not take.
      if (!listed && command !== "cache") continue;
      failures.row(`${command} ${flag.name}`, () => {
        const place = ["--cwd", root];
        const answered = withCapturedTtscCacheCommand(
          root,
          command === "prepare"
            ? [...words, ...place, flag.name]
            : [...words, ...spelled(flag), ...place, "stray"],
        );
        const refusal =
          command === "prepare"
            ? `${flag.name} requires a value`
            : `${words.join(" ")} does not support "${listed ? "stray" : flag.name}"`;
        assert.deepEqual(
          [answered.status, answered.stdout, answered.stderr],
          [2, "", `ttsc: ${refusal}\n`],
          `${command} answers otherwise about ${flag.name}`,
        );
      });
    }
  }

  for (const command of [
    "ttsc",
    "build",
    "check",
    "fix",
    "format",
    "ttsx",
  ] as const)
    for (const flag of named(command))
      failures.row(`${command} ${flag.name}`, () => {
        const ask = (): readonly string[] => forwarded(command, spelled(flag));
        if (flag.name === "--build") {
          assert.throws(ask, /--build \(solution mode\) is not supported/);
          return;
        }
        const options = ask();
        // The other commands are also those of a native host, which declares
        // options of its own.
        if (command !== "ttsc" && command !== "ttsx") return;
        assert.ok(
          options.length === 0 ||
            readCompilerOptionOccurrence(options, 0).option !== undefined,
          `${command} forwards ${flag.name}, which the compiler does not know`,
        );
      });
  failures.throwIfFailed("the option table and the commands disagree");
}

/** The rows of the table that name a command. */
function named(command: FlagSpec["subcommands"][number]): FlagSpec[] {
  return FLAG_SCHEMA.filter((flag) => flag.subcommands.includes(command));
}

/** An option as a user writes it. The value fits every option that needs one. */
function spelled(flag: FlagSpec): string[] {
  return flag.kind === "boolean" ? [flag.name] : [flag.name, "1"];
}

/** What a command leaves to the compiler of the options it was given. */
function forwarded(
  command: "ttsc" | "build" | "check" | "fix" | "format" | "ttsx",
  options: readonly string[],
): readonly string[] {
  if (command !== "ttsx")
    return prepareTtscBuildMode(
      parseTtscBuildArgs(options),
      command === "ttsc" ? "build" : command,
    ).passthrough;
  const parsed = parseTtsxCLI([...options, "main.ts"]);
  return typeof parsed === "string" ? [] : parsed.tsgoFlags;
}
