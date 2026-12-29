import assert from "node:assert/strict";
import type { SpawnSyncReturns } from "node:child_process";
import path from "node:path";

import { runCompilerListing } from "../../../../../packages/ttsc/src/launcher/internal/watch/runCompilerListing";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies the exact question a watch asks the compiler about a Program, and
 * its reaction to every answer.
 *
 * A listing decides which files the watch hears. A question that differs from
 * the build's lists another Program, and a part of a list taken for the whole
 * leaves the rest of the project unwatched without any error.
 *
 * 1. Ask with every option: the argument order, directory, roots and environment
 *    are the build's, and what the question adds comes last. Ask with none.
 * 2. Answer with a list in both line endings, a list beside errors and an empty
 *    one: the files are taken.
 * 3. Answer with no list, a refused start, a stop part way, and an end part way
 *    that leaves the status of errors: only the compiler's own count tells it
 *    from them (#2461).
 *
 * @evidence contracts/testing.md#behavioral-verification The production question and reader run; the compiler is supplied.
 * @evidence contracts/testing.md#independent-expectations Arguments follow the compiler's command line; the answers carry the exit codes and text it ends with.
 * @evidence contracts/testing.md#distinguishing-cases A whole list, a list beside errors and a part of a list; a crash, a refused start and a signal.
 * @evidence contracts/testing.md#execution-ownership One in-process unit; no process or thread starts.
 */
export function test_watch_listing_follows_every_answer_of_the_compiler(): void {
  type Project = Parameters<typeof runCompilerListing>[0];
  type Host = NonNullable<Parameters<typeof runCompilerListing>[3]>;
  const root = path.resolve("workspace", "app");
  const project = {
    path: path.join(root, "config", "tsconfig.json"),
    root,
  } as Project;
  const [a, b] = [path.join(root, "a.ts"), path.join(root, "b.ts")];
  const asked: unknown[][] = [];
  const answering = (
    answer: Partial<SpawnSyncReturns<string | Buffer>>,
  ): Host => ({
    env: { INHERITED: "1", SHARED: "outer" },
    resolve: (options) => {
      asked.push(["resolve", options?.binary, options?.cwd]);
      return {
        binary: "tsc",
        packageJson: "",
        packageRoot: "",
        version: "custom",
      };
    },
    spawn: (binary, args, options) => {
      asked.push([
        binary,
        [...args],
        options.cwd,
        options.additionalProjectRoots,
        { ...options.env },
      ]);
      return {
        output: [],
        pid: 1,
        signal: null,
        status: 0,
        stderr: "",
        stdout: "",
        ...answer,
      };
    },
  });
  const ledger = new TestFailureLedger();

  // 1. The question.
  const directory = path.resolve("workspace", "caller");
  const list = `${a}\n${b}\n`;
  const plain = ["-p", project.path, "--pretty", "false"];
  // The user's options are not to replace the list or its count.
  const listed = [
    "--listFilesOnly",
    "true",
    "--explainFiles",
    "false",
    "--diagnostics",
    "true",
  ];
  ledger.row("a question with every option", () => {
    asked.length = 0;
    runCompilerListing(
      project,
      {
        binary: "chosen",
        compilerArgsCwd: directory,
        env: { OWN: "2", SHARED: "inner" },
        passthrough: ["--strict", "@args.txt"],
        pinCompilerProject: true,
      },
      ["--locale", "en"],
      answering({ stdout: list }),
    );
    assert.deepEqual(asked, [
      ["resolve", "chosen", root],
      [
        "tsc",
        [
          ...plain,
          "--strict",
          "@args.txt",
          "-p",
          project.path,
          ...listed,
          "--locale",
          "en",
        ],
        directory,
        [root, path.dirname(project.path)],
        { INHERITED: "1", OWN: "2", SHARED: "inner" },
      ],
    ]);
  });
  ledger.row("a question with no option", () => {
    asked.length = 0;
    runCompilerListing(project, {}, [], answering({ stdout: list }));
    assert.deepEqual(asked[1]!.slice(1, 3), [[...plain, ...listed], root]);
  });

  // 2. A whole list.
  const error = "error TS18003: No inputs were found in config file.";
  const counted = "Files:             2\r\nLines:         41202\r\n";
  const read = (answer: Partial<SpawnSyncReturns<string | Buffer>>) =>
    runCompilerListing(project, {}, [], answering(answer)).files;
  for (const [name, answer] of [
    ["lines", { stdout: list }],
    ["Windows lines", { stdout: `${a}\r\n${b}\r\n` }],
    ["bytes", { stdout: Buffer.from(list) }],
    [
      "errors beside the list",
      { status: 1, stdout: `${error}\n${list}${counted}` },
    ],
    // An error of a file on another Windows drive starts with its whole path.
    [
      "an error that starts with an absolute path",
      {
        status: 2,
        stdout: `${b}(1,2): error TS1005: ';' expected.\n${list}${counted}`,
      },
    ],
    ["a path to normalize", { stdout: `${root}/x/../a.ts\n${b}\n` }],
  ] as const)
    ledger.row(name, () => assert.deepEqual(read(answer), [a, b]));
  ledger.row("a Program may be empty", () =>
    assert.deepEqual(read({ stdout: "" }), []),
  );

  // 3. No list, or a part of one.
  for (const [name, answer, message] of [
    ["errors only", { status: 1, stdout: error }, /TS18003/],
    ["a crash", { status: 2, stderr: "panic: x", stdout: "log" }, /panic: x/],
    [
      "a refused start",
      { error: new Error("spawn ENOENT"), status: null },
      /spawn ENOENT/,
    ],
    [
      "a stop part way",
      { signal: "SIGKILL", status: null, stdout: `${a}\n` },
      /stopped by SIGKILL/,
    ],
    // Windows gives an ended process the status of a run with errors.
    ["an end part way", { status: 1, stdout: `${a}\n` }, /was whole/],
    ["an end after the list", { status: 1, stdout: list }, /was whole/],
    [
      "a count of more files",
      { status: 1, stdout: `${a}\n${counted}` },
      /was whole/,
    ],
  ] as const)
    ledger.row(name, () => assert.throws(() => read(answer), message));
  ledger.throwIfFailed("the listing of a Program failed");
}
