import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";
import { withCapturedTtscCacheCommand } from "../../internal/withCapturedTtscCacheCommand";

/**
 * Verifies no command starts its work after it dropped a part of the request.
 *
 * `ttsc clean --cache-dirr X` deleted the default caches, and `ttsc fix --help`
 * edited the sources (samchon/ttsc#3637). Both commands had read the tokens and
 * told nobody.
 *
 * 1. Clean and prepare with mistyped options, options of other commands and
 *    arguments. Require status 2, the token's name and an untouched cache.
 * 2. Ask each command for help, behind other options and in every spelling.
 *    Require the help text, no work and no command started.
 * 3. Clean with compiler options and their operands, which select nothing, and
 *    require the cache to go.
 *
 * @evidence contracts/testing.md#behavioral-verification The production dispatcher parses each request over a real project whose cache and source are read back; every command it would start is recorded.
 * @evidence contracts/testing.md#independent-expectations The refused tokens, the statuses and the survivors are written out for each request.
 * @evidence contracts/testing.md#distinguishing-cases A misspelled option, an inline value, a ttsx option, a cache option, an argument and an operand of a compiler option are separate rows, as are a leading, a trailing and a negated request for help.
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

  // 1. What neither command knows.
  for (const command of ["clean", "prepare"])
    for (const [argv, token] of [
      [["--cache-dirr", "elsewhere"], "--cache-dirr"],
      [["--cache-dirr=elsewhere"], "--cache-dirr=elsewhere"],
      [["--strict", "--unknown"], "--unknown"],
      [["--require", "a.cjs"], "--require"],
      [["--json"], "--json"],
      [["packages/app"], "packages/app"],
      [["--target", "es2022", "packages/app"], "packages/app"],
      [["--"], "--"],
    ] as const)
      ledger.row(`${command} ${argv.join(" ")}`, () => {
        const answered = ttsc([command, ...argv]);
        assert.deepEqual(
          [answered.status, answered.stdout, answered.started, answered.kept],
          [2, "", 0, true],
          "a dropped token must stop the command",
        );
        assert.equal(
          answered.stderr,
          `ttsc: ${command} does not support ${JSON.stringify(token)}\n`,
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

  // 3. What a build knows selects nothing here.
  for (const argv of [
    [],
    ["--strict", "--target", "es2022", "--lib", "es2022,dom"],
    ["--rootDir", "--help"],
    ["--help", "false"],
    ["--verbose", "--outDir=dist", ""],
  ])
    ledger.row(`clean ${argv.join(" ")}`, () => {
      const answered = ttsc(["clean", ...argv]);
      assert.deepEqual([answered.status, answered.stderr], [0, ""]);
      assert.equal(answered.kept, false, "the cache was not cleaned");
    });
  ledger.throwIfFailed("a command dropped a part of its request");
}
