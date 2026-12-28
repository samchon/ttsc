import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { withCapturedTtscCacheCommand } from "../../internal/withCapturedTtscCacheCommand";

/**
 * Verifies `ttsc clean` deletes nothing after it met a request it does not know
 * whole, and that no command works when it was asked for help.
 *
 * `ttsc clean --cache-dirr X` deleted the default caches, and `ttsc fix --help`
 * edited the sources (samchon/ttsc#3637). Both commands had read the tokens and
 * told nobody. `ttsc prepare` still ignores what it does not know, as its own
 * unit proves, because it destroys nothing.
 *
 * 1. Clean with mistyped options and arguments. Require status 2, the token's name
 *    and an untouched cache.
 * 2. Ask each command for help, behind other options and in every spelling.
 *    Require the help text, no work and no command started.
 * 3. Clean with options of the compiler and of other ttsc commands and with their
 *    values, which select nothing, and require the cache to go.
 *
 * @evidence contracts/testing.md#behavioral-verification The production dispatcher parses each request over a real project whose cache and source are read back; every command it would start is recorded.
 * @evidence contracts/testing.md#independent-expectations The refused tokens, the statuses and the survivors are written out for each request.
 * @evidence contracts/testing.md#distinguishing-cases A misspelled option, an inline value, an argument and an argument behind the value of a compiler option are refused, and options of ttsx, of the cache command and of a native host are not. A leading, a trailing and a negated request for help are separate rows.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary project; the compiler is answered in process.
 */
export function test_commands_refuse_what_they_would_drop(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": '{"private":true}',
      "tsconfig.json": '{"files":["main.ts"]}',
      "main.ts": "export const main = 0;\n",
    }),
  );
  const compiler = new AuthoredCompiler(root);
  const source = path.join(root, "main.ts");
  const text = fs.readFileSync(source, "utf8");
  const cached = path.join(root, "node_modules/.cache/ttsc/plugins/kept");
  const ttsc = (argv: readonly string[]) => {
    fs.mkdirSync(cached, { recursive: true });
    compiler.taken();
    const answered = withCapturedTtscCacheCommand(
      root,
      [...argv, "--cwd", root],
      { run: (command) => compiler.run(command) },
    );
    return {
      ...answered,
      kept: fs.existsSync(cached),
      started: compiler.taken().length,
    };
  };
  const ledger = new TestFailureLedger();

  // 1. What ttsc does not know.
  for (const [argv, token] of [
    [["--cache-dirr", "elsewhere"], "--cache-dirr"],
    [["--cache-dirr=elsewhere"], "--cache-dirr=elsewhere"],
    [["--strict", "--unknown"], "--unknown"],
    [["packages/app"], "packages/app"],
    [["--target", "es2022", "packages/app"], "packages/app"],
    [["--json", "packages/app"], "packages/app"],
    [["--"], "--"],
  ] as const)
    ledger.row(`clean ${argv.join(" ")}`, () => {
      const answered = ttsc(["clean", ...argv]);
      assert.deepEqual(
        [answered.status, answered.stdout, answered.started, answered.kept],
        [2, "", 0, true],
        "a dropped token must stop the command",
      );
      assert.equal(
        answered.stderr,
        `ttsc: clean does not support ${JSON.stringify(token)}\n`,
      );
    });

  // 2. A request for help replaces the command.
  for (const argv of [
    ["clean", "--help"],
    ["clean", "--strict", "-h"],
    ["prepare", "-HELP"],
    ["build", "--help"],
    ["check", "--strict", "--help"],
    ["fix", "--help"],
    ["format", "-h"],
    ["--strict", "--help"],
    ["main.ts", "--help"],
  ])
    ledger.row(`help: ${argv.join(" ")}`, () => {
      const answered = ttsc(argv);
      assert.deepEqual(
        [answered.status, answered.stderr, answered.started, answered.kept],
        [0, "", 0, true],
        "a request for help must not start the command",
      );
      assert.match(answered.stdout, /^ttsc — .*\n[^]*Subcommands:/);
      assert.equal(fs.readFileSync(source, "utf8"), text);
    });

  // 3. What the compiler or another command knows selects nothing here.
  for (const argv of [
    [],
    ["--strict", "--target", "es2022", "--lib", "es2022,dom"],
    ["--rootDir", "--help"],
    ["--help", "false"],
    ["--verbose", "--outDir=dist", ""],
    ["--json"],
    ["--require", "a.cjs", "--no-cache"],
    ["--manifest", "list.json", "--file=main.ts"],
  ])
    ledger.row(`clean ${argv.join(" ")}`, () => {
      const answered = ttsc(["clean", ...argv]);
      assert.deepEqual([answered.status, answered.stderr], [0, ""]);
      assert.equal(answered.kept, false, "the cache was not cleaned");
    });
  ledger.throwIfFailed("a command dropped a part of its request");
}
