import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a watch type check under `explainFiles` asks for no file list and
 * keeps the compiler's explanation whole.
 *
 * The compiler prints the `--explainFiles` explanation in place of the
 * `--listFiles` list. The watch read that explanation as a list: only its
 * absolute lines became members, and those lines left the displayed output.
 *
 * 1. Check a project whose config sets `explainFiles` with a compiler that prints
 *    an explanation holding an absolute line: require no `--listFiles`
 *    argument, no reported membership and the explanation displayed whole.
 * 2. Check the project without `explainFiles`: require the list requested,
 *    reported and hidden from the output.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual BuildExecution.runWatchTypeCheck against a recording script compiler; its received arguments and the returned result are the observed behavior.
 * @evidence contracts/testing.md#independent-expectations The script's literal output and the config's option decide the expected arguments, membership and displayed text.
 * @evidence contracts/testing.md#distinguishing-cases The same compiler with and without `explainFiles` separates a requested and parsed list from an explanation left whole; an absolute explanation line would otherwise become a member and vanish from the output.
 * @evidence contracts/testing.md#execution-ownership One source unit runs a temporary script compiler through Node in its own temporary project; no native compiler starts.
 */
export function test_watch_type_check_reports_no_program_under_explain_files(): void {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-watch-explain-files-"),
  );
  const source = path.join(root, "src", "main.ts");
  fs.mkdirSync(path.dirname(source));
  fs.writeFileSync(source, "export const main = 1;\n");
  const log = path.join(root, "args.log");
  const compiler = path.join(root, "fake-tsc.mjs");
  fs.writeFileSync(
    compiler,
    [
      'import fs from "node:fs";',
      "const args = process.argv.slice(2);",
      `fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + "\\n");`,
      `const source = ${JSON.stringify(source)};`,
      'if (args.includes("--listFiles")) console.log(source);',
      "else console.log(source + \"\\n  Matched by include pattern 'src'\");",
      "",
    ].join("\n"),
  );
  const check = (explainFiles: boolean) => {
    fs.writeFileSync(
      path.join(root, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          noEmit: true,
          ...(explainFiles ? { explainFiles } : {}),
        },
        include: ["src"],
      }),
    );
    fs.rmSync(log, { force: true });
    const execution = BuildExecution.resolveExecutionContext({
      binary: compiler,
      cwd: root,
      plugins: false,
    });
    const result = BuildExecution.runWatchTypeCheck(
      execution,
      { binary: compiler, cwd: root, plugins: false },
      undefined,
    );
    const runs = fs
      .readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[]);
    return { result, runs };
  };

  // 1. The explanation stands in place of the list.
  const explained = check(true);
  assert.equal(explained.runs.length, 1);
  assert.equal(explained.runs[0]!.includes("--listFiles"), false);
  assert.equal(explained.result.programFiles, undefined);
  assert.equal(
    explained.result.stdout.replace(/\r\n/g, "\n"),
    `${source}\n  Matched by include pattern 'src'\n`,
  );

  // 2. Without it, the list is requested, reported and hidden.
  const listed = check(false);
  assert.equal(listed.runs[0]!.includes("--listFiles"), true);
  assert.deepEqual(listed.result.programFiles, [source]);
  assert.equal(listed.result.stdout.trim(), "");
}
