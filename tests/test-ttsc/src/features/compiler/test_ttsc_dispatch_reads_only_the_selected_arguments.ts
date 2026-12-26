import assert from "node:assert/strict";

import { runTtsc } from "../../../../../packages/ttsc/src/launcher/internal/runTtsc";

/**
 * Verifies dispatch avoids copying unused arguments on each launch (#3379).
 *
 * 1. Count operand reads on implicit builds and named commands.
 * 2. Require the final option to reach the selected parser.
 * 3. Check that help and unknown commands leave the operands unread.
 *
 * @evidence contracts/testing.md#behavioral-verification The source dispatcher reads arrays with counted getters. Captured reports and status identify the selected command and the parser's last operand.
 * @evidence contracts/testing.md#independent-expectations Reading an operand once suffices for a parser snapshot. Terminal commands need only their names. The counts observe the supplied array, not internal allocations.
 * @evidence contracts/testing.md#distinguishing-cases Flags, a project selector and a source file start implicit builds. Explicit commands consume their names. Cache has a second dispatch decision. Both successful help and rejection ignore trailing options.
 * @evidence contracts/testing.md#execution-ownership The unit runner calls this export. Only this case owns the arrays and streams. Argument refusals precede project resolution and compiler startup.
 */
export function test_ttsc_dispatch_reads_only_the_selected_arguments(): void {
  const solution = /--build \(solution mode\) is not supported/;
  const tail = [...Array<string>(1024).fill("--quiet"), "--build"];
  const implicit = dispatch(["--noEmit"], tail);
  assert.equal(implicit.status, 2);
  assert.match(implicit.stderr, solution);
  assert.equal(
    implicit.reads,
    tail.length,
    "implicit build reread the argument tail",
  );

  for (const head of ["-p", "entry.ts", "build", "check"]) {
    const args = head === "-p" ? ["tsconfig.json", "--build"] : ["--build"];
    const result = dispatch([head], args);
    assert.equal(result.status, 2);
    assert.match(result.stderr, solution);
    assert.equal(result.reads, args.length);
  }
  for (const mode of ["fix", "format"]) {
    const result = dispatch([mode], ["--emit"]);
    assert.equal(result.status, 2);
    assert.equal(
      result.stderr,
      `ttsc: ${mode} and --emit are mutually exclusive\n`,
    );
    assert.equal(result.reads, 1);
  }
  const paths = dispatch(["cache", "paths"], ["--json=false"]);
  assert.equal(paths.status, 2);
  assert.match(paths.stderr, /--json does not take a value/);
  assert.equal(paths.reads, 1);

  for (const prefix of [[], ["cache"]]) {
    const help = dispatch([...prefix, "--HELP"], tail);
    assert.equal(help.status, 0);
    assert.match(help.stdout, /Usage:/);
    assert.equal(help.reads, 0);
    const unknown = dispatch([...prefix, "unknown"], tail);
    assert.equal(unknown.status, 2);
    assert.match(unknown.stderr, /unknown (cache )?command/);
    assert.equal(unknown.reads, 0);
  }
}

function dispatch(head: string[], tail: string[]) {
  let reads = 0;
  const argv = [...head];
  for (const token of tail)
    Object.defineProperty(argv, argv.length, {
      get() {
        reads++;
        return token;
      },
    });
  let stdout = "";
  let stderr = "";
  const status = runTtsc(argv, {
    stderr: { write: (text) => (stderr += text) },
    stdout: { write: (text) => (stdout += text) },
  });
  return { reads, status, stderr, stdout };
}
