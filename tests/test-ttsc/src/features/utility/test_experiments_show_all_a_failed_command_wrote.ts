import { TestFailureLedger } from "@ttsc/testing";
import assert from "node:assert/strict";
import type { SpawnSyncReturns } from "node:child_process";
import { inspect } from "node:util";

import { ExperimentCommands } from "../../../../../experimental/shared/src/ExperimentCommands.ts";

/**
 * Verifies that the packed-package experiments print all a failed command wrote
 * (#4017).
 *
 * No workflow keeps a result of these experiments, so the log must hold the
 * reason. The install experiment left it to the thrown error, and
 * `console.error` cuts each text of an error after 10,000 characters.
 *
 * 1. End a command by a status, by a signal and by an error of its start, after
 *    more output than an error shows.
 * 2. Read the log and the thrown error of each way to run a command.
 * 3. Do the same with a command that succeeds.
 * 4. Read the output limit and the environment that a command receives.
 *
 * @evidence contracts/testing.md#behavioral-verification Both experiments run every command through these methods. The authored start returns what `spawnSync` returns for each end.
 * @evidence contracts/testing.md#independent-expectations The authored output is longer than the limit that Node documents for a text in `inspect`, and its last line stands for the reason.
 * @evidence contracts/testing.md#distinguishing-cases A quiet command prints nothing on success and all on a failure. Only `observe` returns a failed status, and even it throws for a program that did not start.
 * @evidence contracts/testing.md#execution-ownership The case passes its own start and output, so no process starts and nothing reaches the streams of the worker.
 */
export function test_experiments_show_all_a_failed_command_wrote(): void {
  const failures = new TestFailureLedger();
  const long = `${"progress\n".repeat(2_000)}the reason\n`;
  const ended = (
    end: Partial<SpawnSyncReturns<string>>,
  ): SpawnSyncReturns<string> => ({
    pid: 1,
    output: [],
    stdout: long,
    stderr: `error: ${long}`,
    status: null,
    signal: null,
    ...end,
  });
  const experiment = (end: Partial<SpawnSyncReturns<string>>) => {
    const written = { stdout: "", stderr: "" };
    const starts: { program: string; args: readonly string[]; options: any }[] =
      [];
    const commands = new ExperimentCommands(
      { ADDED: "added" },
      {
        environment: { INHERITED: "inherited", npm_config_cache: "cache" },
        print: (stream, text) => {
          written[stream] += text;
        },
        start: (program, args, options) => {
          starts.push({ program, args, options });
          return ended(end);
        },
      },
    );
    return { commands, starts, written };
  };

  for (const [name, end, reason] of [
    ["a status", { status: 3 }, "status 3"],
    ["a signal", { signal: "SIGKILL" }, "signal SIGKILL"],
    [
      "too much output",
      { signal: "SIGTERM", error: new Error("spawnSync sh ENOBUFS") },
      "spawnSync sh ENOBUFS",
    ],
  ] as const)
    for (const way of ["echo", "quiet", "execute", "observe"] as const)
      failures.row(`${name} by ${way}`, () => {
        const { commands, written } = experiment(end);
        const run = () =>
          way === "execute" || way === "observe"
            ? commands[way]("node", ["main.js"], "/work", "command")
            : commands.run("command", "/work", way);
        if (way === "observe" && !("error" in end))
          assert.equal(run().stdout, long);
        else
          assert.throws(run, (error: Error) => {
            assert.equal(error.message, `command failed: ${reason}`);
            assert.ok(!inspect(error).includes("progress"));
            return true;
          });
        assert.ok(written.stdout.startsWith(`$ command\n${long}$ command`));
        assert.equal(written.stderr, `error: ${long}`);
      });

  failures.row("a command that succeeds", () => {
    for (const [output, shown] of [
      ["echo", long],
      ["quiet", ""],
    ] as const) {
      const { commands, written } = experiment({ status: 0 });
      assert.equal(commands.run("command", "/work", output).stdout, long);
      assert.ok(written.stdout.startsWith(`$ command\n${shown}$ command`));
      assert.equal(written.stderr, shown && `error: ${shown}`);
    }
  });

  failures.row("a command that writes to the log itself", () => {
    const { commands, starts } = experiment({
      status: 0,
      stdout: null as never,
      stderr: null as never,
    });
    assert.equal(commands.run("command", "/work", "inherit").stdout, "");
    assert.equal(starts[0]?.options.stdio, "inherit");
  });

  failures.row("what a command receives", () => {
    const { commands, starts } = experiment({ status: 0 });
    commands.run("npm --version", "/work");
    commands.observe("node", ["main.js"], "/work", "command", { OWN: "own" });
    assert.deepEqual(
      starts.map(({ program, args, options }) => [
        program,
        args,
        options.cwd,
        options.shell === true,
        options.env,
        options.maxBuffer,
      ]),
      [
        [
          "npm --version",
          [],
          "/work",
          true,
          {
            INHERITED: "inherited",
            npm_config_cache: "cache",
            ADDED: "added",
          },
          67_108_864,
        ],
        [
          "node",
          ["main.js"],
          "/work",
          false,
          {
            INHERITED: "inherited",
            npm_config_cache: "cache",
            OWN: "own",
          },
          67_108_864,
        ],
      ],
    );
  });
  failures.throwIfFailed("an experiment hides what its command wrote");
}
