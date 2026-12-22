import assert from "node:assert/strict";
import type { SpawnSyncReturns } from "node:child_process";
import { EventEmitter } from "node:events";
import path from "node:path";
import type { Worker } from "node:worker_threads";

import { answerListingQuestion } from "../../../../../packages/ttsc/src/launcher/internal/watch/answerListingQuestion";
import { locateUnresolvedImports } from "../../../../../packages/ttsc/src/launcher/internal/watch/locateUnresolvedImports";
import { runCompilerListing } from "../../../../../packages/ttsc/src/launcher/internal/watch/runCompilerListing";
import { runOnListingThread } from "../../../../../packages/ttsc/src/launcher/internal/watch/runOnListingThread";

/**
 * Verifies the exact question a watch asks the compiler about a Program, and
 * its reaction to every answer, on its own thread and off it.
 *
 * A listing decides which files the watch hears. A question that differs from
 * the build's lists another Program, and a part of a list taken for the whole
 * leaves the rest of the project unwatched without any error.
 *
 * 1. Ask with every option: the argument order, directory, roots and environment
 *    are the build's, and what the question adds comes last.
 * 2. Answer with a list in both line endings, a list beside errors, no list, a
 *    refused start, a stop part way, and an end part way that leaves the status
 *    of errors: only the compiler's own count tells it from them (#2461).
 * 3. Ask where unresolved imports were sought: the trace is asked for in English,
 *    and a failure is not an empty answer.
 * 4. Let the thread answer, fail, break, end early and answer twice: the caller
 *    settles once, with that outcome, and receives data only.
 * 5. Run both questions on the answering side: each gets its operation, a failure
 *    crosses as an error, and so does an answer that cannot cross.
 *
 * @evidence contracts/testing.md#behavioral-verification The production question, reader, thread owner and answering side run; the compiler and the thread are supplied.
 * @evidence contracts/testing.md#independent-expectations Arguments follow the compiler's command line; the answers carry the exit codes and text it ends with.
 * @evidence contracts/testing.md#distinguishing-cases A whole list, a list beside errors and a part of a list; an error, a crash and a silent end of the thread.
 * @evidence contracts/testing.md#execution-ownership One in-process unit; no process or thread starts.
 */
export async function test_watch_listing_follows_every_answer_of_the_compiler(): Promise<void> {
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

  // 1. The question.
  const directory = path.resolve("workspace", "caller");
  const list = `${a}\n${b}\n`;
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
  assert.deepEqual(asked.splice(0), [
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
  runCompilerListing(project, {}, [], answering({ stdout: list }));
  assert.deepEqual(asked.splice(0)[1]!.slice(1, 3), [
    [...plain, ...listed],
    root,
  ]);

  // 2. The answers.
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
    assert.deepEqual(read(answer), [a, b], name);
  assert.deepEqual(read({ stdout: "" }), [], "a Program may be empty");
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
    assert.throws(() => read(answer), message, name);

  // 3. The trace.
  const script = path.join(path.dirname(a), "script.js");
  const located = locateUnresolvedImports(
    project,
    { binary: "chosen" },
    (selected, options, extra) => {
      assert.equal(selected, project);
      assert.equal(options.binary, "chosen");
      assert.deepEqual(extra, ["--traceResolution", "true", "--locale", "en"]);
      return {
        files: [a, script],
        lines: [
          `======== Resolving module './script' from '${a}'. ========`,
          `File '${path.join(path.dirname(a), "script.d.ts")}' does not exist.`,
          `======== Module name './script' was successfully resolved to '${script}'. ========`,
          a,
          script,
        ],
      };
    },
  );
  assert.deepEqual(
    located,
    { files: [a, script], places: [] },
    "a script of the Program waits for no declarations",
  );
  assert.deepEqual(
    locateUnresolvedImports(project, { compilerArgsCwd: directory }, () => ({
      files: [a],
      lines: [
        "../app/a.ts(1,22): error TS6053: File '../absent/b.ts' not found.",
      ],
    })).places,
    [{ kind: "file", path: path.resolve("workspace", "absent", "b.ts") }],
    "errors name files from the directory the compiler ran in",
  );
  assert.throws(
    () =>
      locateUnresolvedImports(project, {}, () => {
        throw new Error("no compiler");
      }),
    /no compiler/,
  );

  // 4. The thread's owner.
  const settle = async (run: (thread: EventEmitter) => void) => {
    const thread = new EventEmitter();
    const requests: unknown[] = [];
    const answer = runOnListingThread(
      "inputs",
      [
        project,
        { binary: "chosen", env: { OWN: "2" }, cwd: () => {} } as never,
      ],
      (request) => {
        requests.push(structuredClone(request));
        return thread as unknown as Worker;
      },
    );
    run(thread);
    assert.deepEqual(requests, [
      {
        question: "inputs",
        request: [
          project,
          {
            binary: "chosen",
            compilerArgsCwd: undefined,
            env: { OWN: "2" },
            passthrough: undefined,
            pinCompilerProject: undefined,
          },
        ],
      },
    ]);
    return answer;
  };
  assert.deepEqual(
    await settle((thread) => {
      thread.emit("message", { answer: [a] });
      thread.emit("message", { answer: [b] });
      thread.emit("exit", 1);
    }),
    [a],
  );
  for (const [run, message] of [
    [
      (thread: EventEmitter) =>
        thread.emit("message", { error: { message: "no compiler" } }),
      /no compiler/,
    ],
    [(thread: EventEmitter) => thread.emit("error", new Error("heap")), /heap/],
    [
      (thread: EventEmitter) => thread.emit("exit", 0),
      /thread exited with code 0/,
    ],
  ] as const)
    await assert.rejects(settle(run), message);

  // 5. The answering side.
  const replies: ({ answer: unknown } | { error: unknown })[] = [];
  const operations = {
    inputs: () => [a],
    unresolved: () => ({ files: [b], places: [] }),
  };
  for (const question of ["inputs", "unresolved"] as const)
    answerListingQuestion(
      { question, request: [project, {}] },
      (reply) => replies.push(reply),
      operations,
    );
  assert.deepEqual(replies.splice(0), [
    { answer: [a] },
    { answer: { files: [b], places: [] } },
  ]);
  const messages: unknown[] = [];
  const keep = (reply: { answer: unknown } | { error: unknown }): void => {
    if ("answer" in reply) throw new Error("could not be cloned");
    messages.push((reply.error as { message: string }).message);
  };
  answerListingQuestion(
    { question: "inputs", request: [project, {}] },
    keep,
    operations,
  );
  answerListingQuestion({ question: "inputs", request: [project, {}] }, keep, {
    ...operations,
    inputs: () => {
      throw new Error("no compiler");
    },
  });
  assert.deepEqual(messages, ["could not be cloned", "no compiler"]);
}
