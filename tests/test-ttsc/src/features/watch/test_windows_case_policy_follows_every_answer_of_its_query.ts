import assert from "node:assert/strict";
import type { SpawnSyncReturns } from "node:child_process";

import { CommandDeadlineError } from "../../../../../packages/ttsc/src/internal/CommandDeadlineError";
import { createCaseSensitivityObservations } from "../../../../../packages/ttsc/src/internal/pathIdentity/createCaseSensitivityObservations";

/**
 * Verifies what a Windows directory without a telling name is asked, and what
 * every answer means.
 *
 * Node cannot read the per-directory flag, so `fsutil` is asked. An answer read
 * wrong folds two files into one, or takes one file for two, and either way an
 * edit reaches the wrong input.
 *
 * 1. Give each answer: both states in English and in a localized console, a
 *    message of another form, no output, a failed exit, a stop and a refused
 *    start. Compare the policy and the exact commands.
 * 2. Ask the same directory twice: the second answer is the first one's. A query
 *    stopped at its deadline is an error and leaves no answer.
 * 3. Ask directories whose names decide, and an empty one on Linux and macOS: no
 *    command runs.
 *
 * @evidence contracts/testing.md#behavioral-verification The production observation runs on every system with a supplied platform, directory and command.
 * @evidence contracts/testing.md#independent-expectations The English sentence is fsutil's own; localized bytes are authored, equal to the volume root's when the flag is off.
 * @evidence contracts/testing.md#distinguishing-cases Only a readable state decides; every other answer leaves the policy unknown, and only a localized one asks the volume root.
 * @evidence contracts/testing.md#execution-ownership One in-process unit; no process starts and no file is touched.
 */
export function test_windows_case_policy_follows_every_answer_of_its_query(): void {
  type Answer = Partial<SpawnSyncReturns<string | Buffer>>;
  const directory = "C:\\work\\없음";
  const english = (location: string, state: string): Answer => ({
    stdout: Buffer.from(
      `Case sensitive attribute on directory ${location} is ${state}.\r\n`,
    ),
  });
  const localized = (location: string, state: number): Answer => ({
    stdout: Buffer.concat([
      Buffer.from([0xb0, 0xa1]),
      Buffer.from(location),
      Buffer.from([0xc0, state, 0x0d, 0x0a]),
    ]),
  });
  const observe = (
    answers: Record<string, Answer>,
    options: { names?: string[]; platform?: NodeJS.Platform } = {},
  ) => {
    const commands: string[][] = [];
    const missing = Object.assign(new Error("missing"), { code: "ENOENT" });
    const names = options.names ?? [];
    const ask = createCaseSensitivityObservations({
      lstat: (location) => {
        if (names.some((name) => location.endsWith(name)))
          return { dev: 1 } as never;
        if (names.length !== 0) throw missing;
        return { dev: location.length } as never;
      },
      platform: options.platform ?? "win32",
      readdir: () => names,
      realpath: (location) => location,
      run: (command, args) => {
        commands.push([command, ...args]);
        return {
          status: 0,
          stdout: Buffer.alloc(0),
          ...answers[args.at(-1)!],
        };
      },
    });
    return { ask, commands };
  };
  const query = (location: string): string[] => [
    "fsutil.exe",
    "file",
    "queryCaseSensitiveInfo",
    location,
  ];
  const [target, volume] = [query(directory), query("C:\\")];

  // 1. Each answer of the query.
  const table: [
    name: string,
    answers: Record<string, Answer>,
    policy: boolean | undefined,
    commands: string[][],
  ][] = [
    ["enabled", { [directory]: english(directory, "enabled") }, true, [target]],
    [
      "disabled",
      { [directory]: english(directory, "disabled") },
      false,
      [target],
    ],
    [
      "localized, unlike the volume root",
      { [directory]: localized(directory, 1), "C:\\": localized("C:\\", 2) },
      true,
      [target, volume],
    ],
    [
      "localized, like the volume root",
      { [directory]: localized(directory, 2), "C:\\": localized("C:\\", 2) },
      false,
      [target, volume],
    ],
    [
      "localized without a volume root",
      { [directory]: localized(directory, 2), "C:\\": { status: 1 } },
      undefined,
      [target, volume],
    ],
    [
      "another message",
      { [directory]: { stdout: Buffer.from("disabled") } },
      undefined,
      [target, volume],
    ],
    ["no output", {}, undefined, [target, volume]],
    [
      "a failed exit",
      { [directory]: { ...english(directory, "disabled"), status: 1 } },
      undefined,
      [target],
    ],
    [
      "a stop",
      { [directory]: { ...english(directory, "disabled"), status: null } },
      undefined,
      [target],
    ],
    [
      "a refused start",
      {
        [directory]: {
          error: Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" }),
          status: null,
          stdout: undefined,
        },
      },
      undefined,
      [target],
    ],
  ];
  for (const [name, answers, policy, commands] of table) {
    const run = observe(answers);
    assert.equal(run.ask(directory), policy, name);
    assert.deepEqual(run.commands, commands, name);
    // 2. One unit asks a directory once, also when nothing answered.
    assert.equal(run.ask(directory), policy, name);
    assert.deepEqual(run.commands, commands, `${name}, asked again`);
  }

  // A query that was stopped is no answer, and the next one may be in time.
  let late = true;
  const slow = createCaseSensitivityObservations({
    platform: "win32",
    readdir: () => [],
    run: (command) => {
      if (late) throw new CommandDeadlineError(command, 120_000);
      return { status: 0, ...english(directory, "enabled") } as never;
    },
  });
  assert.throws(() => slow(directory), {
    message:
      'ttsc: "fsutil.exe" did not answer within 120 seconds and was stopped',
  });
  late = false;
  assert.equal(slow(directory), true);

  // 3. Names decide before any command, and only Windows has one.
  const telling = observe({}, { names: ["Readme.md"] });
  assert.equal(telling.ask(directory), true);
  assert.deepEqual(telling.commands, []);
  for (const platform of ["linux", "darwin"] as const) {
    const other = observe({}, { platform });
    assert.equal(other.ask("/work/none"), undefined, platform);
    assert.deepEqual(other.commands, [], platform);
  }
}
